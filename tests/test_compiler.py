"""Tests for the compiled recipe format, its validator and the fixture recipes."""
import json
from fractions import Fraction
from pathlib import Path

import pytest

from app.compiler import InvalidRecipe, load, parse_amount, validate

FIXTURES = Path(__file__).parent.parent / "app" / "fixtures" / "recipes"
NAMES = ["buttermilk-pancakes", "sausage-pasta", "shakshuka"]
DELETE = object()


def fixture(name):
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def change(body, *path, to):
    """Change, add or delete one value. Returns the body."""
    target = body
    for key in path[:-1]:
        target = target[key]
    if to is DELETE:
        del target[path[-1]]
    elif isinstance(target, list) and path[-1] == len(target):
        target.append(to)
    else:
        target[path[-1]] = to
    return body


def found(body, level):
    problems = validate(body)
    assert all(p.message and p.level in ("error", "warning") for p in problems)
    json.dumps([vars(p) for p in problems], ensure_ascii=False).encode("utf-8")
    return [(p.path, p.message) for p in problems if p.level == level]


@pytest.mark.parametrize("name", NAMES)
def test_fixtures_have_no_errors(name):
    assert found(fixture(name), "error") == []


def test_cookbook_18_load_keeps_who_chose_the_servings():
    body = fixture("sausage-pasta")
    assert load(body).servings_source == "recipe"
    assert load(body | {"servings_source": "estimated"}).servings_source == "estimated"


def test_pasta_has_no_warnings():
    # The warning tests below change one thing in it, so it must start clean.
    assert validate(fixture("sausage-pasta")) == []


# In the pasta: steps are 0 boil_water, 1 chop, 2 brown, 3 simmer, 4 cook_pasta, 5 toss.
# Each case makes one change and expects exactly one error.
ONE_ERROR = {
    # Missing fields
    **{
        f"no recipe {name}": ([name], DELETE, name, "is missing")
        for name in ("format", "title", "servings", "ingredients", "steps")
    },
    **{
        f"no ingredient {name}": (
            ["ingredients", 0, name], DELETE, f"ingredients[0].{name}", "is missing",
        )
        for name in ("name", "amount", "unit")
    },
    **{
        f"no step {name}": (["steps", 5, name], DELETE, f"steps[5].{name}", "is missing")
        for name in ("id", "do", "makes", "uses", "after", "attention", "time", "needs")
    },
    **{
        f"no time {name}": (
            ["steps", 0, "time", name], DELETE, f"steps[0].time.{name}", "is missing",
        )
        for name in ("minutes", "scale")
    },
    "no servings_per_batch": (
        ["steps", 2, "time", "servings_per_batch"], DELETE,
        "steps[2].time.servings_per_batch", "is missing",
    ),
    # Badly typed fields
    "bad servings_source": (["servings_source"], "maybe", "servings_source", "must be one of"),
    "format 2": (["format"], 2, "format", "must be 1"),
    "format true": (["format"], True, "format", "must be 1"),
    "blank title": (["title"], " ", "title", "must be text"),
    "servings 0": (["servings"], 0, "servings", "1 or more"),
    "servings 1001": (["servings"], 1001, "servings", "at most 1000"),
    "servings 25 digits": (["servings"], 10**25 - 1, "servings", "at most 1000"),
    "servings text": (["servings"], "4", "servings", "whole number"),
    "servings true": (["servings"], True, "servings", "whole number"),
    "servings 2.5": (["servings"], 2.5, "servings", "whole number"),
    "ingredients text": (["ingredients"], "flour", "ingredients", "must be a list"),
    "steps object": (["steps"], {}, "steps", "must be a list"),
    "no steps at all": (["steps"], [], "steps", "at least one"),
    "ingredient name": (["ingredients", 0, "name"], None, "ingredients[0].name", "must be text"),
    "amount number": (["ingredients", 0, "amount"], 4, "ingredients[0].amount", "must be text"),
    "amount words": (["ingredients", 0, "amount"], "a few", "ingredients[0].amount", "number"),
    "amount zero": (["ingredients", 0, "amount"], "0", "ingredients[0].amount", "above zero"),
    "amount over zero": (["ingredients", 0, "amount"], "1/0", "ingredients[0].amount", "number"),
    "unit": (["ingredients", 0, "unit"], "pint", "ingredients[0].unit", "must be one of"),
    "unit list": (["ingredients", 0, "unit"], ["g"], "ingredients[0].unit", "must be one of"),
    "ingredient scale": (["ingredients", 0, "scale"], "up", "ingredients[0].scale", "one of"),
    "density": (["ingredients", 0, "grams_per_ml"], 0.5, "ingredients[0].grams_per_ml", "text"),
    "step id": (["steps", 5, "id"], "Toss it", "steps[5].id", "lowercase"),
    "do": (["steps", 5, "do"], 7, "steps[5].do", "must be text"),
    "makes": (["steps", 5, "makes"], [], "steps[5].makes", "must be text"),
    "uses text": (["steps", 5, "uses"], "pasta", "steps[5].uses", "must be a list"),
    "uses item": (["steps", 5, "uses"], ["pasta"], "steps[5].uses[0]", "must be an object"),
    "after text": (["steps", 5, "after"], "simmer", "steps[5].after", "must be a list"),
    "after item": (["steps", 5, "after", 2], {}, "steps[5].after[2]", "id of a step"),
    "attention": (["steps", 5, "attention"], "none", "steps[5].attention", "must be one of"),
    "time number": (["steps", 5, "time"], 2, "steps[5].time", "must be an object"),
    "minutes 0": (["steps", 5, "time", "minutes"], 0, "steps[5].time.minutes", "1 or more"),
    "minutes over a year": (["steps", 5, "time", "minutes"], 525_601,
                            "steps[5].time.minutes", "at most 525600"),
    "minutes 25 digits": (["steps", 5, "time", "minutes"], 10**25 - 1,
                          "steps[5].time.minutes", "at most 525600"),
    "time scale": (["steps", 5, "time", "scale"], "x", "steps[5].time.scale", "must be one of"),
    "batch size": (["steps", 2, "time", "servings_per_batch"], 0,
                   "steps[2].time.servings_per_batch", "1 or more"),
    "batch size 1001": (["steps", 2, "time", "servings_per_batch"], 1001,
                        "steps[2].time.servings_per_batch", "at most 1000"),
    "source": (["steps", 5, "time", "source"], "x", "steps[5].time.source", "must be one of"),
    "needs text": (["steps", 5, "needs"], "oven", "steps[5].needs", "must be a list"),
    "needs item": (["steps", 5, "needs"], [1], "steps[5].needs[0]", "equipment"),
    "until": (["steps", 0, "until"], 5, "steps[0].until", "must be text"),
    "holds_min negative": (["steps", 4, "holds_min"], -1, "steps[4].holds_min", "0 or more"),
    "holds_min null": (["steps", 4, "holds_min"], None, "steps[4].holds_min", "0 or more"),
    "share number": (["steps", 0, "uses", 0, "share"], 1, "steps[0].uses[0].share", "text"),
    # Unknown keys
    "recipe key": (["author"], "me", "author", "not a known field"),
    "ingredient key": (["ingredients", 0, "x"], 1, "ingredients[0].x", "not a known field"),
    "step key": (["steps", 0, "x"], 1, "steps[0].x", "not a known field"),
    "use key": (["steps", 0, "uses", 0, "x"], 1, "steps[0].uses[0].x", "not a known field"),
    "time key": (["steps", 0, "time", "x"], 1, "steps[0].time.x", "not a known field"),
    # References
    "duplicate ingredient id": (
        ["ingredients", 6], {"id": "onion", "name": "red onion", "amount": "1", "unit": None},
        "ingredients[6].id", "already used by ingredients[1]",
    ),
    "duplicate step id": (["steps", 5, "id"], "chop", "steps[5].id", "already used by steps[1]"),
    "unknown step": (["steps", 5, "after", 2], "bake", "steps[5].after[2]", 'no step "bake"'),
    "unknown ingredient shown": (["steps", 5, "do"], "Toss with {basil}", "steps[5].do",
                                 "ingredient that does not exist"),
    "unknown step shown": (["steps", 5, "do"], "Toss {@bake}", "steps[5].do",
                           "step that does not exist"),
    "ingredient shown but not used": (["steps", 5, "do"], "Toss with {onion}", "steps[5].do",
                                      'not in this step\'s "uses"'),
    "ingredient used but not shown": (["steps", 0, "do"], "Boil", "steps[0].uses[0].ingredient",
                                      "does not show it"),
    "step shown but not in after": (["steps", 5, "do"], "Toss with {@brown}", "steps[5].do",
                                    'not in this step\'s "after"'),
    "step waits for itself": (["steps", 5, "after", 2], "toss", "steps[5].after[2]", "itself"),
    "loop": (["steps", 0, "after"], ["toss"], "steps[4].after[0]", "in a loop"),
    "unused ingredient": (
        ["ingredients", 6], {"id": "basil", "name": "basil", "amount": None, "unit": None},
        "ingredients[6]", 'No step uses "basil"',
    ),
    "unknown ingredient used": (["steps", 5, "uses"], [{"ingredient": "basil"}],
                                "steps[5].uses[0].ingredient", 'no ingredient "basil"'),
    "use without an ingredient": (["steps", 5, "uses"], [{"share": "1"}],
                                  "steps[5].uses[0].ingredient", "is missing"),
    "shares": (["steps", 0, "uses", 0, "share"], "1/2", "ingredients[0]", "add up to 1/2"),
}

@pytest.mark.parametrize("case", ONE_ERROR.values(), ids=ONE_ERROR.keys())
def test_each_error(case):
    keys, value, path, message = case
    errors = found(change(fixture("sausage-pasta"), *keys, to=value), "error")
    assert [error[0] for error in errors] == [path], errors
    assert message in errors[0][1]


@pytest.mark.parametrize(
    "bad_id, message",
    [(DELETE, "is missing"), (None, "lowercase"), ("Water", "lowercase"), ("9x", "lowercase"),
     ("water\n", "lowercase"), ("wäter", "lowercase")],
)
def test_ingredient_id(bad_id, message):
    body = change(fixture("sausage-pasta"), "ingredients", 0, "id", to=bad_id)
    assert message in dict(found(body, "error"))["ingredients[0].id"]


@pytest.mark.parametrize(
    "keys, value, path, message",
    [
        (["steps", 0, "time", "source"], "estimated", "steps[0].time.source", "guess"),
        (["servings_source"], "estimated", "servings_source", "guess"),
        (["steps", 5, "time", "minutes"], 31, "steps[5].time.minutes", "over 30 minutes"),
        (["steps", 0, "until"], DELETE, "steps[0].until", "no cue"),
    ],
    ids=["estimated time", "estimated servings", "long hands-on step", "passive step without a cue"],
)
def test_each_warning_from_one_value(keys, value, path, message):
    body = change(fixture("sausage-pasta"), *keys, to=value)
    assert found(body, "error") == []
    [warning] = found(body, "warning")
    assert warning[0] == path
    assert message in warning[1]


def test_two_last_steps_is_a_warning():
    body = change(fixture("shakshuka"), "steps", 4, "after", to=[])
    assert found(body, "error") == []
    [(path, message)] = found(body, "warning")
    assert path == "steps"
    assert '"poach", "serve"' in message


def test_thirty_hands_on_minutes_and_long_passive_steps_are_fine():
    body = change(fixture("sausage-pasta"), "steps", 5, "time", "minutes", to=30)
    change(body, "steps", 3, "time", "minutes", to=240)
    assert validate(body) == []


@pytest.mark.parametrize("servings, minutes", [(1, 1), (1000, 525_600)])
def test_cookbook_21_the_smallest_and_largest_numbers_are_fine(servings, minutes):
    body = change(fixture("sausage-pasta"), "servings", to=servings)
    change(body, "steps", 2, "time", "servings_per_batch", to=servings)
    change(body, "steps", 3, "time", "minutes", to=minutes)
    assert validate(body) == []


def test_all_mistakes_are_returned_at_once():
    body = fixture("buttermilk-pancakes")
    change(body, "servings", to=0)
    change(body, "ingredients", 0, "amount", to=60)
    change(body, "ingredients", 1, "unit", to="handful")
    change(body, "steps", 1, "uses", 0, "share", to="1/3")
    change(body, "steps", 3, "uses", to="eggs")
    change(body, "steps", 4, "after", 0, to="bake")
    change(body, "steps", 7, "time", "servings_per_batch", to=DELETE)
    change(body, "steps", 8, "colour", to="red")
    errors = found(body, "error")
    assert {path for path, _ in errors} >= {
        "servings",
        "ingredients[0].amount",
        "ingredients[1].unit",
        "ingredients[0]",
        "steps[3].uses",
        "steps[4].after[0]",
        "steps[7].time.servings_per_batch",
        "steps[8].colour",
    }
    levels = [problem.level for problem in validate(body)]
    assert "warning" in levels
    assert levels == sorted(levels), "errors come first"


@pytest.mark.parametrize(
    "first, second, total",
    [("1/3", "2/3", None), ("1/3", "1/3", "2/3"), ("2/3", "2/3", "4/3"),
     ("0.1", "0.9", None), ("⅓", "⅔", None), ("0.333333333", "2/3", "less than 1")],
)
def test_shares_add_up_exactly(first, second, total):
    body = fixture("buttermilk-pancakes")
    change(body, "steps", 1, "uses", 0, "share", to=first)
    change(body, "steps", 7, "uses", 0, "share", to=second)
    errors = found(body, "error")
    if total is None:
        assert errors == []
    else:
        [(path, message)] = errors
        assert path == "ingredients[0]"
        assert f"add up to {total}." in message


def test_two_loops_are_both_reported():
    body = fixture("sausage-pasta")
    change(body, "steps", 0, "after", to=["cook_pasta"])
    change(body, "steps", 1, "after", to=["simmer"])
    loops = [message for _, message in found(body, "error") if "loop" in message]
    assert len(loops) == 2


JUNK = [None, True, 0, -1, 1.5, float("nan"), 10**5000, "", "text", "\ud800", "{", "{@}", "9" * 5000,
        "1/" + "9" * 5000, [], [None], [[]], [{}], ["\ud800"], {}, {"id": []}, {"\ud800": 1}, {1: 2}]


def paths_in(value, path=()):
    yield path
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(
        value, list) else ()
    for key, child in items:
        yield from paths_in(child, (*path, key))


@pytest.mark.parametrize("junk", JUNK, ids=range(len(JUNK)))
def test_junk_anywhere_never_raises(junk):
    for path in paths_in(fixture("buttermilk-pancakes")):
        body = fixture("buttermilk-pancakes")
        body = change(body, *path, to=junk) if path else junk
        problems = validate(body)
        json.dumps([vars(p) for p in problems], ensure_ascii=False).encode("utf-8")
        if not path:
            assert problems


def test_very_long_recipes_do_not_overflow():
    body = fixture("sausage-pasta")
    step = body["steps"][5]
    count = 5000
    body["steps"] = [
        {**step, "id": f"s{i}", "do": "Stir", "uses": [{"ingredient": "water", "share": f"1/{i + 7}"}],
         "after": [f"s{(i + 1) % count}"]}
        for i in range(count)
    ]
    messages = " ".join(message for _, message in found(body, "error"))
    assert "in a loop" in messages
    assert "more than 1" in messages


@pytest.mark.parametrize(
    "text, value",
    [("400", 400), ("1.5", Fraction(3, 2)), ("1/2", Fraction(1, 2)), ("1 1/2", Fraction(3, 2)),
     ("½", Fraction(1, 2)), ("1½", Fraction(3, 2)), ("1 ½", Fraction(3, 2)), ("0.1", Fraction(1, 10)),
     ("", None), ("-1", None), ("1/0", None), ("1e3", None), ("1½½", None), ("1/2½", None),
     ("1.5 1/2", None), ("1\n", None), ("٣", None), ("½ cup", None)],
)
def test_parse_amount(text, value):
    assert parse_amount(text) == value


@pytest.mark.parametrize("name", NAMES)
def test_fixtures_load_into_models(name):
    body = fixture(name)
    recipe = load(body)
    assert (recipe.format, recipe.title, recipe.servings) == (1, body["title"], body["servings"])
    assert [i.id for i in recipe.ingredients] == [i["id"] for i in body["ingredients"]]
    assert [s.id for s in recipe.steps] == [s["id"] for s in body["steps"]]


def test_loaded_values_are_exact_and_defaults_are_filled():
    recipe = load(fixture("buttermilk-pancakes"))
    ingredients = {i.id: i for i in recipe.ingredients}
    steps = {s.id: s for s in recipe.steps}
    assert ingredients["flour"].grams_per_ml == Fraction(53, 100)
    assert ingredients["flour"].scale == "linear"
    assert ingredients["eggs"].scale == "whole"
    assert ingredients["syrup"].amount is None
    assert steps["fry"].uses[0].share == Fraction(1, 3)
    assert steps["mix_dry"].uses[0].share == 1
    assert steps["fry"].time.servings_per_batch == 1
    assert steps["fry"].time.source == "recipe"
    assert steps["heat_pan"].holds_min == 2
    assert steps["fry"].holds_min is None


def test_load_refuses_a_recipe_with_errors():
    with pytest.raises(InvalidRecipe) as caught:
        load(change(fixture("shakshuka"), "servings", to=0))
    assert [problem.path for problem in caught.value.problems] == ["servings"]
