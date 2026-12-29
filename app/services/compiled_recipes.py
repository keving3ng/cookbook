"""Stores compiled recipes as revisions"""
from typing import Any, Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.compiler import InvalidRecipe, validate
from app.models import CompiledRecipe, Recipe


class RecipeNotFound(LookupError):
    """There is no recipe to add a revision to"""


class StaleRevision(Exception):
    """The save was not based on the newest revision"""


def newest_revision(
    db: Session, recipe_id: int, status: Optional[str] = None
) -> Optional[CompiledRecipe]:
    """Return the newest revision, or the newest with this status"""
    query = db.query(CompiledRecipe).filter(CompiledRecipe.recipe_id == recipe_id)
    if status:
        query = query.filter(CompiledRecipe.status == status)
    return query.order_by(CompiledRecipe.revision.desc()).first()


def _check_base(db: Session, recipe_id: int, base_revision: int) -> None:
    if db.query(Recipe.id).filter(Recipe.id == recipe_id).first() is None:
        raise RecipeNotFound(recipe_id)
    newest = newest_revision(db, recipe_id)
    if base_revision != (newest.revision if newest else 0):
        raise StaleRevision(base_revision)


def add_revision(
    db: Session, recipe_id: int, base_revision: int, status: str, body: Any
) -> CompiledRecipe:
    """
    Add a revision after base_revision. The caller commits.

    Raises RecipeNotFound, StaleRevision, or InvalidRecipe when a body with errors
    is saved as ready. InvalidRecipe then holds the warnings too.
    """
    _check_base(db, recipe_id, base_revision)
    problems = validate(body)
    if status == "ready" and any(problem.level == "error" for problem in problems):
        raise InvalidRecipe(problems)

    saved = CompiledRecipe(
        recipe_id=recipe_id, revision=base_revision + 1, status=status, body=body
    )
    db.add(saved)
    try:
        db.flush()
    except IntegrityError:
        # Another request saved a revision, or deleted the recipe, since the check above.
        db.rollback()
        _check_base(db, recipe_id, base_revision)
        raise
    return saved
