import dataclasses
import logging

from quart import ResponseReturnValue, jsonify
from werkzeug.exceptions import HTTPException

from . import BaseOpenApiException, BaseOpenApiInternalServerErrorException, generate_error_id
from .schema import BaseOpenApiError

logger = logging.getLogger(__name__)


def handle_openapi_exception(e: BaseOpenApiException) -> ResponseReturnValue:
    # Typed 4xx errors answer with a fixed message, so the detail only reaches the log.
    logger.info("%s: %s", e.__class__.__name__, e.description, extra={"error_id": e.error_id, "status_code": e.code})
    return jsonify(dataclasses.asdict(e.get_open_api_error())), e.code


def handle_http_exception(e: HTTPException) -> ResponseReturnValue:
    status = e.code or 500
    payload = BaseOpenApiError(status=status, message=e.name, error_id=generate_error_id())
    return jsonify(dataclasses.asdict(payload)), status


def handle_unexpected_exception(e: Exception) -> ResponseReturnValue:
    # Quart runs error handlers outside the original except block, so exc_info must be passed.
    logger.exception("Unexpected error: %s", e.__class__.__qualname__, exc_info=e)
    server_error = BaseOpenApiInternalServerErrorException()
    return jsonify(dataclasses.asdict(server_error.get_open_api_error())), server_error.code
