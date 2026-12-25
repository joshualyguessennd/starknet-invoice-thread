from .env import OS_ENV, AppEnvKey


class SQLAlchemyConfig:
    echo: bool = False
    database_uri: str = OS_ENV.str(AppEnvKey.SECRET_SQLALCHEMY_DATABASE_URI)


class RelayConfig:
    # Loopback by default: exposing the relay to a network is a deliberate choice.
    host: str = OS_ENV.str(AppEnvKey.CONFIG_RELAY_HOST, "127.0.0.1")
    port: int = OS_ENV.int(AppEnvKey.CONFIG_RELAY_PORT, 8787)
    purge_interval_in_s: int = OS_ENV.int(AppEnvKey.CONFIG_RELAY_PURGE_INTERVAL_IN_S, 600)
