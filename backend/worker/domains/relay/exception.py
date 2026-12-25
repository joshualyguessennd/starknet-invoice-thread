from invoice_thread.openapi.exception import (
    BaseOpenApiBadRequestException,
    BaseOpenApiException,
    BaseOpenApiTooManyRequestsException,
)


class EnvelopeRequestInvalidException(BaseOpenApiBadRequestException):
    pass


class EnvelopeTopicInvalidException(BaseOpenApiBadRequestException):
    pass


class EnvelopeCursorInvalidException(BaseOpenApiBadRequestException):
    pass


class EnvelopeTtlOutOfRangeException(BaseOpenApiBadRequestException):
    pass


class EnvelopeTooLargeException(BaseOpenApiException):
    code = 413


class EnvelopeTopicFullException(BaseOpenApiTooManyRequestsException):
    pass
