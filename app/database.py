"""Database connection and session management"""
import unicodedata

from sqlalchemy import create_engine, event
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from app.config import DATABASE_URL

# Create SQLAlchemy engine
engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False}  # Needed for SQLite
)


def fold_text(value):
    """Reduce text to a form that ignores case and accents, for searching"""
    if value is None:
        return None
    decomposed = unicodedata.normalize("NFKD", str(value).casefold())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


@event.listens_for(engine, "connect")
def set_up_connection(connection, _record):
    """Prepare each new SQLite connection"""
    # SQLite ignores foreign keys, and so ON DELETE CASCADE, unless each connection asks.
    connection.execute("PRAGMA foreign_keys = ON")
    # SQLite itself only ignores case in ASCII.
    connection.create_function("fold_text", 1, fold_text, deterministic=True)


# Create SessionLocal class
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Create Base class for models
Base = declarative_base()

def get_db():
    """Dependency to get database session"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

def init_db():
    """Initialize database tables"""
    Base.metadata.create_all(bind=engine)
