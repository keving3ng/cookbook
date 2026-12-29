"""Adds the example recipes, ready to cook. Run with `python -m app.seed`.

Running it again adds only what is missing, so changes made to an example are kept.
"""
import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.database import SessionLocal, init_db
from app.models import Recipe
from app.services.compiled_recipes import add_revision

FIXTURES = Path(__file__).parent / "fixtures" / "recipes"

# What a cook would have pasted, by fixture file name. The url is made from that name,
# so renaming a fixture would add a second copy.
ORIGINALS = {
    "buttermilk-pancakes": {
        "description": "Thick, fluffy pancakes, kept warm in the oven until all are fried.",
        "ingredients": [
            "60 g butter, divided",
            "2 cups plain flour",
            "2 tsp baking powder",
            "2 tbsp sugar",
            "1/2 tsp salt",
            "2 eggs",
            "480 ml buttermilk",
            "Maple syrup, to serve",
        ],
        "instructions": [
            "Heat the oven to 90 C with a tray inside, to keep the pancakes warm.",
            "Melt 40 g of the butter, about 2 minutes.",
            "Whisk the flour, baking powder, sugar and salt in a large bowl.",
            "In another bowl, whisk the eggs, buttermilk and melted butter.",
            "Fold the wet mix into the dry mix, leaving some lumps. Rest the batter for 10 minutes.",
            "Heat a frying pan over medium heat for 3 minutes.",
            "Fry the batter in batches with the remaining 20 g butter, about 3 minutes a batch, "
            "until golden on both sides. Keep the cooked pancakes warm in the oven.",
            "Serve with maple syrup.",
        ],
    },
    "sausage-pasta": {
        "description": "Pasta in a quick sausage and tomato sauce.",
        "ingredients": [
            "4 l water",
            "1 onion",
            "3 cloves garlic",
            "400 g sausage meat",
            "800 g chopped tomatoes",
            "350 g dried pasta",
        ],
        "instructions": [
            "Bring the water to a rolling boil in a large pot, about 12 minutes.",
            "Dice the onion and mince the garlic.",
            "Brown the sausage meat in a large pan for 8 minutes, breaking it up, "
            "until there is no pink left.",
            "Add the onion, garlic and tomatoes to the sausage and simmer for 15 minutes, "
            "until thickened.",
            "Cook the pasta in the boiling water for 10 minutes, until just tender, "
            "so it is ready with the sauce.",
            "Drain the pasta and toss it with the sauce.",
        ],
    },
    "shakshuka": {
        "description": "Eggs poached in a spiced tomato and pepper sauce.",
        "ingredients": [
            "2 tbsp olive oil",
            "1 onion",
            "1 red pepper",
            "2 cloves garlic",
            "1 1/2 tsp ground cumin",
            "400 g chopped tomatoes",
            "3 eggs",
            "Salt, to taste",
        ],
        "instructions": [
            "Slice the onion and red pepper, and mince the garlic.",
            "Heat the olive oil in a frying pan. Soften the vegetables with the cumin "
            "for 8 minutes, until starting to colour.",
            "Stir in the tomatoes, season with salt and simmer for 10 minutes, "
            "until thick enough to hold a well.",
            "Make wells in the sauce, crack in the eggs and cover. Cook for 6 minutes, "
            "until the whites are set.",
            "Take off the heat and serve at once.",
        ],
    },
}


def seed(db: Session) -> list[str]:
    """Add the missing example recipes, all or none. Returns their titles"""
    added = []
    for name, original in ORIGINALS.items():
        url = f"manual:{name}"
        if db.query(Recipe.id).filter(Recipe.url == url).first():
            continue
        body = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
        recipe = Recipe(url=url, title=body["title"], servings=body["servings"], **original)
        db.add(recipe)
        db.flush()
        add_revision(db, recipe.id, base_revision=0, status="ready", body=body)
        added.append(recipe.title)
    db.commit()
    return added


def main() -> None:
    init_db()
    with SessionLocal() as db:
        added = seed(db)
    for title in added:
        print(f"Added {title}")
    print(f"{len(added)} added, {len(ORIGINALS) - len(added)} already there")


if __name__ == "__main__":
    main()
