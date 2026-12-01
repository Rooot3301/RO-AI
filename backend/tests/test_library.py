"""Bibliothèque : rangement rayon → agent → série, recherche, fichiers .md sur disque, rappel du rapport précédent."""
from test_core import AGENT, wait_run

from roai.library import excerpt_of, title_of


def _sched(client, aid, name):
    return client.post("/api/schedules", json={"agent_id": aid, "name": name, "cron": "0 8 * * 1", "prompt": "Veille de la semaine"}).json()


def test_library_tree_series_search_and_files(client):
    st = client.app_state
    a = client.post("/api/agents", json={**AGENT, "name": "Atlas", "department": "Veille"}).json()
    b = client.post("/api/agents", json={**AGENT, "name": "Lyra", "department": "Sécurité"}).json()
    sc = _sched(client, a["id"], "Veille hebdo")
    for _ in range(2):
        wait_run(client, client.post(f"/api/schedules/{sc['id']}/run-now").json()["id"])
    wait_run(client, client.post(f"/api/agents/{b['id']}/run", json={"prompt": "Audit pare-feu"}).json()["id"])
    # une conversation n'est jamais un rapport
    wait_run(client, client.post(f"/api/agents/{b['id']}/run", json={"prompt": "Salut, ça va ?", "via": "chat"}).json()["id"])

    lib = client.get("/api/library").json()
    assert lib["total"] == 3 and lib["all"] == 3
    names = [d["name"] for d in lib["tree"]]
    assert names == ["Sécurité", "Veille"]
    veille = lib["tree"][1]["agents"][0]
    assert veille["name"] == "Atlas" and veille["series"][0]["name"] == "Veille hebdo" and veille["series"][0]["count"] == 2
    newest = lib["items"][0]
    assert newest["agent_name"] == "Lyra" and newest["series"]["name"] == "Missions ponctuelles"
    atlas = [i for i in lib["items"] if i["agent_id"] == a["id"]]
    assert [i["series"]["n"] for i in atlas] == [2, 1]

    # filtres et recherche plein texte (résultat, prompt, nom d'agent, nom de série)
    assert client.get("/api/library", params={"agent": a["id"]}).json()["total"] == 2
    assert client.get("/api/library", params={"dept": "Sécurité"}).json()["total"] == 1
    assert client.get("/api/library", params={"q": "pare-feu"}).json()["total"] == 1
    assert client.get("/api/library", params={"q": "hebdo"}).json()["total"] == 2
    assert client.get("/api/library", params={"q": "100%_"}).json()["total"] == 0

    # lecture : Markdown complet, précédent / suivant dans la série, document .md avec en-tête
    first, second = atlas[1]["run_id"], atlas[0]["run_id"]
    doc = client.get(f"/api/library/{second}").json()
    assert doc["prev"] == first and doc["next"] is None and doc["series_total"] == 2
    assert doc["markdown"].startswith("Terminé") and doc["document"].startswith("---\ntitre: ")
    assert 'serie: "Veille hebdo"' in doc["document"] and "numero: 2" in doc["document"]
    assert client.get("/api/library/run_inexistant").status_code == 404

    # copie sur disque : un fichier par rapport + un index, rien pour la conversation
    assert st.library.sync() == 3 and st.library.sync() == 0
    root = st.library.root
    files = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.md"))
    assert "Index.md" in files and len(files) == 4
    assert any(f.startswith("Veille/Atlas/") and "Veille hebdo n°2" in f for f in files)
    assert "Atlas" in (root / "Index.md").read_text()
    assert client.get(f"/api/library/{second}").json()["file"].startswith("Veille/Atlas/")

    # renommer l'agent déplace ses fichiers (rien de perdu, pas de doublon)
    full = client.get(f"/api/agents/{a['id']}").json()
    body = {k: full[k] for k in ("slug", "name", "description", "provider", "model", "mission", "default_prompt", "department", "domain", "avatar", "enabled", "config")}
    client.put(f"/api/agents/{a['id']}", json={**body, "name": "Atlas Prime"})
    assert st.library.sync() == 2
    files = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.md"))
    assert len(files) == 4 and not any(f.startswith("Veille/Atlas/") for f in files)


def test_previous_report_recalled_for_same_series(client):
    a = client.post("/api/agents", json={**AGENT, "name": "Atlas"}).json()
    sc = _sched(client, a["id"], "Veille hebdo")
    seen = {}
    real = client.app_state.worker.executor.run

    async def spy(cmd, **kw):
        seen["argv"] = " ".join(cmd.argv) + (cmd.stdin or "")
        return await real(cmd, **kw)
    client.app_state.worker.executor.run = spy
    wait_run(client, client.post(f"/api/schedules/{sc['id']}/run-now").json()["id"])
    assert "Ton rapport précédent" not in seen["argv"]          # premier de la série : rien à rappeler
    wait_run(client, client.post(f"/api/schedules/{sc['id']}/run-now").json()["id"])
    assert "Ton rapport précédent de cette série" in seen["argv"] and "Terminé : Veille de la semaine" in seen["argv"]
    # mission ponctuelle : pas de série, pas de rappel
    wait_run(client, client.post(f"/api/agents/{a['id']}/run", json={"prompt": "Fais le point"}).json()["id"])
    assert "Ton rapport précédent" not in seen["argv"]
    # désactivable par agent
    full = client.get(f"/api/agents/{a['id']}").json()
    body = {k: full[k] for k in ("slug", "name", "description", "provider", "model", "mission", "default_prompt", "department", "domain", "avatar", "enabled", "config")}
    client.put(f"/api/agents/{a['id']}", json={**body, "config": {**full["config"], "recall_previous": False}})
    wait_run(client, client.post(f"/api/schedules/{sc['id']}/run-now").json()["id"])
    assert "Ton rapport précédent" not in seen["argv"]


def test_titles_and_excerpts():
    assert title_of("## Rapport\n# 🔴 MonDepot@main · ab12cd3\nSanté…", "Série", "2026-11-30T08:00:00Z") == "🔴 MonDepot@main · ab12cd3"
    assert title_of("**Veille Star Citizen · du 24 au 30 novembre**\n…", "S", None) == "Veille Star Citizen · du 24 au 30 novembre"
    long = "Une très longue première phrase de rapport qui ne ressemble pas du tout à un titre, car elle continue encore et encore et encore."
    assert title_of(long, "Veille hebdo", "2026-11-30T08:00:00Z") == "Veille hebdo · 30/11/2026"
    assert excerpt_of("# Titre\n\nPremier point.\n- Second point", "Titre") == "Premier point. Second point"
