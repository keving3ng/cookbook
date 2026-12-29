"""Recipe API endpoints"""
from typing import Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import fold_text, get_db
from app.models.recipe import Recipe
from app.schemas import (
    ErrorResponse,
    ExistingRecipeResponse,
    RecipeCreate,
    RecipeList,
    RecipeResponse,
    RecipeTextCreate,
)
from app.services.page_fetcher import clean_link
from app.services.scraper import RecipeScraperService

router = APIRouter(prefix="/api/recipes", tags=["recipes"])


def _contains(column, text: str):
    """Match rows whose text column contains the text, ignoring case and accents"""
    return func.instr(func.fold_text(column), fold_text(text)) > 0


def _any_item_contains(column, text: str):
    """Match rows where any string in a JSON list column contains the text"""
    # Read the items through json_each: the stored JSON escapes accented letters.
    item = func.json_each(column).table_valued("value")
    return select(item.c.value).where(_contains(item.c.value, text)).exists()


def _saved_link(db: Session, *urls: str) -> Optional[JSONResponse]:
    """The answer for a link that is already saved, or None"""
    recipe_id = db.query(Recipe.id).filter(Recipe.url.in_(urls)).limit(1).scalar()
    if recipe_id is None:
        return None
    existing = ExistingRecipeResponse(detail="This link is already saved.", recipe_id=recipe_id)
    return JSONResponse(existing.model_dump(), status_code=409)


# A plain function, not async, so a slow site does not hold up other requests.
@router.post(
    "",
    response_model=RecipeResponse,
    status_code=201,
    responses={400: {"model": ErrorResponse}, 409: {"model": ExistingRecipeResponse}},
)
def create_recipe(
    recipe_data: RecipeCreate,
    db: Session = Depends(get_db)
):
    """
    Create a new recipe by scraping from URL

    - Answers 409 with the id of the recipe when the link is already saved
    - Answers 400 with the reason when the page cannot be read
    - Links to private or local networks are refused
    """
    try:
        # Links saved by older versions were stored as they were typed.
        saved = _saved_link(db, recipe_data.url.strip(), clean_link(recipe_data.url))
        if saved:
            return saved
        # Give the connection back while the site answers.
        db.close()
        scraped_data = RecipeScraperService.scrape_recipe(recipe_data.url)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # The link may have led to a page that was saved before.
    saved = _saved_link(db, scraped_data["url"])
    if saved:
        return saved
    recipe = Recipe(**scraped_data)
    db.add(recipe)
    try:
        db.commit()
    except IntegrityError:
        # Another request saved the same link since the check above.
        db.rollback()
        saved = _saved_link(db, scraped_data["url"])
        if saved:
            return saved
        raise
    db.refresh(recipe)
    return recipe


@router.post(
    "/text",
    response_model=RecipeResponse,
    status_code=201,
    responses={422: {"model": ErrorResponse}},
)
def create_recipe_from_text(
    recipe_data: RecipeTextCreate,
    db: Session = Depends(get_db)
):
    """
    Save a pasted recipe, already split into its parts

    - Needs a title, at least one ingredient and at least one instruction
    - Blank lines are left out
    """
    title = recipe_data.title.strip()
    ingredients = [line.strip() for line in recipe_data.ingredients if line.strip()]
    instructions = [line.strip() for line in recipe_data.instructions if line.strip()]
    missing = [
        name
        for name, value in (
            ("a title", title),
            ("at least one ingredient", ingredients),
            ("at least one instruction", instructions),
        )
        if not value
    ]
    if missing:
        raise HTTPException(status_code=422, detail=f"Please add {' and '.join(missing)}.")

    recipe = Recipe(
        url=f"manual:{uuid4()}",
        title=title,
        description=(recipe_data.description or "").strip() or None,
        ingredients=ingredients,
        instructions=instructions,
        servings=recipe_data.servings,
    )
    db.add(recipe)
    db.commit()
    db.refresh(recipe)
    return recipe


@router.get("", response_model=RecipeList)
async def list_recipes(
    search: Optional[str] = Query(None, description="Search in title and ingredients"),
    tag: Optional[str] = Query(None, description="Filter by tag"),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db)
):
    """
    List all recipes with optional search and filtering

    - Search by title or ingredients
    - Filter by tags
    - Pagination support
    """
    query = db.query(Recipe)

    # Apply search filter
    if search:
        search_filter = or_(
            _contains(Recipe.title, search),
            _any_item_contains(Recipe.ingredients, search)
        )
        query = query.filter(search_filter)

    # Apply tag filter
    if tag:
        query = query.filter(_any_item_contains(Recipe.tags, tag))

    # Get total count
    total = query.count()

    # Apply pagination
    # The id keeps the order fixed when dates are equal, so no recipe falls between two pages.
    recipes = query.order_by(Recipe.created_at.desc(), Recipe.id.desc()).offset(skip).limit(limit).all()

    return RecipeList(recipes=recipes, total=total)


@router.get("/{recipe_id}", response_model=RecipeResponse)
async def get_recipe(recipe_id: int, db: Session = Depends(get_db)):
    """
    Get a single recipe by ID
    """
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    return recipe


@router.delete("/{recipe_id}", status_code=204)
async def delete_recipe(recipe_id: int, db: Session = Depends(get_db)):
    """
    Delete a recipe by ID
    """
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    db.delete(recipe)
    db.commit()
    return None
