PYTHON ?= python3.11
VENV := .venv
BIN := $(VENV)/bin
DB_URI ?= $(shell grep -s '^SECRET_SQLALCHEMY_DATABASE_URI=' .env | cut -d= -f2-)

.PHONY: relay venv db-up db-down db-migrate db-generate-models db-upgrade lint format test

venv:
	$(PYTHON) -m venv $(VENV)
	$(BIN)/pip install --upgrade pip
	$(BIN)/pip install -e '.[dev]'

db-up:
	docker compose up -d --wait database

db-down:
	docker compose down

db-migrate:
	$(BIN)/python -m worker.cli.migrate $(DB_URI) migrations

db-generate-models:
	$(BIN)/python -m scripts.generate_db_models $(DB_URI) worker/db/models.py
	$(BIN)/ruff check worker/db --fix
	$(BIN)/ruff format worker/db

db-upgrade: db-migrate db-generate-models

lint:
	$(BIN)/ruff check .
	$(BIN)/ruff format --check .
	$(BIN)/mypy src worker scripts tests

format:
	$(BIN)/ruff check . --fix
	$(BIN)/ruff format .

test:
	$(BIN)/pytest

relay:
	$(BIN)/python -m worker.app.relay
