"""Pydantic schemas for API validation"""
from typing import Annotated, Any, Dict, List, Literal, Optional
from datetime import datetime
from pydantic import AwareDatetime, BaseModel, BeforeValidator, Field

from app.limits import MAX_SERVINGS

# The images and tags columns may be null. Clients always get a list.
NullableList = Annotated[List[str], BeforeValidator(lambda value: [] if value is None else value)]


class RecipeCreate(BaseModel):
    """Schema for creating a recipe from URL"""
    url: str


Line = Annotated[str, Field(max_length=10_000)]


class RecipeTextCreate(BaseModel):
    """Schema for saving a pasted recipe. The route says in plain words which part is missing"""
    title: Line = ""
    description: Optional[Line] = None
    ingredients: List[Line] = Field([], max_length=500)
    instructions: List[Line] = Field([], max_length=500)
    servings: Optional[int] = Field(None, ge=1, le=MAX_SERVINGS)


class RecipeResponse(BaseModel):
    """Schema for recipe response"""
    id: int
    url: str
    title: str
    description: Optional[str] = None
    ingredients: List[str] = []
    instructions: List[str] = []
    prep_time: Optional[int] = None
    cook_time: Optional[int] = None
    servings: Optional[int] = None
    images: NullableList = []
    tags: NullableList = []
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class RecipeList(BaseModel):
    """Schema for list of recipes"""
    recipes: List[RecipeResponse]
    total: int


class ErrorResponse(BaseModel):
    """Schema for error responses"""
    detail: str


class ExistingRecipeResponse(ErrorResponse):
    """Schema for refusing a link that is already saved"""
    recipe_id: int


class DraftRequest(BaseModel):
    new_draft: bool = False


class CompiledRecipeSave(BaseModel):
    """Schema for saving a revision of a compiled recipe"""
    base_revision: int = Field(ge=0, strict=True)
    status: Literal["draft", "ready"]
    body: Dict[str, Any]


class ProblemResponse(BaseModel):
    """Schema for one problem the validator found"""
    level: Literal["error", "warning"]
    path: str
    message: str


class CompiledRecipeCheck(BaseModel):
    """Schema for checking a compiled recipe without saving it"""
    body: Dict[str, Any]


class ProblemsResponse(BaseModel):
    """Schema for what the validator found, errors first"""
    problems: List[ProblemResponse]


class CompiledRecipeResponse(BaseModel):
    """Schema for a revision of a compiled recipe"""
    recipe_id: int
    revision: int
    status: Literal["draft", "ready"]
    body: Dict[str, Any]
    created_at: datetime
    problems: List[ProblemResponse]


class InvalidRecipeResponse(ErrorResponse):
    """Schema for refusing to mark a recipe with errors as ready"""
    problems: List[ProblemResponse]


# Far more than any cook needs, and still a number that SQLite can store.
Seconds = Annotated[int, Field(ge=0, le=10**12)]


class StepTiming(BaseModel):
    """Schema for how long one step took"""
    step_id: str
    expected_seconds: Seconds
    actual_seconds: Seconds


class CookLogSave(BaseModel):
    """Schema for the timings of one finished cook. Steps with nothing to learn are left out"""
    revision: int = Field(ge=1, le=10**12)
    servings: int = Field(ge=1, le=10**12)
    started_at: AwareDatetime
    steps: List[StepTiming] = Field(max_length=1000)


class SavedStepTiming(StepTiming):
    """Schema for a saved step timing, with the servings that were cooked"""
    servings: int

    class Config:
        from_attributes = True


class CookTimings(BaseModel):
    """Schema for the timings of every cook of a recipe, the latest cook first"""
    timings: List[SavedStepTiming]
