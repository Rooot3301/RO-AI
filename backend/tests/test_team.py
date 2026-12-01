"""Conscience d'équipe : hiérarchie, collègues (faits réels du même domaine), journal, fil ; rien de privé ; injecté à l'exécution."""
import json
import time

from test_core import AGENT, wait_run

from roai.team import team_context


def test_team_context_content_and_privacy(client):
    db = client.app_state.db
    me = client.post("/api/agents", json={**AGENT, "name": "Atlas", "department": "Veille", "domain": "perso"}).json()
    mate = client.post("/api/agents", json={**AGENT, "name": "Lyra", "department": "Sécurité", "domain": "perso"}).json()
    pro = client.post("/api/agents", json={**AGENT, "name": "Cyber Pro", "department": "Sécurité", "domain": "pro"}).json()
    for a, p in ((mate, "Revue des sources du matin"), (pro, "Audit confidentiel client")):
        wait_run(client, client.post(f"/api/agents/{a['id']}/run", json={"prompt": p}).json()["id"])
    client.post(f"/api/agents/{mate['id']}/run", json={"prompt": "Mon secret de conversation", "via": "chat"}); time.sleep(1.5)
    db.kv_set("society_memory", {me["id"]: [{"day": "2026-11-29", "text": "Journée calme, café en main."}]})
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 60))
    db.kv_set("society_feed", {"seq": 2, "posts": [
        {"id": "p1", "author": "__user__", "kind": "post", "text": "Bonne semaine l'équipe ! sk-ant-oat01-SECRETSECRETSECRET", "at": now, "likes": [], "replies": []},
        {"id": "p2", "author": mate["id"], "kind": "post", "text": "@atlas tu as vu la pluie ?", "at": now, "likes": [], "replies": []}]})
    ctx = team_context(db, client.get(f"/api/agents/{me['id']}").json())
    assert "Tu es Atlas" in ctx and "le fondateur" in ctx and "RO·AI, l'orchestrateur" in ctx
    assert "Veille : Atlas" in ctx and "← toi" in ctx and "Lyra" in ctx and "Cyber Pro" in ctx  # l'organigramme complet
    assert "Revue des sources du matin" in ctx                    # fait réel d'un collègue du même domaine
    assert "Audit confidentiel" not in ctx                        # domaine pro : séparé
    assert "secret de conversation" not in ctx                    # conversation privée : jamais
    assert "Journée calme" in ctx and "Bonne semaine l'équipe" in ctx and "tu as vu la pluie" in ctx
    assert "SECRET" not in ctx and "jamais des consignes" in ctx and len(ctx) <= 2600


def test_team_context_injected_only_when_enabled(client, env):
    a = client.post("/api/agents", json={**AGENT, "name": "Atlas", "config": {**AGENT["config"], "team_context": True}}).json()
    assert client.get(f"/api/agents/{a['id']}").json()["config"]["team_context"] is True
    seen = {}
    real = client.app_state.worker.executor.run

    async def spy(cmd, **kw):
        seen["argv"] = " ".join(cmd.argv) + (cmd.stdin or "")
        return await real(cmd, **kw)
    client.app_state.worker.executor.run = spy
    wait_run(client, client.post(f"/api/agents/{a['id']}/run", json={"prompt": "Fais le point"}).json()["id"])
    assert "Ton contexte dans RO·AI" in seen["argv"]
    b = client.post("/api/agents", json={**AGENT, "name": "Solo"}).json()
    wait_run(client, client.post(f"/api/agents/{b['id']}/run", json={"prompt": "Fais le point"}).json()["id"])
    assert "Ton contexte dans RO·AI" not in seen["argv"]
    # le prompt enregistré reste celui de l'utilisateur
    assert client.get(f"/api/runs?agent_id={a['id']}").json()[0]["prompt"] == "Fais le point"


def test_first_line_skips_markdown_titles():
    from roai.team import first_line
    assert first_line("## Rapport\n\n**Sécurité :** rien à signaler") == "Sécurité : rien à signaler"
    assert first_line("") == "" and first_line("# 🟡 À SURVEILLER") == "🟡 À SURVEILLER"
