"""Cook log API endpoints. Working out suggestions is left to the browser"""
from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import CompiledRecipe, CookLog, Recipe
from app.schemas import CookLogSave, CookTimings, ErrorResponse

router = APIRouter(prefix="/api/recipes", tags=["cook logs"])


@router.post(
    "/{recipe_id}/cook-logs",
    response_model=CookTimings,
    responses={404: {"model": ErrorResponse}},
)
def save_cook_log(recipe_id: int, log: CookLogSave, db: Session = Depends(get_db)):
    """
    Save the timings of one finished cook

    - `started_at` identifies the cook. Sending a cook again replaces what was saved for it
    - Answers with the timings of every cook of this recipe, the latest cook first
    """
    if db.query(Recipe.id).filter(Recipe.id == recipe_id).first() is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    cooked = db.query(CompiledRecipe).filter_by(
        recipe_id=recipe_id, revision=log.revision, status="ready"
    ).first()
    if cooked is None:
        raise HTTPException(status_code=422, detail="This recipe has no such ready version.")
    step_ids = [step.step_id for step in log.steps]
    if len(set(step_ids)) < len(step_ids):
        raise HTTPException(status_code=422, detail="A step can only be logged once.")
    if not set(step_ids) <= {step["id"] for step in cooked.body["steps"]}:
        raise HTTPException(status_code=422, detail="The recipe has no such step.")

    started_at = log.started_at.astimezone(timezone.utc).replace(tzinfo=None)
    try:
        db.query(CookLog).filter_by(recipe_id=recipe_id, started_at=started_at).delete()
        db.add_all(
            CookLog(
                recipe_id=recipe_id,
                revision=log.revision,
                servings=log.servings,
                started_at=started_at,
                **step.model_dump(),
            )
            for step in log.steps
        )
        db.commit()
    except IntegrityError:
        # The delete above makes other savers wait, so only a deleted recipe is left.
        db.rollback()
        raise HTTPException(status_code=404, detail="Recipe not found")

    timings = db.query(CookLog).filter_by(recipe_id=recipe_id)
    return {"timings": timings.order_by(CookLog.started_at.desc(), CookLog.id).all()}
