"""Pages must work without loading anything from another site."""
from html.parser import HTMLParser

import pytest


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


@pytest.mark.parametrize("path", ["/", "/recipes/1", "/docs"])
def test_page_assets_are_served_by_this_app(client, path):
    page = client.get(path)
    assert page.status_code == 200
    parser = AssetParser()
    parser.feed(page.text)
    assert any(asset.endswith(".js") for asset in parser.assets)
    for asset in parser.assets:
        assert asset.startswith("/static/"), asset
        assert client.get(asset).status_code == 200, asset


def test_redoc_is_off_because_it_loads_from_a_cdn(client):
    assert client.get("/redoc").status_code == 404


def test_recipe_page_keeps_its_logic_in_a_module_loaded_before_alpine(client):
    page = client.get("/recipes/7").text
    module = page.index('<script type="module" src="/static/js/recipe-page.js">')
    assert module < page.index("alpinejs")
    assert page.count("<script") == 2
    assert 'href="/recipes/7/cook"' in page
