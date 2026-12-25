from collections.abc import Callable
import datetime
import json
from typing import Any

from .db_service import RelayDbService
from .envelope import (
    MAX_PENDING_PER_TOPIC,
    PAGE_SIZE,
    StoredEnvelope,
    check_topic,
    check_ttl_in_s,
    cursor_to_id,
    envelope_to_payload,
)
from .exception import EnvelopeTopicFullException

Clock = Callable[[], datetime.datetime]


def utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.UTC)


class RelayController:
    def __init__(self, *, db_service: RelayDbService, clock: Clock = utc_now):
        self._db_service = db_service
        self._clock = clock

    def post_envelope(self, *, topic: str, envelope: dict[str, Any], ttl_in_s: int | None) -> str:
        check_topic(topic)
        payload = envelope_to_payload(envelope)
        now = self._clock()
        expires_at = now + datetime.timedelta(seconds=check_ttl_in_s(ttl_in_s))
        with self._db_service.session_context() as db_session:
            envelope_id = self._db_service.add_envelope_if_under_limit(
                db_session,
                topic=topic,
                payload=payload,
                now=now,
                expires_at=expires_at,
                max_pending=MAX_PENDING_PER_TOPIC,
            )
        if envelope_id is None:
            raise EnvelopeTopicFullException(f"topic already holds {MAX_PENDING_PER_TOPIC} undelivered envelopes")
        return str(envelope_id)

    def get_envelopes(self, *, topic: str, after: str | None) -> list[StoredEnvelope]:
        check_topic(topic)
        after_id = cursor_to_id(after)
        with self._db_service.session_context() as db_session:
            rows = self._db_service.get_envelopes_after(
                db_session, topic=topic, after_id=after_id, now=self._clock(), limit=PAGE_SIZE
            )
            return [StoredEnvelope(cursor=str(row.id), envelope=json.loads(row.payload)) for row in rows]

    def purge_expired_envelopes(self) -> int:
        with self._db_service.session_context() as db_session:
            return self._db_service.delete_expired_envelopes(db_session, now=self._clock())
