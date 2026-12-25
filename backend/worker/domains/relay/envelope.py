from dataclasses import dataclass
import json
import re
from typing import Any

from .exception import (
    EnvelopeCursorInvalidException,
    EnvelopeTooLargeException,
    EnvelopeTopicInvalidException,
    EnvelopeTtlOutOfRangeException,
)

MAX_PAYLOAD_BYTES = 128 * 1024
MIN_TTL_IN_S = 60
MAX_TTL_IN_S = 30 * 86_400
DEFAULT_TTL_IN_S = 7 * 86_400
MAX_PENDING_PER_TOPIC = 1000
PAGE_SIZE = 100

_TOPIC = re.compile(r"^[0-9a-f]{64}$")
_CURSOR = re.compile(r"^\d{1,15}$")


@dataclass(frozen=True)
class StoredEnvelope:
    cursor: str
    envelope: dict[str, Any]


def check_topic(topic: str) -> str:
    if not _TOPIC.fullmatch(topic):
        raise EnvelopeTopicInvalidException(f"topic must be 64 lowercase hex characters, got {len(topic)} characters")
    return topic


def cursor_to_id(cursor: str | None) -> int:
    if cursor is None:
        return 0
    if not _CURSOR.fullmatch(cursor):
        raise EnvelopeCursorInvalidException(f"cursor must be 1 to 15 digits: {cursor[:32]!r}")
    return int(cursor)


def check_ttl_in_s(ttl_in_s: int | None) -> int:
    if ttl_in_s is None:
        return DEFAULT_TTL_IN_S
    if not MIN_TTL_IN_S <= ttl_in_s <= MAX_TTL_IN_S:
        raise EnvelopeTtlOutOfRangeException(
            f"ttlSeconds must be between {MIN_TTL_IN_S} and {MAX_TTL_IN_S}, got {ttl_in_s}"
        )
    return ttl_in_s


def envelope_to_payload(envelope: dict[str, Any]) -> str:
    # Compact separators so the byte count matches what the browser sent.
    payload = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False)
    size = len(payload.encode("utf-8"))
    if size > MAX_PAYLOAD_BYTES:
        raise EnvelopeTooLargeException(f"envelope is {size} bytes, the limit is {MAX_PAYLOAD_BYTES}")
    return payload
