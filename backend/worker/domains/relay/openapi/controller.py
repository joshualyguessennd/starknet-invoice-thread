from typing import Any

import marshmallow

from .schema import (
    GetEnvelopesResult,
    PostEnvelopeInput,
    PostEnvelopeInputSchema,
    PostEnvelopeResult,
    StoredEnvelopeResult,
)
from ..controller import RelayController
from ..exception import EnvelopeRequestInvalidException


class RelayOpenApiController(RelayController):
    def post_envelope_from_body(self, topic: str, body: Any) -> PostEnvelopeResult:
        try:
            request: PostEnvelopeInput = PostEnvelopeInputSchema.load(body if isinstance(body, dict) else {})
        except marshmallow.ValidationError as e:
            raise EnvelopeRequestInvalidException(f"invalid envelope request: {e.messages}") from e
        cursor = self.post_envelope(topic=topic, envelope=request.envelope, ttl_in_s=request.ttl_seconds)
        return PostEnvelopeResult(cursor=cursor)

    def get_envelopes_page(self, topic: str, after: str | None) -> GetEnvelopesResult:
        return GetEnvelopesResult(
            envelopes=[
                StoredEnvelopeResult(cursor=stored.cursor, envelope=stored.envelope)
                for stored in self.get_envelopes(topic=topic, after=after)
            ]
        )
