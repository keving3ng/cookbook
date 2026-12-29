"""Tests for storing compiled recipes as revisions."""
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import CompiledRecipe, Recipe
from app.services import compiled_recipes as service

FIXTURE = Path(__file__).parent.parent / "app" / "fixtures" / "recipes" / "sausage-pasta.json"


@pytest.fixture
def body():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture
def save(client):
    def put(recipe_id, base_revision, body, status="draft"):
        return client.put(
            f"/api/recipes/{recipe_id}/compiled",
            json={"base_revision": base_revision, "status": status, "body": body},
        )

    return put


def rows(**filters):
    with SessionLocal() as db:
        found = db.query(CompiledRecipe).filter_by(**filters).order_by(CompiledRecipe.id)
        return [(row.revision, row.status, row.body["title"]) for row in found]


def test_each_save_adds_a_revision(client, add_recipe, save, body):
    recipe_id = add_recipe()

    first = save(recipe_id, 0, {**body, "title": "One"}, "ready")
    assert first.status_code == 200, first.text
    assert first.json()["revision"] == 1
    assert first.json()["problems"] == []
    second = save(recipe_id, 1, {**body, "title": "Two"})
    assert second.json()["revision"] == 2

    assert rows() == [(1, "ready", "One"), (2, "draft", "Two")]
    url = f"/api/recipes/{recipe_id}/compiled"
    assert client.get(url).json() == second.json()
    assert client.get(url, params={"status": "ready"}).json() == first.json()


def test_nothing_to_get(client, add_recipe, save, body):
    recipe_id = add_recipe()
    url = f"/api/recipes/{recipe_id}/compiled"
    assert client.get(url).status_code == 404
    assert client.get("/api/recipes/999/compiled").status_code == 404
    save(recipe_id, 0, body, "draft")
    assert client.get(url, params={"status": "ready"}).status_code == 404


def test_save_to_a_missing_recipe(client, save, body):
    assert save(999, 0, body).status_code == 404
    assert rows() == []


@pytest.mark.parametrize("base_revision", [0, 1, 3])
def test_stale_base_is_refused(add_recipe, save, body, base_revision):
    recipe_id = add_recipe()
    save(recipe_id, 0, body)
    save(recipe_id, 1, body)
    before = rows()
    response = save(recipe_id, base_revision, {**body, "title": "Late"})
    assert response.status_code == 409
    assert isinstance(response.json()["detail"], str)
    assert rows() == before


@pytest.mark.parametrize("base_revision", [0, 1])
def test_only_one_of_two_racing_saves_wins(
    add_recipe, save, body, monkeypatch, base_revision
):
    recipe_id = add_recipe()
    if base_revision:
        save(recipe_id, 0, body)

    # Validation runs between the revision check and the insert. Holding both saves
    # there means both have passed the check.
    barrier = threading.Barrier(2, timeout=10)
    validate = service.validate

    def validate_together(value):
        barrier.wait()
        return validate(value)

    monkeypatch.setattr(service, "validate", validate_together)
    with ThreadPoolExecutor(2) as pool:
        racing = [
            pool.submit(save, recipe_id, base_revision, {**body, "title": title})
            for title in ("A", "B")
        ]
        responses = [future.result() for future in racing]

    assert sorted(response.status_code for response in responses) == [200, 409]
    winner = next(r for r in responses if r.status_code == 200).json()["body"]["title"]
    assert rows()[base_revision:] == [(base_revision + 1, "draft", winner)]


def test_recipe_deleted_during_a_save(client, add_recipe, save, body, monkeypatch):
    recipe_id = add_recipe()
    validate = service.validate

    def delete_then_validate(value):
        with SessionLocal() as db:
            db.delete(db.get(Recipe, recipe_id))
            db.commit()
        return validate(value)

    monkeypatch.setattr(service, "validate", delete_then_validate)
    assert save(recipe_id, 0, body).status_code == 404
    assert rows() == []


def test_errors_block_ready_but_not_draft(client, add_recipe, save, body):
    recipe_id = add_recipe(ingredients=[item["name"] for item in body["ingredients"]])
    del body["steps"][0]["until"]  # a warning
    body["servings"] = 0  # an error

    refused = save(recipe_id, 0, body, "ready")
    assert refused.status_code == 422
    assert isinstance(refused.json()["detail"], str)
    problems = refused.json()["problems"]
    assert [(p["level"], p["path"]) for p in problems] == [
        ("error", "servings"), ("warning", "steps[0].until"),
    ]
    assert all(p["message"] for p in problems)
    assert rows() == []

    draft = save(recipe_id, 0, body, "draft")
    assert draft.status_code == 200
    assert draft.json()["problems"] == problems
    assert draft.json()["body"] == body
    assert client.get(f"/api/recipes/{recipe_id}/compiled").json() == draft.json()


def test_warnings_do_not_block_ready(add_recipe, save, body):
    del body["steps"][0]["until"]
    response = save(add_recipe(), 0, body, "ready")
    assert response.status_code == 200
    assert [p["level"] for p in response.json()["problems"]] == ["warning"]


def test_a_check_finds_what_a_draft_would_have_and_saves_nothing(client, add_recipe, save, body):
    recipe_id = add_recipe(ingredients=["1 onion", "2 leeks"])
    body["steps"][3]["uses"][0]["share"] = "1/2"
    body["steps"][1]["time"]["source"] = "estimated"
    checked = client.post(f"/api/recipes/{recipe_id}/compiled/check", json={"body": body})
    assert checked.status_code == 200
    assert rows() == []
    problems = checked.json()["problems"]
    assert [(p["level"], p["path"]) for p in problems] == [
        ("error", "ingredients[4]"), ("warning", "steps[1].time.source"), ("warning", "ingredients"),
    ]
    assert save(recipe_id, 0, body).json()["problems"] == problems


def test_a_check_for_a_missing_recipe_or_without_a_body(client, add_recipe):
    assert client.post("/api/recipes/999/compiled/check", json={"body": {}}).status_code == 404
    url = f"/api/recipes/{add_recipe()}/compiled/check"
    assert client.post(url, json={"body": []}).status_code == 422
    assert client.post(url, json={"body": {}}).json()["problems"]


@pytest.mark.parametrize(
    "value",
    ["NaN", "1e999", r'"\ud800"', "[" * 400 + "]" * 400],
    ids=["nan", "infinity", "half-character", "very-deep"],
)
def test_a_draft_that_could_not_be_read_back_is_refused(client, add_recipe, value):
    response = client.put(
        f"/api/recipes/{add_recipe()}/compiled",
        content='{"base_revision": 0, "status": "draft", "body": {"title": %s}}' % value,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422, response.text
    with SessionLocal() as db:
        assert db.query(CompiledRecipe).count() == 0


@pytest.mark.parametrize(
    "change", [{"status": "done"}, {"base_revision": -1}, {"base_revision": None}, {"body": []}]
)
def test_malformed_save_is_refused(client, add_recipe, body, change):
    request = {"base_revision": 0, "status": "draft", "body": body, **change}
    response = client.put(f"/api/recipes/{add_recipe()}/compiled", json=request)
    assert response.status_code == 422
    assert rows() == []


def test_deleting_a_recipe_deletes_only_its_revisions(client, add_recipe, save, body):
    kept, doomed = add_recipe("Salsa"), add_recipe("Toast")
    for recipe_id in (kept, doomed):
        save(recipe_id, 0, body)
        save(recipe_id, 1, body)

    assert client.delete(f"/api/recipes/{doomed}").status_code == 204

    assert rows(recipe_id=doomed) == []
    assert len(rows(recipe_id=kept)) == 2
    # SQLite gives the freed id to the next recipe, which must start empty.
    assert add_recipe("Soup") == doomed
    assert client.get(f"/api/recipes/{doomed}/compiled").status_code == 404


# The database as it was before compiled recipes. Do not update this with the models.
OLD_SCHEMA = [
    """CREATE TABLE recipes (
        id INTEGER NOT NULL, url VARCHAR NOT NULL, title VARCHAR NOT NULL, description TEXT,
        ingredients JSON NOT NULL, instructions JSON NOT NULL, prep_time INTEGER,
        cook_time INTEGER, servings INTEGER, images JSON, tags JSON,
        created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, PRIMARY KEY (id))""",
    "CREATE UNIQUE INDEX ix_recipes_url ON recipes (url)",
    "CREATE INDEX ix_recipes_id ON recipes (id)",
    """INSERT INTO recipes VALUES (7, 'https://example.com/old', 'Old soup', NULL, '["1 leek"]',
        '["Boil it."]', NULL, 20, 2, NULL, '["Soup"]',
        '2025-01-02 03:04:05.000000', '2025-01-02 03:04:05.000000')""",
]


def test_an_existing_database_keeps_its_recipes_and_gains_the_table(body):
    Base.metadata.drop_all(bind=engine)
    with engine.begin() as connection:
        for statement in OLD_SCHEMA:
            connection.execute(text(statement))
    assert inspect(engine).get_table_names() == ["recipes"]

    with TestClient(app) as client:
        listed = client.get("/api/recipes").json()
        assert [(r["id"], r["title"]) for r in listed["recipes"]] == [(7, "Old soup")]
        saved = client.put(
            "/api/recipes/7/compiled",
            json={"base_revision": 0, "status": "ready", "body": body},
        )
        assert saved.status_code == 200, saved.text
        assert client.delete("/api/recipes/7").status_code == 204
    assert rows() == []
