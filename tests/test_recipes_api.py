"""Tests for the recipe API."""
import json
import re
from datetime import datetime

import pytest
import requests
from sqlalchemy import null

from app.api import recipes

RECIPE_URL = "https://example.com/creme-brulee"
RECIPE_HTML = """
<html lang="en"><head><script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Recipe",
  "name": "Crème brûlée",
  "description": "A set custard.",
  "recipeIngredient": ["500 ml cream", "6 egg yolks"],
  "recipeInstructions": [
    {"@type": "HowToStep", "text": "Warm the cream."},
    {"@type": "HowToStep", "text": "Whisk in the yolks."}
  ],
  "prepTime": "PT15M",
  "cookTime": "PT40M",
  "recipeYield": "6 servings",
  "image": "https://example.com/creme.jpg",
  "recipeCategory": "Dessert",
  "recipeCuisine": "French"
}
</script></head><body></body></html>
"""


def titles(response):
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == len(body["recipes"])
    return {recipe["title"] for recipe in body["recipes"]}


# None is stored as JSON null, null() as SQL NULL. Both occur in real databases.
@pytest.mark.parametrize("empty", [None, null()], ids=["json-null", "sql-null"])
@pytest.mark.parametrize("field", ["images", "tags"])
def test_null_list_reads_as_empty(client, add_recipe, field, empty):
    recipe_id = add_recipe(**{field: empty})

    single = client.get(f"/api/recipes/{recipe_id}")
    assert single.status_code == 200
    assert single.json()[field] == []

    listed = client.get("/api/recipes")
    assert listed.status_code == 200
    assert listed.json()["recipes"][0][field] == []


def test_stored_images_and_tags_are_returned(client, add_recipe):
    recipe_id = add_recipe(images=["https://example.com/a.jpg"], tags=["Snack"])
    body = client.get(f"/api/recipes/{recipe_id}").json()
    assert body["images"] == ["https://example.com/a.jpg"]
    assert body["tags"] == ["Snack"]


def test_get_missing_recipe(client):
    assert client.get("/api/recipes/999").status_code == 404


@pytest.fixture
def three_recipes(add_recipe):
    add_recipe("Crème brûlée", ingredients=["500 ml cream"], tags=["Dessert", "French"])
    add_recipe("Salsa", ingredients=["2 Jalapeño peppers", "50% less salt"], tags=["Entrée"])
    add_recipe("Toast", tags=None)


@pytest.mark.parametrize(
    "search, expected",
    [
        ("salsa", {"Salsa"}),
        ("crème", {"Crème brûlée"}),
        ("CRÈME BRÛLÉE", {"Crème brûlée"}),
        ("creme", {"Crème brûlée"}),
        ("cre\u0300me", {"Crème brûlée"}),
        ("cream", {"Crème brûlée"}),
        ("jalapeño", {"Salsa"}),
        ("JALAPEÑO", {"Salsa"}),
        ("jalapeno", {"Salsa"}),
        ("bread", {"Toast"}),
        # Punctuation is ordinary text: not a wildcard, not JSON syntax.
        ("%", {"Salsa"}),
        ("_", set()),
        ('"', set()),
        ("nothing like this", set()),
    ],
)
def test_search(client, three_recipes, search, expected):
    assert titles(client.get("/api/recipes", params={"search": search})) == expected


@pytest.mark.parametrize(
    "tag, expected",
    [
        ("Dessert", {"Crème brûlée"}),
        ("french", {"Crème brûlée"}),
        ("entrée", {"Salsa"}),
        ("ENTRÉE", {"Salsa"}),
        ("null", set()),
        ("Breakfast", set()),
    ],
)
def test_filter_by_tag(client, three_recipes, tag, expected):
    assert titles(client.get("/api/recipes", params={"tag": tag})) == expected


def test_search_and_tag_must_both_match(client, three_recipes):
    both = client.get("/api/recipes", params={"search": "cream", "tag": "French"})
    assert titles(both) == {"Crème brûlée"}
    neither = client.get("/api/recipes", params={"search": "cream", "tag": "Entrée"})
    assert titles(neither) == set()


def test_total_counts_matches_beyond_the_page(client, add_recipe):
    for number in range(3):
        add_recipe(f"Soup {number}", ingredients=["leek", "leek tops"])
    body = client.get("/api/recipes", params={"search": "leek", "limit": 2}).json()
    assert body["total"] == 3
    assert len(body["recipes"]) == 2


def test_pages_of_any_size_reach_every_recipe_once(client, add_recipe):
    saved_at = datetime(2026, 1, 1)
    ids = [add_recipe(f"Soup {number}", created_at=saved_at) for number in range(101)]
    found, sizes = [], [1, 30, 50, 100]
    for limit in sizes:
        page = client.get("/api/recipes", params={"skip": len(found), "limit": limit}).json()
        assert page["total"] == 101
        found += [recipe["id"] for recipe in page["recipes"]]
    assert found == ids[::-1]


def test_delete_removes_only_that_recipe(client, add_recipe):
    doomed = add_recipe("Toast")
    kept = add_recipe("Salsa")

    response = client.delete(f"/api/recipes/{doomed}")
    assert response.status_code == 204
    assert response.content == b""

    assert client.get(f"/api/recipes/{doomed}").status_code == 404
    assert client.get(f"/api/recipes/{kept}").status_code == 200


def test_delete_missing_recipe(client):
    assert client.delete("/api/recipes/999").status_code == 404


def test_add_recipe(client, fake_site):
    fake_site.add(RECIPE_URL, RECIPE_HTML)

    response = client.post("/api/recipes", json={"url": f" {RECIPE_URL}#comments "})

    assert response.status_code == 201, response.text
    assert fake_site.calls == [RECIPE_URL]
    body = response.json()
    expected = {
        "url": RECIPE_URL,
        "title": "Crème brûlée",
        "description": "A set custard.",
        "ingredients": ["500 ml cream", "6 egg yolks"],
        "instructions": ["Warm the cream.", "Whisk in the yolks."],
        "prep_time": 15,
        "cook_time": 40,
        "servings": 6,
        "images": ["https://example.com/creme.jpg"],
        "tags": ["Dessert", "French"],
    }
    assert {key: body[key] for key in expected} == expected
    assert client.get(f"/api/recipes/{body['id']}").json() == body


@pytest.mark.parametrize(
    "field, written, name, expected",
    [
        ("recipeYield", "1 serving", "servings", 1),
        ("recipeYield", 1000, "servings", 1000),
        ("recipeYield", "1000 servings", "servings", 1000),
        ("recipeYield", "1001 servings", "servings", None),
        ("recipeYield", f"{'9' * 25} servings", "servings", None),
        ("recipeYield", int("9" * 25), "servings", None),
        ("prepTime", "PT1M", "prep_time", 1),
        ("prepTime", f"PT{'9' * 25}M", "prep_time", None),
        ("cookTime", "PT525600M", "cook_time", 525_600),
        ("cookTime", "PT525601M", "cook_time", None),
        ("cookTime", f"PT{'9' * 25}M", "cook_time", None),
    ],
)
def test_cookbook_21_a_number_too_large_to_be_true_is_left_out(
    client, fake_site, field, written, name, expected
):
    page = ld_json(**{
        "name": "Pie", "recipeIngredient": ["1 apple"], "recipeInstructions": "Bake.",
        field: written,
    })
    fake_site.add(RECIPE_URL, page)
    response = client.post("/api/recipes", json={"url": RECIPE_URL})
    assert response.status_code == 201, response.text
    assert response.json()[name] == expected
    assert client.get("/api/recipes").json()["recipes"][0][name] == expected


@pytest.mark.parametrize(
    "typed", [RECIPE_URL, "HTTPS://Example.com:443/creme-brulee#top"], ids=["same", "other-form"]
)
def test_a_saved_link_names_the_recipe_without_fetching(client, add_recipe, fake_site, typed):
    recipe_id = add_recipe(url=RECIPE_URL)
    response = client.post("/api/recipes", json={"url": typed})
    assert response.status_code == 409
    assert response.json() == {"detail": "This link is already saved.", "recipe_id": recipe_id}
    assert fake_site.calls == []


def test_a_link_saved_by_an_older_version_is_found_as_it_was_typed(client, add_recipe, fake_site):
    recipe_id = add_recipe(url="https://Example.com/a#b")
    response = client.post("/api/recipes", json={"url": "https://Example.com/a#b"})
    assert (response.status_code, response.json()["recipe_id"]) == (409, recipe_id)


def test_a_link_that_redirects_to_a_saved_page_names_that_recipe(client, add_recipe, fake_site):
    fake_site.add("https://short.example/x", location=RECIPE_URL)
    fake_site.add(RECIPE_URL, RECIPE_HTML)
    recipe_id = add_recipe(url=RECIPE_URL)
    response = client.post("/api/recipes", json={"url": "https://short.example/x"})
    assert (response.status_code, response.json()["recipe_id"]) == (409, recipe_id)


def test_the_same_link_added_twice_at_once_is_saved_once(client, add_recipe, fake_site, monkeypatch):
    fake_site.add(RECIPE_URL, RECIPE_HTML)
    look_up, lookups = recipes._saved_link, []

    def saved_link(db, *urls):
        lookups.append(urls)
        if len(lookups) == 2:  # Both have fetched the page, and the other request saves first.
            add_recipe(url=RECIPE_URL)
            return None
        return look_up(db, *urls)

    monkeypatch.setattr(recipes, "_saved_link", saved_link)
    response = client.post("/api/recipes", json={"url": RECIPE_URL})
    assert (response.status_code, response.json()["recipe_id"]) == (409, 1)
    assert client.get("/api/recipes").json()["total"] == 1


def ld_json(**fields):
    recipe = {"@context": "https://schema.org", "@type": "Recipe", **fields}
    return f'<html><script type="application/ld+json">{json.dumps(recipe)}</script></html>'


@pytest.mark.parametrize(
    "url, page, reason",
    [
        ("not a url", None, "Only links that start with http"),
        (RECIPE_URL, None, "could not be reached"),
        (RECIPE_URL, "<html>No recipe here</html>", "No recipe could be found"),
        (RECIPE_URL, ld_json(name="Pie", recipeIngredient=["1 apple"]), "Only part of a recipe"),
        # The library would fetch this link again by itself if it were handed the empty page.
        (RECIPE_URL, "", "empty page"),
        # Nor may it fetch what this page names. MarleySpoon's own scraper would.
        (
            "https://marleyspoon.com/menu/12-pie",
            '<script>gon.current_brand="ms";gon.current_country="US";gon.api_token="t";'
            'gon.api_host="http://127.0.0.1";</script>',
            "No recipe could be found",
        ),
    ],
    ids=["bad-url", "site-down", "no-recipe", "no-instructions", "empty", "page-names-a-host"],
)
def test_failed_add_stores_nothing(client, fake_site, monkeypatch, url, page, reason):
    used = []
    monkeypatch.setattr(requests.Session, "request", lambda *args, **kwargs: used.append(args))
    if page is not None:
        fake_site.add(url, page)
    response = client.post("/api/recipes", json={"url": url})
    assert response.status_code == 400
    assert reason in response.json()["detail"]
    assert client.get("/api/recipes").json()["total"] == 0
    assert used == []


# --- Pasted text

PASTED = {
    "title": " Toast ", "servings": 2, "description": "Crisp.\n",
    "ingredients": ["2 slices bread", "", " butter "], "instructions": ["Toast the bread.", " "],
}


def test_pasted_text_is_saved_without_blank_lines(client):
    response = client.post("/api/recipes/text", json=PASTED)
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["title"], body["servings"], body["description"]) == ("Toast", 2, "Crisp.")
    assert body["ingredients"] == ["2 slices bread", "butter"]
    assert body["instructions"] == ["Toast the bread."]
    assert re.fullmatch(r"manual:[0-9a-f-]{36}", body["url"])
    assert client.get(f"/api/recipes/{body['id']}").json() == body
    # The same text again is another recipe.
    assert client.post("/api/recipes/text", json=PASTED).json()["url"] != body["url"]


@pytest.mark.parametrize(
    "change, missing",
    [
        ({"title": " "}, "Please add a title."),
        ({"ingredients": [" "]}, "Please add at least one ingredient."),
        ({"instructions": []}, "Please add at least one instruction."),
    ],
)
def test_pasted_text_needs_every_part(client, change, missing):
    response = client.post("/api/recipes/text", json=PASTED | change)
    assert (response.status_code, response.json()["detail"]) == (422, missing)
    assert client.get("/api/recipes").json()["total"] == 0
