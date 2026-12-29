"""Application configuration"""
import os
from urllib.parse import urlsplit
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

# Server Configuration
PORT = int(os.getenv("PORT", "3000"))
HOST = os.getenv("HOST", "0.0.0.0")

# Database Configuration
DATABASE_PATH = os.getenv("DATABASE_PATH", "./data/recipes.db")

# Ensure data directory exists
data_dir = Path(DATABASE_PATH).parent
data_dir.mkdir(parents=True, exist_ok=True)

# Database URL for SQLAlchemy
DATABASE_URL = f"sqlite:///{DATABASE_PATH}"

# AI drafts. Without a key drafting is off and everything else works.
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "").strip()
COOKBOOK_MODEL = os.getenv("COOKBOOK_MODEL", "").strip() or "claude-opus-5-6"

# Names the app answers at, besides localhost and plain IP addresses. Comma separated.
def _listed_name(entry: str) -> str:
    try:
        return (urlsplit("//" + entry.strip().split("://")[-1]).hostname or "").lower()
    except ValueError:
        return ""


COOKBOOK_HOSTS = frozenset(
    name for name in map(_listed_name, os.getenv("COOKBOOK_HOSTS", "").split(",")) if name
)
