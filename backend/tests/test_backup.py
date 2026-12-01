"""Sauvegardes : archive vérifiée, contenu attendu, jamais les jetons d'abonnement, conservation, réglages."""
import json
import tarfile
import time


def _wait(client, timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        r = client.get("/api/backups").json()
        if not r["running"]:
            return r
        time.sleep(0.15)
    raise AssertionError("sauvegarde trop longue")


def test_backup_contents_and_report(client, env):
    env.config_dir.mkdir(parents=True, exist_ok=True); (env.config_dir / "discord.json").write_text('{"token": "x"}')
    (env.workspace_dir / "plume").mkdir(parents=True, exist_ok=True); (env.workspace_dir / "plume" / "style.md").write_text("# style")
    (env.agent_home / ".claude").mkdir(parents=True, exist_ok=True); (env.agent_home / ".claude" / ".credentials.json").write_text("SECRET-ABONNEMENT")
    client.post("/api/agents", json={"name": "Veille", "provider": "claude", "mission": "m", "department": "Veille"})
    assert client.post("/api/backups").status_code == 202
    r = _wait(client)
    assert r["last"]["ok"] and len(r["backups"]) == 1 and r["backups"][0]["manual"] and r["backups"][0]["integrity"] == "ok"
    b = r["backups"][0]
    path = env.data_dir.parent / "backups" / "auto" / b["name"]
    assert oct(path.stat().st_mode)[-3:] == "600"
    with tarfile.open(path) as tar:
        names = tar.getnames()
        assert "data/roai.db" in names and "config/discord.json" in names and "workspace/plume/style.md" in names and "MANIFEST.json" in names
        assert not any(".credentials" in n or ".claude" in n for n in names)
        man = json.loads(tar.extractfile("MANIFEST.json").read())
        assert man["integrity"] == "ok" and len(man["db_sha256"]) == 64
        for m in tar.getmembers():
            assert "SECRET-ABONNEMENT" not in (tar.extractfile(m).read().decode("utf-8", "ignore") if m.isfile() else "")
    assert r["includes"] and "jetons d'abonnement Claude et Codex" in r["excludes"] and r["disk"]["free"] > 0


def test_backup_settings_retention_and_delete(client):
    assert client.put("/api/backups/settings", json={"enabled": True, "hour": 25, "keep": 3}).status_code == 422
    s = client.put("/api/backups/settings", json={"enabled": True, "hour": 4, "keep": 2}).json()["settings"]
    assert s == {"enabled": True, "hour": 4, "keep": 2}
    bk = client.app_state.backups
    import asyncio
    for _ in range(4):
        asyncio.run(bk.run(False)); time.sleep(1.05)  # noms à la seconde
    autos = [b for b in client.get("/api/backups").json()["backups"] if not b["manual"]]
    assert len(autos) == 2, "conservation : 2 automatiques"
    name = autos[0]["name"]
    assert client.delete(f"/api/backups/{name}").status_code == 204
    assert client.delete("/api/backups/..%2Fdata%2Froai.db").status_code in (404, 422)
    assert client.delete("/api/backups/roai-20990101-000000.tar.gz").status_code == 404
    assert client.put("/api/backups/settings", json={"enabled": False, "hour": 4, "keep": 2}).json()["next_at"] is None
