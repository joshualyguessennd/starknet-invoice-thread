import argparse
from pathlib import Path
import re

import psycopg2

MIGRATION_NAME = re.compile(r"^(\d{6})_[a-z0-9-]+\.sql$")
# Any fixed key works; it only has to be the same for every runner.
MIGRATION_LOCK_KEY = 7_265_301


def find_migrations(folder: Path) -> list[Path]:
    migrations = []
    for path in sorted(folder.glob("*.sql")):
        if not MIGRATION_NAME.match(path.name):
            raise ValueError(f"migration file name must look like 000001_create-thing.sql: {path.name}")
        migrations.append(path)
    versions = [path.name[:6] for path in migrations]
    if len(versions) != len(set(versions)):
        raise ValueError("two migration files share a version number")
    return migrations


def apply_migrations(database_uri: str, folder: Path) -> list[str]:
    applied_now = []
    with psycopg2.connect(database_uri) as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_lock(%s)", (MIGRATION_LOCK_KEY,))
            try:
                cursor.execute(
                    "CREATE TABLE IF NOT EXISTS schema_migrations ("
                    "name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
                )
                cursor.execute("SELECT name FROM schema_migrations")
                already_applied = {row[0] for row in cursor.fetchall()}
                for path in find_migrations(folder):
                    if path.name in already_applied:
                        continue
                    cursor.execute("BEGIN")
                    try:
                        cursor.execute(path.read_text())
                        cursor.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (path.name,))
                        cursor.execute("COMMIT")
                    except Exception:
                        cursor.execute("ROLLBACK")
                        raise
                    applied_now.append(path.name)
            finally:
                cursor.execute("SELECT pg_advisory_unlock(%s)", (MIGRATION_LOCK_KEY,))
    return applied_now


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply the SQL files in a folder that have not run yet, in order.")
    parser.add_argument("database_uri")
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    for name in apply_migrations(args.database_uri, args.folder):
        print(f"applied {name}")


if __name__ == "__main__":
    main()
