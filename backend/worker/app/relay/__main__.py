import asyncio

from hypercorn.asyncio import serve
from hypercorn.config import Config

from .asgi import app
from ...config import RelayConfig

config = Config()
config.bind = [f"{RelayConfig.host}:{RelayConfig.port}"]
asyncio.run(serve(app, config))  # type: ignore[arg-type]
