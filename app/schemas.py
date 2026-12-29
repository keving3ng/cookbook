"""Pydantic schemas for API validation"""
from typing import Annotated, Optional, List
from datetime import datetime
from pydantic import BaseModel, BeforeValidator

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
