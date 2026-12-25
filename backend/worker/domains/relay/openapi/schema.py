from dataclasses import dataclass, field
from typing import Any, Optional

import marshmallow
from marshmallow import fields
import marshmallow_dataclass


class StrictInteger(fields.Integer):
    def _validated(self, value: Any) -> int:
        if isinstance(value, bool):
            raise self.make_error("invalid", input=value)
        return super()._validated(value)


@dataclass
class PostEnvelopeInput:
    envelope: dict[str, Any] = field(metadata={"marshmallow_field": fields.Dict(keys=fields.String(), required=True)})
    ttl_seconds: Optional[int] = field(
        default=None,
        metadata={"marshmallow_field": StrictInteger(strict=True, data_key="ttlSeconds", load_default=None)},
    )


@dataclass
class PostEnvelopeResult:
    cursor: str


@dataclass
class StoredEnvelopeResult:
    cursor: str
    envelope: dict[str, Any]


@dataclass
class GetEnvelopesResult:
    envelopes: list[StoredEnvelopeResult]


class _RejectUnknown(marshmallow.Schema):
    class Meta:
        unknown = marshmallow.RAISE


PostEnvelopeInputSchema = marshmallow_dataclass.class_schema(PostEnvelopeInput, base_schema=_RejectUnknown)()
PostEnvelopeResultSchema = marshmallow_dataclass.class_schema(PostEnvelopeResult)()
GetEnvelopesResultSchema = marshmallow_dataclass.class_schema(GetEnvelopesResult)()
