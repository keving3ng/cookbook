"""Shared fixtures: a temporary database and no network."""
import os
import socket
import tempfile
import threading

# app.config reads this on import, so it must be set before the app is imported.
_tmp = tempfile.TemporaryDirectory(prefix="cookbook-tests-")
os.environ["DATABASE_PATH"] = os.path.join(_tmp.name, "recipes.db")
# A key in the environment or in .env must never reach a test. Empty values win over .env.
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["COOKBOOK_MODEL"] = ""
os.environ["COOKBOOK_HOSTS"] = "http://testserver:8000/, :3000"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.recipe import Recipe  # noqa: E402
from app.services import page_fetcher  # noqa: E402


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


class FakeSite:
    """Answers the page fetcher with raw HTTP over a local socket pair.

    Every host has a public address unless `addresses` says otherwise.
    """

    def __init__(self):
        self.answers = {}
        self.addresses = {}
        self.calls = []  # The URLs asked for
        self.connected = []  # The addresses connected to
        self._hosts = {}

    def add(self, url, body="", status=200, location=None, headers=(), raw=None):
        body = body.encode() if isinstance(body, str) else body
        lines = [f"HTTP/1.1 {302 if location else status} X", *headers]
        lines += [f"Location: {location}"] if location else [f"Content-Length: {len(body)}"]
        self.answers[url] = raw or "\r\n".join([*lines, "", ""]).encode() + body

    def getaddrinfo(self, host, port, *args, **kwargs):
        # A different address for each host shows which one was meant.
        default = [f"93.184.216.{len(self._hosts) + 1}"]
        found = self.addresses.get(host, default)
        self._hosts.update({address: host for address in found})
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port)) for address in found]

    def open_socket(self, address, port, timeout):
        self.connected.append(address)
        ours, theirs = socket.socketpair()
        threading.Thread(target=self._serve, args=(theirs,), daemon=True).start()
        return ours

    def _serve(self, sock):
        with sock:
            request = b""
            while b"\r\n\r\n" not in request:
                received = sock.recv(4096)
                if not received:
                    return
                request += received
            path = request.split()[1].decode()
            host = request.split(b"Host: ")[1].split(b"\r\n")[0].decode()
            url = next((u for u in self.answers if u.split("//")[1] == host + path), None)
            self.calls.append(url or f"//{host}{path}")
            answer = self.answers.get(url, b"")  # Unknown pages hang up without an answer.
            try:
                if callable(answer):
                    answer(sock)
                else:
                    sock.sendall(answer)
            except OSError:
                pass  # The fetcher stopped reading.


@pytest.fixture
def fake_site(monkeypatch, no_network):
    site = FakeSite()
    monkeypatch.setattr(socket, "getaddrinfo", site.getaddrinfo)
    monkeypatch.setattr(page_fetcher, "_open_socket", site.open_socket)
    # The fake speaks plain HTTP on every port, so https addresses are not encrypted here.
    monkeypatch.setattr(page_fetcher, "_secure", lambda sock, host: sock)
    return site
