import pytest
from worker.domains.relay.envelope import (
    DEFAULT_TTL_IN_S,
    MAX_PAYLOAD_BYTES,
    MAX_TTL_IN_S,
    MIN_TTL_IN_S,
    check_topic,
    check_ttl_in_s,
    cursor_to_id,
    envelope_to_payload,
)
from worker.domains.relay.exception import (
    EnvelopeCursorInvalidException,
    EnvelopeTooLargeException,
    EnvelopeTopicInvalidException,
    EnvelopeTtlOutOfRangeException,
)


@pytest.mark.parametrize("topic", ["not-a-topic", "A" * 64, "a" * 63, "a" * 65, "g" * 64])
def test_rejects_bad_topic(topic: str) -> None:
    with pytest.raises(EnvelopeTopicInvalidException):
        check_topic(topic)


def test_accepts_lowercase_hex_topic() -> None:
    assert check_topic("0f" * 32) == "0f" * 32


@pytest.mark.parametrize("cursor", ["1;DROP TABLE envelopes", "-1", "", "1" * 16, "1.5"])
def test_rejects_bad_cursor(cursor: str) -> None:
    with pytest.raises(EnvelopeCursorInvalidException):
        cursor_to_id(cursor)


def test_no_cursor_starts_from_the_beginning() -> None:
    assert cursor_to_id(None) == 0


@pytest.mark.parametrize("ttl", [MIN_TTL_IN_S - 1, MAX_TTL_IN_S + 1])
def test_rejects_ttl_out_of_range(ttl: int) -> None:
    with pytest.raises(EnvelopeTtlOutOfRangeException):
        check_ttl_in_s(ttl)


def test_missing_ttl_gets_the_default() -> None:
    assert check_ttl_in_s(None) == DEFAULT_TTL_IN_S


def test_payload_size_counts_utf8_bytes() -> None:
    # Each "é" is two bytes, so this is just over the limit in bytes but under it in characters.
    with pytest.raises(EnvelopeTooLargeException):
        envelope_to_payload({"b": "é" * (MAX_PAYLOAD_BYTES // 2)})


def test_payload_is_compact_json() -> None:
    assert envelope_to_payload({"v": 1, "c": "é"}) == '{"v":1,"c":"é"}'
