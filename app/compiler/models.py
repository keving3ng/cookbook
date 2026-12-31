"""Typed models for a compiled recipe. Build them with `app.compiler.load`."""
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal, Optional

Unit = Literal["g", "kg", "ml", "l", "tsp", "tbsp", "cup", "oz", "lb", "clove", "can"]
IngredientScale = Literal["linear", "whole", "fixed"]
Attention = Literal["hands_on", "passive"]
TimeScale = Literal["fixed", "linear", "batches"]
Source = Literal["recipe", "estimated"]


@dataclass(frozen=True)
class Ingredient:
    id: str
    name: str
    amount: Optional[Fraction]  # None means to taste
    unit: Optional[Unit]  # None means a plain count
    scale: IngredientScale = "linear"
    grams_per_ml: Optional[Fraction] = None


@dataclass(frozen=True)
class Use:
    ingredient: str
    share: Fraction = Fraction(1)


@dataclass(frozen=True)
class Time:
    minutes: int  # for one batch when scale is "batches"
    scale: TimeScale
    servings_per_batch: Optional[int] = None
    source: Source = "recipe"


@dataclass(frozen=True)
class Step:
    id: str
    do: str
    makes: str
    uses: tuple[Use, ...]
    after: tuple[str, ...]
    attention: Attention
    time: Time
    needs: tuple[str, ...]
    until: Optional[str] = None
    holds_min: Optional[int] = None  # None means as long as needed, 0 means use at once


@dataclass(frozen=True)
class Recipe:
    title: str
    servings: int
    ingredients: tuple[Ingredient, ...]
    steps: tuple[Step, ...]
    servings_source: Source = "recipe"
    format: Literal[1] = 1
