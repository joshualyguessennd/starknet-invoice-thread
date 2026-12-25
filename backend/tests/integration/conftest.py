from collections.abc import Generator
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker
from worker.cli.migrate import apply_migrations
from worker.config import SQLAlchemyConfig
from worker.db.session import create_session_factory

MIGRATIONS = Path(__file__).resolve().parents[2] / "migrations"


@pytest.fixture(scope="session")
def db_session_factory() -> sessionmaker[Session]:
    apply_migrations(SQLAlchemyConfig.database_uri, MIGRATIONS)
    return create_session_factory()


@pytest.fixture
def empty_envelopes(db_session_factory: sessionmaker[Session]) -> Generator[None, None, None]:
    with db_session_factory.begin() as db_session:
        db_session.execute(text("TRUNCATE envelopes"))
    yield
