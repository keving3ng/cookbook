"""Tests for saving the timings of finished cooks."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from sqlalchemy import event

from app.database import SessionLocal, engine
from app.models import CompiledRecipe, CookLog, Recipe

FIXTURE = Path(__file__).parent.parent / "app" / "fixtures" / "recipes" / "sausage-pasta.json"
BODY = json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture
def add_ready(add_recipe):
    def add(title="Pasta"):
        recipe_id = add_recipe(title)
        with SessionLocal() as db:
            for revision, status in ((1, "ready"), (2, "draft")):
                db.add(CompiledRecipe(recipe_id=recipe_id, revision=revision, status=status, body=BODY))
            db.commit()
        return recipe_id

    return add


def log(day=1, actual=540, steps=("chop",), **changes):
    return {
        "revision": 1,
        "servings": 4,
        "started_at": f"2026-12-{day:02}T18:00:00.123Z",
        "steps": [
            {"step_id": step, "expected_seconds": 300, "actual_seconds": actual} for step in steps
        ],
        **changes,
    }


@pytest.fixture
def send(client):
    return lambda recipe_id, body: client.post(f"/api/recipes/{recipe_id}/cook-logs", json=body)


def rows():
    with SessionLocal() as db:
        found = db.query(CookLog).order_by(CookLog.started_at, CookLog.id)
        return [(row.recipe_id, row.started_at.day, row.step_id, row.actual_seconds) for row in found]


def test_a_cook_is_saved_and_answered_with_all_cooks_latest_first(add_ready, send):
    recipe_id, other = add_ready(), add_ready("Other")
    send(other, log(9))
    # A cook that could not be sent at once arrives after a later one.
    send(recipe_id, log(5, 500, ["chop", "brown"]))
    response = send(recipe_id, log(3, 400, servings=8))
    assert response.status_code == 200, response.text
    assert response.json() == {"timings": [
        {"step_id": "chop", "servings": 4, "expected_seconds": 300, "actual_seconds": 500},
        {"step_id": "brown", "servings": 4, "expected_seconds": 300, "actual_seconds": 500},
        {"step_id": "chop", "servings": 8, "expected_seconds": 300, "actual_seconds": 400},
    ]}
    with SessionLocal() as db:
        saved = db.query(CookLog).filter_by(recipe_id=recipe_id, servings=8).one()
        assert (saved.revision, saved.started_at.isoformat()) == (1, "2026-12-03T18:00:00.123000")
        assert saved.created_at


def test_a_log_sent_twice_is_saved_once(add_ready, send):
    recipe_id = add_ready()
    first = send(recipe_id, log())
    assert send(recipe_id, log()).json() == first.json()
    # The same moment written in another time zone is the same cook.
    send(recipe_id, log(started_at="2026-12-01T13:00:00.123-05:00"))
    assert rows() == [(recipe_id, 1, "chop", 540)]


def test_a_log_sent_many_times_at_once_is_saved_once(add_ready, send):
    recipe_id = add_ready()
    with ThreadPoolExecutor(4) as pool:
        answers = list(pool.map(lambda _: send(recipe_id, log()), range(12)))
    assert {answer.status_code for answer in answers} == {200}
    assert rows() == [(recipe_id, 1, "chop", 540)]


def test_a_cook_that_was_undone_and_finished_again_replaces_the_first(add_ready, send):
    recipe_id = add_ready()
    send(recipe_id, log(1, 300, ["chop", "toss"]))
    send(recipe_id, log(1, 600))
    assert rows() == [(recipe_id, 1, "chop", 600)]


@pytest.mark.parametrize("change", [
    {"revision": 3},
    {"revision": 2},  # a draft, which cannot be cooked
    {"servings": 0},
    {"servings": 10**30},
    {"started_at": "2026-12-01T18:00:00"},  # no time zone
    {"steps": log(steps=["no_such_step"])["steps"]},
    {"steps": log(steps=["chop", "chop"])["steps"]},
    {"steps": log(actual=-1)["steps"]},
])
def test_a_log_that_does_not_fit_is_refused_and_keeps_what_was_saved(add_ready, send, change):
    recipe_id = add_ready()
    send(recipe_id, log())
    assert send(recipe_id, log(**change)).status_code == 422
    assert rows() == [(recipe_id, 1, "chop", 540)]


def test_a_missing_recipe(send):
    response = send(999, log())
    # The browser forgets a log only for exactly this answer.
    assert (response.status_code, response.json()) == (404, {"detail": "Recipe not found"})


def test_deleting_a_recipe_deletes_only_its_logs(client, add_ready, send):
    kept, doomed = add_ready(), add_ready("Doomed")
    send(kept, log())
    send(doomed, log())
    assert client.delete(f"/api/recipes/{doomed}").status_code == 204
    assert rows() == [(kept, 1, "chop", 540)]


def test_recipe_deleted_during_a_save(add_ready, send):
    recipe_id = add_ready()
    deleted = []

    def delete_recipe(_connection, _cursor, statement, *_):
        if statement.startswith("DELETE FROM cook_logs") and not deleted:
            deleted.append(recipe_id)
            with SessionLocal() as db:
                db.delete(db.get(Recipe, recipe_id))
                db.commit()

    event.listen(engine, "before_cursor_execute", delete_recipe)
    try:
        assert send(recipe_id, log()).status_code == 404
    finally:
        event.remove(engine, "before_cursor_execute", delete_recipe)
    assert deleted and rows() == []
