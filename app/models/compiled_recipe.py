"""Compiled recipe revisions database model"""
from datetime import datetime
from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, JSON, UniqueConstraint
from app.database import Base


class CompiledRecipe(Base):
    """One saved revision of a compiled recipe. Rows are added, never changed"""
    __tablename__ = "compiled_recipes"
    # Two saves based on the same revision both try to add the next one. This lets only one win.
    __table_args__ = (UniqueConstraint("recipe_id", "revision"),)

    id = Column(Integer, primary_key=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False)
    revision = Column(Integer, nullable=False)  # 1 for the first
    status = Column(String, nullable=False)  # "draft" or "ready"
    body = Column(JSON, nullable=False)  # Format 1, see section 3 of docs/design.md
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
