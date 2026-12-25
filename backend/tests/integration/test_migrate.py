from pathlib import Path

import psycopg2
import pytest
from worker.cli.migrate import apply_migrations, find_migrations
from worker.config import SQLAlchemyConfig

MIGRATIONS = Path(__file__).resolve().parents[2] / "migrations"


def test_rejects_badly_named_file(tmp_path: Path) -> None:
    (tmp_path / "1_thing.sql").write_text("SELECT 1")
    with pytest.raises(ValueError, match="must look like"):
        find_migrations(tmp_path)


def test_rejects_duplicate_version(tmp_path: Path) -> None:
    (tmp_path / "000001_a.sql").write_text("SELECT 1")
    (tmp_path / "000001_b.sql").write_text("SELECT 1")
    with pytest.raises(ValueError, match="share a version"):
        find_migrations(tmp_path)


@pytest.mark.integration
def test_second_run_applies_nothing() -> None:
    apply_migrations(SQLAlchemyConfig.database_uri, MIGRATIONS)
    assert apply_migrations(SQLAlchemyConfig.database_uri, MIGRATIONS) == []


@pytest.mark.integration
def test_failed_migration_leaves_no_trace(tmp_path: Path) -> None:
    (tmp_path / "900001_half-done.sql").write_text("CREATE TABLE half_done (id INT); SELECT * FROM missing_table;")
    with pytest.raises(psycopg2.errors.UndefinedTable):
        apply_migrations(SQLAlchemyConfig.database_uri, tmp_path)
    with psycopg2.connect(SQLAlchemyConfig.database_uri) as connection, connection.cursor() as cursor:
        cursor.execute("SELECT to_regclass('half_done'), count(*) FROM schema_migrations WHERE name LIKE '9%'")
        assert cursor.fetchone() == (None, 0)
