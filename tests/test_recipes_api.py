"""Tests for the recipe API."""
import pytest
import requests
from sqlalchemy import null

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


@pytest.fixture
def fake_site(monkeypatch):
    """Replace the scraper's HTTP call. Returns the list of URLs it asked for."""
    calls = []

    def install(html=RECIPE_HTML, error=None):
        def fake_get(url, **kwargs):
            calls.append(url)
            if error:
                raise error
            response = requests.Response()
            response.status_code = 200
            response.url = url
            response._content = html.encode()
            return response

        monkeypatch.setattr(requests, "get", fake_get)
        return calls

    return install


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
    calls = fake_site()

    response = client.post("/api/recipes", json={"url": RECIPE_URL})

    assert response.status_code == 201, response.text
    assert calls == [RECIPE_URL]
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


def test_add_duplicate_url_is_refused_without_fetching(client, add_recipe, fake_site):
    calls = fake_site()
    add_recipe(url=RECIPE_URL)
    assert client.post("/api/recipes", json={"url": RECIPE_URL}).status_code == 409
    assert calls == []


@pytest.mark.parametrize(
    "url, site",
    [
        ("not a url", {}),
        (RECIPE_URL, {"error": requests.ConnectionError("site is down")}),
        (RECIPE_URL, {"html": '<html lang="en"><body>No recipe here</body></html>'}),
    ],
    ids=["bad-url", "site-down", "no-recipe"],
)
def test_failed_add_stores_nothing(client, fake_site, url, site):
    fake_site(**site)
    response = client.post("/api/recipes", json={"url": url})
    assert response.status_code == 400
    assert response.json()["detail"]
    assert client.get("/api/recipes").json()["total"] == 0
