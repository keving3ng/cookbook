"""Compiled recipe API endpoints"""
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app import config
from app.compiler import InvalidRecipe, Problem, missing_ingredients, validate
from app.database import get_db
from app.models import CompiledRecipe, Recipe
from app.schemas import (
    CompiledRecipeCheck,
    CompiledRecipeResponse,
    CompiledRecipeSave,
    DraftRequest,
    ErrorResponse,
    InvalidRecipeResponse,
    ProblemResponse,
    ProblemsResponse,
)
from app.services.anthropic_model import AnthropicDraftModel
from app.services.compiled_recipes import (
    RecipeNotFound,
    StaleRevision,
    add_revision,
    newest_revision,
)
from app.services.drafting import (
    DraftFailed,
    DraftModel,
    DraftTimedOut,
    Original,
    draft_recipe,
)

router = APIRouter(prefix="/api/recipes", tags=["compiled recipes"])


def get_draft_model() -> DraftModel:
    """Dependency to get the AI model. Tests replace it with a fake"""
    if not config.ANTHROPIC_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Drafting is off because no API key is set. Everything else still works.",
        )
    return AnthropicDraftModel(config.ANTHROPIC_API_KEY, config.COOKBOOK_MODEL)


def _draft_problems(db: Session, recipe_id: int, body: Any) -> list[Problem]:
    """The problems of a draft, which is also compared with the original ingredients"""
    original = db.query(Recipe.ingredients).filter(Recipe.id == recipe_id).scalar()
    return validate(body) + missing_ingredients(body, original or [])


def _respond(db: Session, saved: CompiledRecipe, status_code: int = 200) -> JSONResponse:
    """
    Build the response for a revision, with its current problems

    A draft is also compared with the original ingredients. Marking it ready accepts
    what the cook left out.

    Raises ValueError for a body that cannot be sent as JSON, such as one holding NaN.
    """
    if saved.status == "draft":
        problems = _draft_problems(db, saved.recipe_id, saved.body)
    else:
        problems = validate(saved.body)
    response = CompiledRecipeResponse(
        recipe_id=saved.recipe_id,
        revision=saved.revision,
        status=saved.status,
        body=saved.body,
        created_at=saved.created_at,
        problems=[ProblemResponse(**vars(problem)) for problem in problems],
    )
    return JSONResponse(response.model_dump(mode="json"), status_code=status_code)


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
    return _respond(db, saved)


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
        response = _respond(db, saved)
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


@router.post(
    "/{recipe_id}/compiled/check",
    response_model=ProblemsResponse,
    responses={404: {"model": ErrorResponse}},
)
def check_compiled_recipe(
    recipe_id: int,
    check: CompiledRecipeCheck,
    db: Session = Depends(get_db)
):
    """
    List the problems a draft would have, without saving anything
    """
    if db.query(Recipe.id).filter(Recipe.id == recipe_id).first() is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    problems = _draft_problems(db, recipe_id, check.body)
    return ProblemsResponse(problems=[ProblemResponse(**vars(problem)) for problem in problems])


@router.post(
    "/{recipe_id}/draft",
    response_model=CompiledRecipeResponse,
    status_code=201,
    responses={
        200: {"model": CompiledRecipeResponse},
        **{status: {"model": ErrorResponse} for status in (404, 409, 502, 503, 504)},
    },
)
def draft_compiled_recipe(
    recipe_id: int,
    asked: Optional[DraftRequest] = None,
    db: Session = Depends(get_db),
    model: DraftModel = Depends(get_draft_model)
):
    """
    Draft a compiled recipe with an AI model and save it as a new revision

    - When the newest revision is already a draft, that draft is returned with 200
      and the model is not called, unless the body has new_draft true
    - Always saved as a draft, with any problems for the cook to fix
    - Sends only the title, servings, times, ingredients and instructions
    - Can take a few minutes
    """
    recipe = db.get(Recipe, recipe_id)
    if recipe is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    original = Original(
        title=recipe.title,
        servings=recipe.servings,
        prep_minutes=recipe.prep_time,
        cook_minutes=recipe.cook_time,
        ingredients=recipe.ingredients or [],
        instructions=recipe.instructions or [],
    )
    newest = newest_revision(db, recipe_id)
    base_revision = newest.revision if newest else 0
    if newest is not None and newest.status == "draft" and not (asked and asked.new_draft):
        return _respond(db, newest)
    # Give the connection back: the model can take minutes.
    db.close()

    try:
        body = draft_recipe(model, original)
        saved = add_revision(db, recipe_id, base_revision, "draft", body)
    except DraftTimedOut as error:
        raise HTTPException(status_code=504, detail=str(error))
    except DraftFailed as error:
        raise HTTPException(status_code=502, detail=str(error))
    except RecipeNotFound:
        raise HTTPException(status_code=404, detail="Recipe not found")
    except StaleRevision:
        raise HTTPException(
            status_code=409,
            detail="This recipe was changed while the draft was being made, "
            "so the draft was not saved. Reload it and try again.",
        )
    response = _respond(db, saved, status_code=201)
    db.commit()
    return response
