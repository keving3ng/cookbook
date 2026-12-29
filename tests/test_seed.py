"""Tests for the example recipes added by `python -m app.seed`."""
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from app.database import SessionLocal
from app.seed import FIXTURES, ORIGINALS, seed

ROOT = Path(__file__).parent.parent


def test_every_fixture_is_seeded_ready_with_its_original(client):
    with SessionLocal() as db:
        seed(db)
    assert set(ORIGINALS) == {path.stem for path in FIXTURES.glob("*.json")}
    recipes = client.get("/api/recipes").json()["recipes"]
    assert {r["url"] for r in recipes} == {f"manual:{name}" for name in ORIGINALS}
    for recipe in recipes:
        compiled = client.get(f"/api/recipes/{recipe['id']}/compiled?status=ready").json()
        assert compiled["revision"] == 1
        body = compiled["body"]
        assert (recipe["title"], recipe["servings"]) == (body["title"], body["servings"])
        assert recipe["instructions"]
        # The original lists the same ingredients and amounts, in the same order.
        for line, ingredient in zip(recipe["ingredients"], body["ingredients"], strict=True):
            assert ingredient["name"] in line.lower()
            assert line.startswith(f"{ingredient['amount'] or ''}")


def test_seeding_again_keeps_changes(client):
    with SessionLocal() as db:
        assert len(seed(db)) == 3
    recipe = client.get("/api/recipes").json()["recipes"][0]
    url = f"/api/recipes/{recipe['id']}/compiled"
    body = {**client.get(url).json()["body"], "title": "My version"}
    client.put(url, json={"base_revision": 1, "status": "ready", "body": body})

    with SessionLocal() as db:
        assert seed(db) == []

    assert client.get("/api/recipes").json()["total"] == 3
    assert client.get(url).json()["body"]["title"] == "My version"


def test_command_run_twice_on_a_new_database_leaves_three_recipes(tmp_path):
    database = tmp_path / "new" / "recipes.db"
    for _ in range(2):
        subprocess.run(
            [sys.executable, "-m", "app.seed"],
            cwd=ROOT, env={**os.environ, "DATABASE_PATH": str(database)}, check=True,
        )
    connection = sqlite3.connect(database)
    try:
        assert connection.execute("SELECT count(*) FROM recipes").fetchone() == (3,)
        saved = connection.execute("SELECT revision, status, body FROM compiled_recipes").fetchall()
    finally:
        connection.close()
    assert [(revision, status) for revision, status, _ in saved] == [(1, "ready")] * 3
    assert all(json.loads(body)["format"] == 1 for *_, body in saved)
