"""Pydantic schemas for API validation"""
from typing import Annotated, Any, Dict, List, Literal, Optional
from datetime import datetime
from pydantic import BaseModel, BeforeValidator, Field

# The images and tags columns may be null. Clients always get a list.
NullableList = Annotated[List[str], BeforeValidator(lambda value: [] if value is None else value)]


class RecipeCreate(BaseModel):
    """Schema for creating a recipe from URL"""
    url: str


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
