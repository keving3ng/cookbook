"""Compares a compiled recipe with the ingredient lines it was made from.

This is a guess from the words, so it only ever gives warnings.
"""
import re
import unicodedata
from typing import Any

from app.compiler.validator import Problem, _quote

_WORD = re.compile(r"[^\W\d_]+")
_ASIDE = re.compile(r"\([^()]*\)")
_AND = re.compile(r"\s(?:and|&)\s", re.IGNORECASE)
_IRREGULAR = {"leaves": "leaf", "loaves": "loaf", "halves": "half"}
# Words that say how much, not what. Singular, because words are compared that way.
_MEASURES = frozenset(
    "g gram kg kilogram ml millilitre milliliter l litre liter tsp teaspoon tbsp tablespoon "
    "cup oz ounce lb pound clove can tin pinch dash handful a an of to taste".split()
)


def _singular(word: str) -> str:
    if word in _IRREGULAR:
        return _IRREGULAR[word]
    if word.endswith("ies") and len(word) > 4:
        return word[:-3] + "y"
    if word.endswith("oes"):
        return word[:-2]
    if word.endswith("s") and not word.endswith("ss") and len(word) > 2:
        return word[:-1]
    return word


def _words(text: str) -> frozenset[str]:
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    plain = "".join(char for char in decomposed if not unicodedata.combining(char))
    words = frozenset(_singular(word) for word in _WORD.findall(plain))
    # "3 cloves" may be the spice, so keep measures when there is nothing else.
    return words - _MEASURES or words


def _core(line: str) -> frozenset[str]:
    """The words that name the ingredient: "1 onion (red), chopped" gives onion"""
    return _words(_ASIDE.sub(" ", line).split(",")[0]) or _words(line)


def _parts(line: str, names: set[frozenset[str]]) -> list[str]:
    """Split "salt and pepper" when the draft has one of the two as its own ingredient.

    "Skinless and boneless chicken" stays whole.
    """
    parts = _AND.split(line)
    return parts if any(_core(part) in names for part in parts) else [line]


def missing_ingredients(body: Any, original: list[str]) -> list[Problem]:
    """Warn about each original ingredient line that no ingredient in the body matches.

    The body is untrusted, as it is for `validate`. Never raises.
    """
    ingredients = body.get("ingredients") if isinstance(body, dict) else None
    names = {
        _words(item["name"])
        for item in (ingredients if isinstance(ingredients, list) else [])
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    } - {frozenset()}

    # A line ending in a colon is a heading, such as "For the sauce:".
    lines = [line for line in original if _words(line) and not line.rstrip().endswith(":")]
    parts = [(i, part) for i, line in enumerate(lines) for part in _parts(line, names)]

    covered = set()
    for name in names:
        # Each name goes to its closest lines only, so that "butter" does not also
        # account for "peanut butter".
        distance = {
            position: len(_core(part) ^ name)
            for position, (_, part) in enumerate(parts)
            if name <= _words(part) or _core(part) <= name
        }
        closest = min(distance.values(), default=None)
        covered |= {position for position, value in distance.items() if value == closest}

    missing = dict.fromkeys(i for position, (i, _) in enumerate(parts) if position not in covered)
    return [
        Problem(
            "warning",
            "ingredients",
            f"The original recipe lists {_quote(lines[i].strip())}, but it seems to be missing here.",
        )
        for i in missing
    ]
