"""Sauvegardes locales de RO·AI : archive quotidienne (et à la demande) vérifiée, conservation limitée, rapport.

Contenu : base SQLite (copie cohérente par l'API de sauvegarde de SQLite, puis `PRAGMA integrity_check` sur la copie),
configuration (secrets de RO·AI : jeton du bot, webhooks), dossiers de travail des agents, scripts d'exploitation.
Jamais : les jetons d'abonnement des clients officiels (HOME de l'utilisateur agent), les journaux, les fichiers temporaires.
Les archives restent sur le serveur (/srv/ai/backups/auto, 0600) : elles ne protègent pas de la perte du conteneur ;
il faut aussi une sauvegarde Proxmox ou une copie ailleurs (voir docs/OPERATIONS.md).
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import re
import shutil
import sqlite3
import tarfile
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .db import Database, now_iso

PARIS = ZoneInfo("Europe/Paris")
NAME_RE = re.compile(r"^roai-\d{8}-\d{6}(-manuelle)?\.tar\.gz$")
DEFAULTS = {"enabled": True, "hour": 3, "keep": 14}
SKIP_DIRS = {"__pycache__", "node_modules", ".git", ".cache"}
MAX_FILE = 50 * 1024 * 1024   # un fichier de plus de 50 Mio dans un dossier d'agent est ignoré (et signalé)


class Backups:
    def __init__(self, s, db: Database, journal, clock=time.time):
        self.s, self.db, self.journal, self._clock = s, db, journal, clock
        self.dir = s.data_dir.parent / "backups" / "auto"
        self.running = False
        self._lock = asyncio.Lock()

    # --- réglages et rapport -------------------------------------------------------------------------------------------
    def settings(self) -> dict:
        cur = self.db.kv_get("backup_settings", {}) or {}
        return {**DEFAULTS, **{k: v for k, v in cur.items() if k in DEFAULTS}}

    def set_settings(self, enabled: bool, hour: int, keep: int) -> dict:
        if not (0 <= int(hour) <= 23) or not (1 <= int(keep) <= 90):
            raise ValueError("heure entre 0 et 23, conservation entre 1 et 90 sauvegardes")
        self.db.kv_set("backup_settings", {"enabled": bool(enabled), "hour": int(hour), "keep": int(keep)})
        self.journal.emit("backup.settings", payload={"enabled": bool(enabled), "hour": int(hour), "keep": int(keep)})
        return self.report()

    def list(self) -> list[dict]:
        meta = self.db.kv_get("backup_index", {}) or {}
        out = []
        if self.dir.is_dir():
            for p in sorted(self.dir.iterdir(), reverse=True):
                if not NAME_RE.match(p.name):
                    continue
                m = meta.get(p.name, {})
                out.append({"name": p.name, "bytes": p.stat().st_size, "created_at": m.get("created_at") or datetime.fromtimestamp(p.stat().st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                            "manual": p.name.endswith("-manuelle.tar.gz"), "integrity": m.get("integrity"), "contents": m.get("contents", {}),
                            "skipped": m.get("skipped", []), "duration_ms": m.get("duration_ms")})
        return out

    def next_at(self) -> str | None:
        """Prochaine sauvegarde automatique : aujourd'hui à l'heure choisie, ou dès le prochain passage si l'heure est passée
        sans sauvegarde du jour, ou demain si celle du jour est faite."""
        st = self.settings()
        if not st["enabled"]:
            return None
        now = datetime.now(PARIS)
        nxt = now.replace(hour=st["hour"], minute=0, second=0, microsecond=0)
        if self._done_today():
            nxt += timedelta(days=1)
        elif nxt <= now:
            nxt = now + timedelta(minutes=5)
        return nxt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def _done_today(self) -> bool:
        return self.db.kv_get("backup_auto_day") == datetime.now(PARIS).strftime("%Y-%m-%d")

    def report(self) -> dict:
        items = self.list()
        last = self.db.kv_get("backup_last", None)
        du = shutil.disk_usage(self.dir if self.dir.exists() else self.s.data_dir)
        return {"settings": self.settings(), "running": self.running, "backups": items, "last": last, "next_at": self.next_at(),
                "total_bytes": sum(b["bytes"] for b in items), "disk": {"free": du.free, "total": du.total},
                "location": str(self.dir), "includes": ["base de données (vérifiée)", "configuration de RO·AI", "dossiers des agents", "scripts d'exploitation"],
                "excludes": ["jetons d'abonnement Claude et Codex", "journaux", "fichiers temporaires"]}

    # --- création ------------------------------------------------------------------------------------------------------
    def _build(self, manual: bool) -> dict:
        t0 = time.time()
        self.dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self.dir.parent, 0o700); os.chmod(self.dir, 0o700)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        name = f"roai-{stamp}{'-manuelle' if manual else ''}.tar.gz"
        tmp_fd, tmp_path = tempfile.mkstemp(prefix=".roai-", suffix=".part", dir=self.dir)
        os.close(tmp_fd)
        contents: dict[str, int] = {}
        skipped: list[str] = []
        with tempfile.TemporaryDirectory(dir=self.dir) as work:
            # 1. base : copie cohérente puis vérification d'intégrité
            dbcopy = Path(work) / "roai.db"
            src = sqlite3.connect(f"file:{self.s.db_path}?mode=ro", uri=True)
            dst = sqlite3.connect(dbcopy)
            with dst:
                src.backup(dst)
            src.close()
            integrity = dst.execute("PRAGMA integrity_check").fetchone()[0]
            dst.close()
            sha = hashlib.sha256(dbcopy.read_bytes()).hexdigest()
            with tarfile.open(tmp_path, "w:gz") as tar:
                tar.add(dbcopy, arcname="data/roai.db")
                contents["base"] = dbcopy.stat().st_size

                def add_tree(root: Path, arc: str, key: str) -> None:
                    n = 0
                    if not root.is_dir():
                        return
                    for dirpath, dirnames, filenames in os.walk(root):
                        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
                        for fn in filenames:
                            p = Path(dirpath) / fn
                            try:
                                if p.is_symlink() or not p.is_file():
                                    continue
                                if p.stat().st_size > MAX_FILE:
                                    skipped.append(f"{arc}/{p.relative_to(root)}"); continue
                                tar.add(p, arcname=f"{arc}/{p.relative_to(root)}")
                                n += p.stat().st_size
                            except OSError:
                                skipped.append(f"{arc}/{p.relative_to(root)}")
                    contents[key] = n
                add_tree(self.s.config_dir, "config", "configuration")
                add_tree(self.s.workspace_dir, "workspace", "agents")
                add_tree(self.s.data_dir.parent / "scripts", "scripts", "scripts")
                manifest = {"created_at": now_iso(), "manual": manual, "db_sha256": sha, "integrity": integrity, "contents": contents,
                            "skipped": skipped[:50], "excludes": ["~agent/.claude", "~agent/.codex", "logs", "tmp"]}
                data = json.dumps(manifest, ensure_ascii=False, indent=1).encode()
                info = tarfile.TarInfo("MANIFEST.json"); info.size = len(data); info.mtime = int(time.time())
                tar.addfile(info, io.BytesIO(data))
        os.chmod(tmp_path, 0o600)
        final = self.dir / name
        os.replace(tmp_path, final)
        meta = {"created_at": now_iso(), "integrity": integrity, "contents": contents, "skipped": skipped[:20],
                "duration_ms": int((time.time() - t0) * 1000)}
        idx = self.db.kv_get("backup_index", {}) or {}
        idx[name] = meta
        self.db.kv_set("backup_index", idx)
        self._prune()
        return {"name": name, "bytes": final.stat().st_size, **meta}

    def _prune(self) -> None:
        keep = self.settings()["keep"]
        autos = [p for p in sorted(self.dir.iterdir(), reverse=True) if NAME_RE.match(p.name) and not p.name.endswith("-manuelle.tar.gz")]
        manuals = [p for p in sorted(self.dir.iterdir(), reverse=True) if p.name.endswith("-manuelle.tar.gz")]
        idx = self.db.kv_get("backup_index", {}) or {}
        for p in autos[keep:] + manuals[5:]:      # les 5 dernières manuelles sont gardées en plus
            p.unlink(missing_ok=True); idx.pop(p.name, None)
        for p in self.dir.glob(".roai-*.part"):   # restes d'une sauvegarde interrompue
            if time.time() - p.stat().st_mtime > 3600:
                p.unlink(missing_ok=True)
        self.db.kv_set("backup_index", idx)

    def delete(self, name: str) -> None:
        if not NAME_RE.match(name or ""):
            raise ValueError("nom de sauvegarde invalide")
        p = self.dir / name
        if not p.is_file():
            raise FileNotFoundError(name)
        p.unlink()
        idx = self.db.kv_get("backup_index", {}) or {}
        idx.pop(name, None); self.db.kv_set("backup_index", idx)
        self.journal.emit("backup.deleted", payload={"name": name})

    async def run(self, manual: bool) -> dict:
        async with self._lock:
            self.running = True
            try:
                res = await asyncio.to_thread(self._build, manual)
                ok = res["integrity"] == "ok"
                last = {"at": now_iso(), "ok": ok, "name": res["name"], "bytes": res["bytes"], "manual": manual,
                        "error": None if ok else f"vérification de la base : {res['integrity']}"}
                self.db.kv_set("backup_last", last)
                self.journal.emit("backup.done" if ok else "backup.failed", payload={k: v for k, v in last.items() if k != "at"})
                if not ok:
                    self.journal.emit("system.notice", payload={"level": "error", "message": f"Sauvegarde {res['name']} : base non intègre ({res['integrity']})."})
                return res
            except Exception as e:  # noqa: BLE001
                last = {"at": now_iso(), "ok": False, "name": None, "bytes": 0, "manual": manual, "error": f"{type(e).__name__}: {e}"[:300]}
                self.db.kv_set("backup_last", last)
                self.journal.emit("backup.failed", payload={"error": last["error"], "manual": manual})
                self.journal.emit("system.notice", payload={"level": "error", "message": f"Sauvegarde impossible : {last['error']}"})
                raise
            finally:
                self.running = False

    async def loop(self) -> None:
        """Sauvegarde automatique quotidienne à l'heure choisie (heure de Paris)."""
        while True:
            await asyncio.sleep(300)
            try:
                st = self.settings()
                now = datetime.now(PARIS)
                if st["enabled"] and now.hour >= st["hour"] and not self._done_today() and not self.running:
                    self.db.kv_set("backup_auto_day", now.strftime("%Y-%m-%d"))
                    await self.run(False)
            except Exception:  # noqa: BLE001 — l'échec est enregistré et signalé (journal, Discord si activé)
                pass
