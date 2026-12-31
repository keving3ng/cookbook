"""Checks a compiled recipe and reports every problem at once.

The body is untrusted JSON from a model or a browser. `validate` must return
problems for any of it and never raise.
"""
import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from fractions import Fraction
from typing import Any, Literal, Optional, get_args

from app.compiler.amounts import parse_amount
from app.compiler.models import (
    Attention,
    Ingredient,
    IngredientScale,
    Recipe,
    Source,
    Step,
    Time,
    TimeScale,
    Unit,
    Use,
)
from app.limits import MAX_MINUTES, MAX_SERVINGS

LONG_HANDS_ON_MINUTES = 30

_ID = re.compile(r"[a-z][a-z0-9_]*")
_PLACEHOLDER = re.compile(r"\{([^{}]*)\}")


@dataclass(frozen=True)
class Problem:
    level: Literal["error", "warning"]
    path: str  # such as "steps[3].uses[0].share"; "" is the whole recipe
    message: str


class InvalidRecipe(ValueError):
    def __init__(self, problems: list[Problem]):
        super().__init__("; ".join(f"{p.path}: {p.message}" for p in problems))
        self.problems = problems


# --- Single values. Each check returns what the value must be, or None if it is fine.

Check = Callable[[Any], Optional[str]]


def _text(value: Any) -> Optional[str]:
    return None if isinstance(value, str) and value.strip() else "must be text and not empty"


def _id(value: Any) -> Optional[str]:
    if isinstance(value, str) and _ID.fullmatch(value):
        return None
    return "must be lowercase letters, digits and underscores, starting with a letter"


def _list(value: Any) -> Optional[str]:
    return None if isinstance(value, list) else "must be a list"


def _filled_list(value: Any) -> Optional[str]:
    return None if isinstance(value, list) and value else "must be a list with at least one item"


def _object(value: Any) -> Optional[str]:
    return None if isinstance(value, dict) else "must be an object with named fields"


def _amount(value: Any) -> Optional[str]:
    if isinstance(value, str) and parse_amount(value):
        return None
    return 'must be text holding a number above zero, such as "400", "1.5" or "1 1/2"'


def _whole(minimum: int, maximum: Optional[int] = None) -> Check:
    limits = f"{minimum} or more" + (f" and at most {maximum}" if maximum is not None else "")

    def check(value: Any) -> Optional[str]:
        # bool is an int in Python, but true is not a number in JSON.
        if type(value) is int and value >= minimum and (maximum is None or value <= maximum):
            return None
        return f"must be a whole number, {limits}"

    return check


def _one_of(choices: Any) -> Check:
    allowed = get_args(choices)

    def check(value: Any) -> Optional[str]:
        if isinstance(value, str) and value in allowed:
            return None
        return f"must be one of: {', '.join(allowed)}"

    return check


def _or_null(check: Check) -> Check:
    def check_or_null(value: Any) -> Optional[str]:
        expected = None if value is None else check(value)
        return expected and f"{expected}, or null"

    return check_or_null


def _format(value: Any) -> Optional[str]:
    return None if type(value) is int and value == 1 else "must be 1"


@dataclass(frozen=True)
class _Field:
    check: Check
    required: bool = True


_RECIPE = {
    "format": _Field(_format),
    "title": _Field(_text),
    "servings": _Field(_whole(1, MAX_SERVINGS)),
    "servings_source": _Field(_one_of(Source), required=False),
    "ingredients": _Field(_list),
    "steps": _Field(_filled_list),
}
_INGREDIENT = {
    "id": _Field(_id),
    "name": _Field(_text),
    "amount": _Field(_or_null(_amount)),
    "unit": _Field(_or_null(_one_of(Unit))),
    "scale": _Field(_one_of(IngredientScale), required=False),
    "grams_per_ml": _Field(_amount, required=False),
}
_STEP = {
    "id": _Field(_id),
    "do": _Field(_text),
    "makes": _Field(_text),
    "uses": _Field(_list),
    "after": _Field(_list),
    "attention": _Field(_one_of(Attention)),
    "time": _Field(_object),
    "needs": _Field(_list),
    "until": _Field(_text, required=False),
    "holds_min": _Field(_whole(0), required=False),
}
_USE = {
    "ingredient": _Field(_text),
    "share": _Field(_amount, required=False),
}
_TIME = {
    "minutes": _Field(_whole(1, MAX_MINUTES)),
    "scale": _Field(_one_of(TimeScale)),
    "servings_per_batch": _Field(_whole(1, MAX_SERVINGS), required=False),
    "source": _Field(_one_of(Source), required=False),
}


def _quote(value: Any) -> str:
    """Untrusted text for a message: short, and always possible to encode."""
    text = value if isinstance(value, str) else type(value).__name__
    text = text if len(text) <= 40 else text[:39] + "…"
    return '"' + text.encode("utf-8", "replace").decode("utf-8") + '"'


def _find_loops(after: list[list[tuple[int, int]]]) -> Iterator[tuple[int, int, list[int]]]:
    """Yield (step, position in its `after`, steps in the loop) for each reference
    that closes a loop. `after[i]` holds (position, step) pairs.

    Not recursive, so a very long chain of steps cannot overflow the stack.
    """
    finished: set[int] = set()
    for start in range(len(after)):
        if start in finished:
            continue
        trail, pending = [start], [iter(after[start])]
        on_trail = {start}
        while trail:
            position, target = next(pending[-1], (None, None))
            if position is None:
                pending.pop()
                on_trail.discard(trail[-1])
                finished.add(trail.pop())
            elif target in on_trail:
                yield trail[-1], position, trail[trail.index(target):]
            elif target not in finished:
                trail.append(target)
                on_trail.add(target)
                pending.append(iter(after[target]))


class _Validator:
    def __init__(self) -> None:
        self.problems: list[Problem] = []

    def error(self, path: str, message: str) -> None:
        self.problems.append(Problem("error", path, message))

    def warn(self, path: str, message: str) -> None:
        self.problems.append(Problem("warning", path, message))

    def read(self, value: Any, fields: dict[str, _Field], path: str) -> dict[str, Any]:
        """Check an object's fields and return only the ones that are well formed."""
        expected = _object(value)
        if expected:
            self.error(path, f"This {expected}.")
            return {}
        prefix = f"{path}." if path else ""
        good = {}
        for name, field in fields.items():
            if name not in value:
                if field.required:
                    self.error(prefix + name, f"{_quote(name)} is missing.")
                continue
            expected = field.check(value[name])
            if expected:
                self.error(prefix + name, f"{_quote(name)} {expected}.")
            else:
                good[name] = value[name]
        for name in value:
            if name not in fields:
                self.error(prefix + _quote(name)[1:-1], f"{_quote(name)} is not a known field.")
        return good

    def index_ids(self, items: list[Any], path: str) -> dict[str, int]:
        """Map each id to the first item that has it.

        A badly formed id still counts, so that one mistake is not reported again
        at every reference to it.
        """
        first: dict[str, int] = {}
        for i, item in enumerate(items):
            item_id = item.get("id") if isinstance(item, dict) else None
            if not isinstance(item_id, str):
                continue
            if item_id in first:
                self.error(
                    f"{path}[{i}].id",
                    f"The id {_quote(item_id)} is already used by {path}[{first[item_id]}].",
                )
            else:
                first[item_id] = i
        return first

    def recipe(self, body: Any) -> None:
        recipe = self.read(body, _RECIPE, "")
        if recipe.get("servings_source") == "estimated":
            self.warn(
                "servings_source",
                "This number of servings is a guess. Scaled amounts and times depend on it. Check it.",
            )
        # None when the list itself is unreadable: then nothing can be said about
        # references into it, and saying so for every one would only be noise.
        ingredient_ids = None
        if "ingredients" in recipe:
            for i, ingredient in enumerate(recipe["ingredients"]):
                self.read(ingredient, _INGREDIENT, f"ingredients[{i}]")
            ingredient_ids = self.index_ids(recipe["ingredients"], "ingredients")
        if "steps" not in recipe:
            return
        step_ids = self.index_ids(recipe["steps"], "steps")
        steps = [
            self.step(step, f"steps[{i}]", ingredient_ids, step_ids)
            for i, step in enumerate(recipe["steps"])
        ]
        self.shares(steps, ingredient_ids or {})
        self.order(steps, step_ids)

    def step(
        self,
        value: Any,
        path: str,
        ingredient_ids: Optional[dict[str, int]],
        step_ids: dict[str, int],
    ) -> dict[str, Any]:
        step = self.read(value, _STEP, path)

        if "uses" in step:
            step["uses"] = [
                self.read(use, _USE, f"{path}.uses[{i}]") | {"has_share": _has(use, "share")}
                for i, use in enumerate(step["uses"])
            ]
            for i, use in enumerate(step["uses"]):
                name = use.get("ingredient")
                if name and ingredient_ids is not None and name not in ingredient_ids:
                    self.error(
                        f"{path}.uses[{i}].ingredient", f"There is no ingredient {_quote(name)}."
                    )
        for i, name in enumerate(step.get("after", [])):
            if _text(name):
                self.error(f"{path}.after[{i}]", "This must be the id of a step.")
            elif name not in step_ids:
                self.error(f"{path}.after[{i}]", f"There is no step {_quote(name)}.")
        for i, name in enumerate(step.get("needs", [])):
            if _text(name):
                self.error(f"{path}.needs[{i}]", "This must be the name of some equipment.")

        self.placeholders(step, path, ingredient_ids, step_ids)
        self.timing(step, path, has_cue=_has(value, "until"))
        return step

    def placeholders(
        self,
        step: dict[str, Any],
        path: str,
        ingredient_ids: Optional[dict[str, int]],
        step_ids: dict[str, int],
    ) -> None:
        if "do" not in step:
            return
        # A dict keeps the order and drops repeats.
        shown = dict.fromkeys(_PLACEHOLDER.findall(step["do"]))
        used = {
            use["ingredient"]: i
            for i, use in reversed(list(enumerate(step.get("uses", []))))
            if "ingredient" in use
        }
        for name in shown:
            placeholder = _quote(f"{{{name}}}")
            if name.startswith("@"):
                if name[1:] not in step_ids:
                    self.error(
                        f"{path}.do", f"{placeholder} points to a step that does not exist."
                    )
                elif "after" in step and name[1:] not in step["after"]:
                    self.error(
                        f"{path}.do",
                        f"{placeholder} is shown, but {_quote(name[1:])} is not in this step's "
                        '"after" list.',
                    )
            elif name in used:
                pass  # If it does not exist, `uses` has already reported it.
            elif ingredient_ids is not None and name not in ingredient_ids:
                self.error(
                    f"{path}.do", f"{placeholder} points to an ingredient that does not exist."
                )
            elif "uses" in step:
                self.error(
                    f"{path}.do", f"{placeholder} is shown, but is not in this step's \"uses\" list."
                )
        for name, i in sorted(used.items(), key=lambda item: item[1]):
            exists = ingredient_ids is None or name in ingredient_ids
            if exists and name not in shown:
                self.error(
                    f"{path}.uses[{i}].ingredient",
                    f"{_quote(name)} is used here, but the instruction does not show it. "
                    f"Add {_quote(f'{{{name}}}')} to \"do\".",
                )

    def timing(self, step: dict[str, Any], path: str, has_cue: bool) -> None:
        time = self.read(step["time"], _TIME, f"{path}.time") if "time" in step else {}
        if time.get("scale") == "batches" and not _has(step["time"], "servings_per_batch"):
            self.error(
                f"{path}.time.servings_per_batch",
                '"servings_per_batch" is missing. A time that scales in batches needs it.',
            )
        if time.get("source") == "estimated":
            self.warn(f"{path}.time.source", "This time is a guess. Check it.")
        attention = step.get("attention")
        if attention == "hands_on" and time.get("minutes", 0) > LONG_HANDS_ON_MINUTES:
            self.warn(
                f"{path}.time.minutes",
                f"This hands-on step takes over {LONG_HANDS_ON_MINUTES} minutes. "
                "Check the time, or split the step.",
            )
        if attention == "passive" and not has_cue:
            self.warn(f"{path}.until", "This passive step has no cue for when it is done.")

    def shares(self, steps: list[dict[str, Any]], ingredient_ids: dict[str, int]) -> None:
        shares: dict[str, list[Optional[Fraction]]] = {name: [] for name in ingredient_ids}
        for step in steps:
            for use in step.get("uses", []):
                if use.get("ingredient") in shares:
                    readable = "share" in use or not use["has_share"]
                    share = parse_amount(use.get("share", "1")) if readable else None
                    shares[use["ingredient"]].append(share)
        for name, parts in shares.items():
            path = f"ingredients[{ingredient_ids[name]}]"
            if not parts:
                self.error(path, f"No step uses {_quote(name)}.")
            elif None not in parts and (total := sum(parts)) != 1:
                # The exact total of many odd fractions is too long to be any help.
                exact = total.denominator <= 1000 and total < 1000
                size = str(total) if exact else "less than 1" if total < 1 else "more than 1"
                self.error(
                    path, f"The shares of {_quote(name)} add up to {size}. They must add up to 1."
                )

    def order(self, steps: list[dict[str, Any]], step_ids: dict[str, int]) -> None:
        after = [
            [
                (position, step_ids[name])
                for position, name in enumerate(step.get("after", []))
                if isinstance(name, str) and name in step_ids
            ]
            for step in steps
        ]
        names = {i: name for name, i in step_ids.items()}
        for i, position, loop in _find_loops(after):
            path = f"steps[{i}].after[{position}]"
            if len(loop) == 1:
                self.error(path, "This step waits for itself.")
            else:
                listed = _name_some([names.get(step, "") for step in loop])
                self.error(path, f"These steps wait for each other in a loop: {listed}.")

        if any("after" not in step for step in steps):
            return  # The order is not fully known, so a guess at the last step may be wrong.
        followed = {target for targets in after for _, target in targets}
        last = [name for name, i in step_ids.items() if i not in followed]
        if len(last) > 1:
            self.warn(
                "steps",
                f"Nothing follows these steps: {_name_some(last)}. "
                "Usually only the last step has nothing after it.",
            )


def _has(value: Any, name: str) -> bool:
    return isinstance(value, dict) and name in value


def _name_some(names: list[str], limit: int = 6) -> str:
    listed = ", ".join(_quote(name) for name in names[:limit])
    return listed + (f" and {len(names) - limit} more" if len(names) > limit else "")


def validate(body: Any) -> list[Problem]:
    """Return every problem in a compiled recipe, errors first. Never raises."""
    validator = _Validator()
    validator.recipe(body)
    return sorted(validator.problems, key=lambda problem: problem.level != "error")


def load(body: Any) -> Recipe:
    """Turn a body into typed models. Raises InvalidRecipe if it has errors."""
    errors = [problem for problem in validate(body) if problem.level == "error"]
    if errors:
        raise InvalidRecipe(errors)

    def ingredient(value: dict[str, Any]) -> Ingredient:
        parsed = {
            name: parse_amount(value[name])
            for name in ("amount", "grams_per_ml")
            if value.get(name) is not None
        }
        return Ingredient(**(value | parsed))

    def step(value: dict[str, Any]) -> Step:
        uses = tuple(
            Use(use["ingredient"], parse_amount(use.get("share", "1"))) for use in value["uses"]
        )
        lists = {"uses": uses, "after": tuple(value["after"]), "needs": tuple(value["needs"])}
        return Step(**(value | lists | {"time": Time(**value["time"])}))

    return Recipe(
        title=body["title"],
        servings=body["servings"],
        servings_source=body.get("servings_source", "recipe"),
        ingredients=tuple(ingredient(value) for value in body["ingredients"]),
        steps=tuple(step(value) for value in body["steps"]),
    )
