"""Compiled recipe API endpoints"""
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.compiler import InvalidRecipe, validate
from app.database import get_db
from app.models import CompiledRecipe
from app.schemas import (
    CompiledRecipeResponse,
    CompiledRecipeSave,
    ErrorResponse,
    InvalidRecipeResponse,
    ProblemResponse,
)
from app.services.compiled_recipes import (
    RecipeNotFound,
    StaleRevision,
    add_revision,
    newest_revision,
)

router = APIRouter(prefix="/api/recipes", tags=["compiled recipes"])


def _respond(saved: CompiledRecipe) -> JSONResponse:
    """
    Build the response for a revision, with its current problems

    Raises ValueError for a body that cannot be sent as JSON, such as one holding NaN.
    """
    response = CompiledRecipeResponse(
        recipe_id=saved.recipe_id,
        revision=saved.revision,
        status=saved.status,
        body=saved.body,
        created_at=saved.created_at,
        problems=[ProblemResponse(**vars(problem)) for problem in validate(saved.body)],
    )
    return JSONResponse(response.model_dump(mode="json"))


# These are plain functions, not async, so a large recipe does not hold up other requests.
@router.get(
    "/{recipe_id}/compiled",
    response_model=CompiledRecipeResponse,
    responses={404: {"model": ErrorResponse}},
)
def get_compiled_recipe(
    recipe_id: int,
    status: Optional[Literal["ready"]] = Query(None, description="Only the newest ready revision"),
    db: Session = Depends(get_db)
):
    """
    Get the newest revision of a compiled recipe with its problems
    """
    saved = newest_revision(db, recipe_id, status)
    if saved is None:
        raise HTTPException(status_code=404, detail="Compiled recipe not found")
    return _respond(saved)


@router.put(
    "/{recipe_id}/compiled",
    response_model=CompiledRecipeResponse,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse},
        422: {"model": InvalidRecipeResponse},
    },
)
def save_compiled_recipe(
    recipe_id: int,
    save: CompiledRecipeSave,
    db: Session = Depends(get_db)
):
    """
    Save a new revision of a compiled recipe

    - `base_revision` is the revision the changes were made to, or 0 for the first
    - A draft may have errors, a ready recipe may not
    """
    try:
        saved = add_revision(db, recipe_id, save.base_revision, save.status, save.body)
        # Built before the commit, so nothing is stored that could not be read back.
        response = _respond(saved)
    except RecipeNotFound:
        raise HTTPException(status_code=404, detail="Recipe not found")
    except StaleRevision:
        raise HTTPException(
            status_code=409, detail="This recipe was changed somewhere else. Reload it and try again."
        )
    except InvalidRecipe as error:
        invalid = InvalidRecipeResponse(
            detail="This recipe has errors, so it cannot be marked ready.",
            problems=[ProblemResponse(**vars(problem)) for problem in error.problems],
        )
        return JSONResponse(invalid.model_dump(), status_code=422)
    except ValueError:
        raise HTTPException(
            status_code=422, detail="This recipe holds text or numbers that cannot be stored."
        )
    db.commit()
    return response
