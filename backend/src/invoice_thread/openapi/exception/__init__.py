from base64 import urlsafe_b64encode
from uuid import uuid4

from werkzeug.exceptions import HTTPException
from werkzeug.sansio.response import Response

from .schema import BaseOpenApi400Error, BaseOpenApi429Error, BaseOpenApi500Error, BaseOpenApiError


def generate_error_id() -> str:
    return f"req:{urlsafe_b64encode(uuid4().bytes).rstrip(b'=').decode('ascii')}"


class BaseOpenApiException(HTTPException):
    code: int = 500
    description: str = ""

    def __init__(self, description: str | None = None, response: Response | None = None) -> None:
        super().__init__(description=description, response=response)
        self.error_id = generate_error_id()

    def get_open_api_error(self) -> BaseOpenApiError:
        return BaseOpenApiError(status=self.code, message=self.description, error_id=self.error_id)


class BaseOpenApiBadRequestException(BaseOpenApiException):
    code: int = 400

    def get_open_api_error(self) -> BaseOpenApi400Error:
        return BaseOpenApi400Error(error_id=self.error_id)


class BaseOpenApiTooManyRequestsException(BaseOpenApiException):
    code: int = 429

    def get_open_api_error(self) -> BaseOpenApi429Error:
        return BaseOpenApi429Error(error_id=self.error_id)


class BaseOpenApiInternalServerErrorException(BaseOpenApiException):
    def get_open_api_error(self) -> BaseOpenApi500Error:
        return BaseOpenApi500Error(error_id=self.error_id)
