"""Cook logs database model"""
from datetime import datetime
from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, UniqueConstraint
from app.database import Base


class CookLog(Base):
    """How long one step took in one finished cook"""
    __tablename__ = "cook_logs"
    # A cook is known by when it began, so one that is sent again is not saved again.
    __table_args__ = (UniqueConstraint("recipe_id", "started_at", "step_id"),)

    id = Column(Integer, primary_key=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False)
    revision = Column(Integer, nullable=False)  # The compiled revision that was cooked
    step_id = Column(String, nullable=False)
    servings = Column(Integer, nullable=False)
    expected_seconds = Column(Integer, nullable=False)
    actual_seconds = Column(Integer, nullable=False)
    started_at = Column(DateTime, nullable=False)  # When the cook began, in UTC
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
