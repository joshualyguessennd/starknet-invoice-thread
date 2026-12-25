from enum import StrEnum, auto
from pathlib import Path

from environs import Env


class AppEnvKey(StrEnum):
    @staticmethod
    def _generate_next_value_(name: str, start: int, count: int, last_values: list[str]) -> str:
        return name

    SECRET_SQLALCHEMY_DATABASE_URI = auto()

    CONFIG_RELAY_HOST = auto()
    CONFIG_RELAY_PORT = auto()
    CONFIG_RELAY_PURGE_INTERVAL_IN_S = auto()


OS_ENV = Env()
OS_ENV.read_env(Path(__file__).resolve().parent.parent / ".env", override=False)
