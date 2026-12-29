"""Shared fixtures: a temporary database and no network."""
import os
import socket
import tempfile

# app.config reads this on import, so it must be set before the app is imported.
_tmp = tempfile.TemporaryDirectory(prefix="cookbook-tests-")
os.environ["DATABASE_PATH"] = os.path.join(_tmp.name, "recipes.db")
# A key in the environment or in .env must never reach a test. Empty values win over .env.
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["COOKBOOK_MODEL"] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.recipe import Recipe  # noqa: E402


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """Fail loudly if a test tries to reach a live site."""

    def refuse(*args, **kwargs):
        raise AssertionError("tests must not use the network")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)


@pytest.fixture
def client():
    Base.metadata.drop_all(bind=engine)
    # Errors become 500 responses, as they do for a real browser.
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.fixture
def add_recipe(client):
    """Store a recipe directly and return its id."""

    def add(title="Toast", **fields):
        values = {
            "url": f"https://example.com/{title}",
            "ingredients": ["2 slices bread"],
            "instructions": ["Toast the bread."],
            **fields,
        }
        with SessionLocal() as db:
            recipe = Recipe(title=title, **values)
            db.add(recipe)
            db.commit()
            return recipe.id

    return add
