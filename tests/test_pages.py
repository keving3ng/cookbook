"""Pages must work without loading anything from another site."""
import re
import time
from html.parser import HTMLParser
from typing import get_args

import pytest

from app import config
from app.compiler.models import Unit


class AssetParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.assets = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("src"):
            self.assets.append(attrs["src"])
        if tag == "link" and attrs.get("href"):
            self.assets.append(attrs["href"])


@pytest.mark.parametrize("path", ["/", "/import", "/recipes/1", "/recipes/1/edit", "/recipes/1/cook", "/docs"])
def test_page_assets_are_served_by_this_app(client, path):
    page = client.get(path)
    assert page.status_code == 200
    parser = AssetParser()
    parser.feed(page.text)
    assert any(asset.endswith(".js") for asset in parser.assets)
    for asset in parser.assets:
        assert asset.startswith("/static/"), asset
        assert client.get(asset).status_code == 200, asset


@pytest.mark.parametrize("path", ["/", "/import", "/recipes/1", "/recipes/1/edit", "/recipes/1/cook"])
def test_every_page_sends_the_cook_logs_that_are_waiting(client, path):
    assert '<script type="module" src="/static/js/app.js">' in client.get(path).text
    assert "logOutbox().sendWaiting()" in client.get("/static/js/app.js").text


def test_redoc_is_off_because_it_loads_from_a_cdn(client):
    assert client.get("/redoc").status_code == 404


def test_recipe_page_keeps_its_logic_in_a_module_loaded_before_alpine(client):
    page = client.get("/recipes/7").text
    module = page.index('<script type="module" src="/static/js/recipe-page.js">')
    assert module < page.index("alpinejs")
    assert page.count("<script") == 3
    assert 'href="/recipes/7/cook"' in page


def test_import_page_says_when_drafting_is_off(client, monkeypatch):
    page = client.get("/import").text
    assert "Drafting is off." in page and 'importPage(null)' in page
    assert page.index("/static/js/import-page.js") < page.index("alpinejs")
    monkeypatch.setattr(config, "ANTHROPIC_API_KEY", "test-key")
    page = client.get("/import?recipe=7").text
    assert "Drafting is off." not in page and "importPage(7)" in page
    assert "test-key" not in page


def test_edit_page_offers_every_unit_and_loads_its_module_before_alpine(client):
    page = client.get("/recipes/7/edit").text
    assert "editPage(7)" in page
    assert page.index("/static/js/edit-page.js") < page.index("alpinejs")
    for unit in get_args(Unit):
        assert f'<option value="{unit}">' in page
    assert 'href="/recipes/7/edit"' in client.get("/recipes/7").text


def test_cook_page_loads_its_module_before_alpine_and_never_renders_html(client):
    page = client.get("/recipes/7/cook").text
    assert "cookPage(7, null)" in page
    assert page.index("/static/js/cook-page.js") < page.index("alpinejs")
    assert "x-html" not in page


def test_home_page_loads_its_module_before_alpine_and_offers_the_rest(client):
    page = client.get("/").text
    assert 'x-data="homePage"' in page
    assert page.index("/static/js/home-page.js") < page.index("alpinejs")
    assert '@click="showMore"' in page
    assert "`${total} recipe" in page
    assert "x-html" not in page


def test_cook_page_tells_a_new_recipe_from_a_deleted_one_with_the_same_id(client, add_recipe):
    def cook_page(recipe_id):
        page = client.get(f"/recipes/{recipe_id}/cook").text
        return re.search(r"cookPage\((\d+), (\w+)\)", page).groups()

    before = int(time.time() * 1000)
    first_id = add_recipe("Old")
    first = cook_page(first_id)
    assert first == cook_page(first_id)
    assert before <= int(first[1]) <= time.time() * 1000

    assert client.delete(f"/api/recipes/{first_id}").status_code == 204
    assert cook_page(first_id) == (str(first_id), "null")
    time.sleep(0.002)
    assert add_recipe("New") == first_id  # SQLite uses the id again.
    assert int(cook_page(first_id)[1]) > int(first[1])
