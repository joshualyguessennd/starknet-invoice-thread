import asyncio
import dataclasses
import logging

from quart import Quart, ResponseReturnValue, request
from quart.utils import run_sync
from werkzeug.exceptions import HTTPException

from invoice_thread.openapi.exception import BaseOpenApiException
from invoice_thread.openapi.exception.quart_handler import (
    handle_http_exception,
    handle_openapi_exception,
    handle_unexpected_exception,
)

from ...domains.relay.envelope import MAX_PAYLOAD_BYTES
from ...domains.relay.openapi.controller import RelayOpenApiController

logger = logging.getLogger(__name__)

# Room for the JSON wrapper around the largest allowed envelope.
_MAX_BODY_BYTES = MAX_PAYLOAD_BYTES + 4096


async def _purge_forever(controller: RelayOpenApiController, interval_in_s: int) -> None:
    while True:
        await asyncio.sleep(interval_in_s)
        try:
            purged = await run_sync(controller.purge_expired_envelopes)()
            logger.info("Purged expired envelopes", extra={"purged": purged})
        except Exception as e:
            logger.exception("Purging expired envelopes failed", exc_info=e)


def create_relay_app(controller: RelayOpenApiController, *, purge_interval_in_s: int | None) -> Quart:
    app = Quart(__name__)
    app.config["MAX_CONTENT_LENGTH"] = _MAX_BODY_BYTES

    app.register_error_handler(BaseOpenApiException, handle_openapi_exception)
    app.register_error_handler(HTTPException, handle_http_exception)
    app.register_error_handler(Exception, handle_unexpected_exception)

    purge_task: asyncio.Task[None] | None = None

    @app.before_serving
    async def start_purge() -> None:
        nonlocal purge_task
        if purge_interval_in_s is not None:
            purge_task = asyncio.create_task(_purge_forever(controller, purge_interval_in_s))

    @app.after_serving
    async def stop_purge() -> None:
        if purge_task is not None:
            purge_task.cancel()

    @app.get("/health")
    async def health() -> ResponseReturnValue:
        return {"ok": True}

    @app.post("/v1/topics/<topic>/envelopes")
    async def post_envelope(topic: str) -> ResponseReturnValue:
        body = await request.get_json(silent=True)
        result = await run_sync(controller.post_envelope_from_body)(topic, body)
        return dataclasses.asdict(result), 201

    @app.get("/v1/topics/<topic>/envelopes")
    async def get_envelopes(topic: str) -> ResponseReturnValue:
        result = await run_sync(controller.get_envelopes_page)(topic, request.args.get("after"))
        return dataclasses.asdict(result)

    return app
