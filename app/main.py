"""Main FastAPI application"""
from datetime import timezone
from typing import Optional, get_args

from fastapi import Depends, FastAPI, Request
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy.orm import Session

from app import config
from app.api.compiled_recipes import router as compiled_recipes_router
from app.api.cook_logs import router as cook_logs_router
from app.api.recipes import router as recipes_router
from app.compiler.models import Unit
from app.database import get_db, init_db
from app.config import PORT, HOST
from app.models import Recipe
from app.origin_guard import request_refusal

# Initialize FastAPI app
app = FastAPI(
    title="Recipe Manager",
    description="Self-hosted recipe manager for ingesting and displaying recipes",
    version="1.0.0",
    # The built-in documentation pages load scripts from a CDN. /docs is served below.
    docs_url=None,
    redoc_url=None
)

# Mount static files
app.mount("/static", StaticFiles(directory="static"), name="static")

# Setup templates
templates = Jinja2Templates(directory="templates")

# Include API routers
app.include_router(recipes_router)
app.include_router(compiled_recipes_router)
app.include_router(cook_logs_router)


@app.middleware("http")
async def refuse_foreign_writes(request: Request, call_next):
    refusal = request_refusal(request)
    if refusal is not None:
        return JSONResponse(status_code=403, content={"detail": refusal})
    return await call_next(request)


@app.on_event("startup")
async def startup_event():
    """Initialize database on startup"""
    init_db()
    print(f"🍳 Recipe Manager started on http://{HOST}:{PORT}")


@app.get("/", response_class=HTMLResponse)
async def home(request: Request):
    """Serve the main web UI"""
    return templates.TemplateResponse("index.html", {"request": request})


@app.get("/import", response_class=HTMLResponse)
async def import_recipe(request: Request, recipe: Optional[int] = None):
    """Serve the import page. `recipe` is a saved recipe that may still need a draft"""
    return templates.TemplateResponse(
        "import.html",
        {"request": request, "recipe_id": recipe, "drafting": bool(config.ANTHROPIC_API_KEY)},
    )


@app.get("/recipes/{recipe_id}", response_class=HTMLResponse)
async def recipe_detail(request: Request, recipe_id: int):
    """Serve the recipe detail page"""
    return templates.TemplateResponse("recipe.html", {"request": request, "recipe_id": recipe_id})


@app.get("/recipes/{recipe_id}/edit", response_class=HTMLResponse)
async def edit_recipe(request: Request, recipe_id: int):
    """Serve the page for correcting a compiled recipe"""
    return templates.TemplateResponse(
        "edit.html", {"request": request, "recipe_id": recipe_id, "units": get_args(Unit)}
    )


@app.get("/recipes/{recipe_id}/cook", response_class=HTMLResponse)
def cook_recipe(request: Request, recipe_id: int, db: Session = Depends(get_db)):
    """
    Serve the live cook screen

    SQLite gives the id of a deleted recipe to a new one. When the recipe was created tells
    the browser whether a cook it saved under this id is of this recipe.
    """
    created = db.query(Recipe.created_at).filter(Recipe.id == recipe_id).scalar()
    created_at = created and int(created.replace(tzinfo=timezone.utc).timestamp() * 1000)
    return templates.TemplateResponse(
        "cook.html",
        {"request": request, "recipe_id": recipe_id, "recipe_created_at": created_at},
    )


@app.get("/docs", response_class=HTMLResponse, include_in_schema=False)
async def api_docs():
    """Serve the API documentation page from local files"""
    return get_swagger_ui_html(
        openapi_url=app.openapi_url,
        title=f"{app.title} - API",
        swagger_js_url="/static/vendor/swagger-ui-5.9.0/swagger-ui-bundle.js",
        swagger_css_url="/static/vendor/swagger-ui-5.9.0/swagger-ui.css",
        swagger_favicon_url="/static/vendor/swagger-ui-5.9.0/favicon-32x32.png",
    )


@app.get("/health")
async def health_check():
    """Health check endpoint"""
    return {"status": "healthy"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host=HOST, port=PORT, reload=True)
