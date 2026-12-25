from dataclasses import dataclass, field
from typing import Any, Literal, Optional


@dataclass
class BaseOpenApiError:
    status: int
    message: str
    error_id: str
    error: Optional[Any] = None


@dataclass
class BaseOpenApi400Error(BaseOpenApiError):
    status: Literal[400] = field(default=400, kw_only=True)
    message: Literal["Bad Request"] = field(default="Bad Request", kw_only=True)


@dataclass
class BaseOpenApi429Error(BaseOpenApiError):
    status: Literal[429] = field(default=429, kw_only=True)
    message: Literal["Too Many Requests"] = field(default="Too Many Requests", kw_only=True)


@dataclass
class BaseOpenApi500Error(BaseOpenApiError):
    status: Literal[500] = field(default=500, kw_only=True)
    message: Literal["Internal Server Error"] = field(default="Internal Server Error", kw_only=True)
