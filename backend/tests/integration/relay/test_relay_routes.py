from concurrent.futures import ThreadPoolExecutor
import datetime
from typing import Any

import pytest
from quart import Quart
from quart.typing import TestClientProtocol as QuartClient
from sqlalchemy.orm import Session, sessionmaker
from worker.app.relay import create_relay_app
from worker.db.models import Envelope
from worker.domains.relay.envelope import MAX_PAYLOAD_BYTES, MAX_PENDING_PER_TOPIC, MAX_TTL_IN_S, PAGE_SIZE
from worker.domains.relay.exception import EnvelopeTopicFullException
from worker.domains.relay.openapi.factory import RelayOpenApiFactory

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("empty_envelopes")]

TOPIC_A = "a" * 64
TOPIC_B = "b" * 64
START = datetime.datetime(2026, 11, 21, 12, 0, tzinfo=datetime.UTC)


class FakeClock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> datetime.datetime:
        return self.now


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def app(db_session_factory: sessionmaker[Session], clock: FakeClock) -> Quart:
    controller = RelayOpenApiFactory.create_relay_openapi_controller(db_session_factory, clock=clock)
    return create_relay_app(controller, purge_interval_in_s=None)


@pytest.fixture
def client(app: Quart) -> QuartClient:
    return app.test_client()


def insert_envelopes(db_session_factory: sessionmaker[Session], topic: str, payloads: list[str]) -> None:
    with db_session_factory.begin() as db_session:
        db_session.add_all(
            Envelope(topic=topic, payload=p, created_at=START, expires_at=START + datetime.timedelta(hours=1))
            for p in payloads
        )


async def post(client: QuartClient, topic: str, body: Any) -> Any:
    return await client.post(f"/v1/topics/{topic}/envelopes", json=body)


async def fetch(client: QuartClient, topic: str, after: str | None = None) -> Any:
    query = "" if after is None else f"?after={after}"
    return await client.get(f"/v1/topics/{topic}/envelopes{query}")


async def test_stores_an_envelope_and_serves_it_back(client: QuartClient) -> None:
    created = await post(client, TOPIC_A, {"envelope": {"v": 1, "ciphertext": "abc"}})
    assert created.status_code == 201
    cursor = (await created.get_json())["cursor"]

    page = await (await fetch(client, TOPIC_A)).get_json()

    assert page == {"envelopes": [{"cursor": cursor, "envelope": {"v": 1, "ciphertext": "abc"}}]}


async def test_keeps_non_ascii_text_byte_for_byte(client: QuartClient) -> None:
    await post(client, TOPIC_A, {"envelope": {"note": "héllo 請求書 🧾"}})

    page = await (await fetch(client, TOPIC_A)).get_json()

    assert page["envelopes"][0]["envelope"] == {"note": "héllo 請求書 🧾"}


async def test_keeps_topics_separate(client: QuartClient) -> None:
    await post(client, TOPIC_A, {"envelope": {"n": 1}})

    assert await (await fetch(client, TOPIC_B)).get_json() == {"envelopes": []}


async def test_returns_only_what_came_after_the_cursor(client: QuartClient) -> None:
    first = (await (await post(client, TOPIC_A, {"envelope": {"n": 1}})).get_json())["cursor"]
    await post(client, TOPIC_A, {"envelope": {"n": 2}})
    await post(client, TOPIC_A, {"envelope": {"n": 3}})

    page = await (await fetch(client, TOPIC_A, first)).get_json()

    assert [e["envelope"]["n"] for e in page["envelopes"]] == [2, 3]


async def test_expired_envelope_is_hidden_then_purged(
    app: Quart, client: QuartClient, clock: FakeClock, db_session_factory: sessionmaker[Session]
) -> None:
    await post(client, TOPIC_A, {"envelope": {"n": 1}, "ttlSeconds": 60})
    await post(client, TOPIC_A, {"envelope": {"n": 2}, "ttlSeconds": 3600})
    clock.now = START + datetime.timedelta(seconds=61)

    page = await (await fetch(client, TOPIC_A)).get_json()

    assert [e["envelope"]["n"] for e in page["envelopes"]] == [2]
    controller = RelayOpenApiFactory.create_relay_openapi_controller(db_session_factory, clock=clock)
    assert controller.purge_expired_envelopes() == 1
    with db_session_factory() as db_session:
        assert db_session.query(Envelope).count() == 1


@pytest.mark.parametrize(
    "topic, body",
    [
        ("not-a-topic", {"envelope": {}}),
        ("A" * 64, {"envelope": {}}),
        (TOPIC_A, {}),
        (TOPIC_A, {"envelope": "text"}),
        (TOPIC_A, {"envelope": {}, "ttlSeconds": 1}),
        (TOPIC_A, {"envelope": {}, "ttlSeconds": MAX_TTL_IN_S + 1}),
        (TOPIC_A, {"envelope": {}, "ttlSeconds": True}),
        (TOPIC_A, {"envelope": {}, "ttlSeconds": 60.5}),
        (TOPIC_A, ["not", "an", "object"]),
    ],
)
async def test_rejects_bad_request(client: QuartClient, topic: str, body: Any) -> None:
    response = await post(client, topic, body)

    assert response.status_code == 400
    payload = await response.get_json()
    assert payload["status"] == 400
    assert payload["message"] == "Bad Request"
    assert payload["error_id"].startswith("req:")


async def test_rejects_a_cursor_that_is_not_a_number(client: QuartClient) -> None:
    assert (await fetch(client, TOPIC_A, "1;DROP TABLE envelopes")).status_code == 400


async def test_rejects_an_oversized_envelope(client: QuartClient) -> None:
    response = await post(client, TOPIC_A, {"envelope": {"blob": "x" * MAX_PAYLOAD_BYTES}})

    assert response.status_code == 413
    assert (await response.get_json())["status"] == 413


async def test_rejects_a_body_past_the_request_limit(client: QuartClient) -> None:
    response = await post(client, TOPIC_A, {"envelope": {"blob": "x" * (2 * MAX_PAYLOAD_BYTES)}})

    assert response.status_code == 413


async def test_full_topic_refuses_new_envelopes_without_affecting_others(
    client: QuartClient, db_session_factory: sessionmaker[Session]
) -> None:
    insert_envelopes(db_session_factory, TOPIC_A, ["{}"] * MAX_PENDING_PER_TOPIC)

    full = await post(client, TOPIC_A, {"envelope": {}})

    assert full.status_code == 429
    assert (await full.get_json())["message"] == "Too Many Requests"
    assert (await post(client, TOPIC_B, {"envelope": {}})).status_code == 201


async def test_pages_through_a_long_topic(client: QuartClient, db_session_factory: sessionmaker[Session]) -> None:
    insert_envelopes(db_session_factory, TOPIC_A, [f'{{"n":{n}}}' for n in range(PAGE_SIZE + 5)])

    first = (await (await fetch(client, TOPIC_A)).get_json())["envelopes"]
    second = (await (await fetch(client, TOPIC_A, first[-1]["cursor"])).get_json())["envelopes"]

    assert len(first) == PAGE_SIZE
    assert len(second) == 5


def test_concurrent_posts_never_pass_the_topic_limit(
    db_session_factory: sessionmaker[Session], clock: FakeClock
) -> None:
    insert_envelopes(db_session_factory, TOPIC_A, ["{}"] * (MAX_PENDING_PER_TOPIC - 3))
    controller = RelayOpenApiFactory.create_relay_openapi_controller(db_session_factory, clock=clock)

    def post_one(_: int) -> bool:
        try:
            controller.post_envelope(topic=TOPIC_A, envelope={}, ttl_in_s=None)
            return True
        except EnvelopeTopicFullException:
            return False

    with ThreadPoolExecutor(max_workers=10) as pool:
        accepted = sum(pool.map(post_one, range(20)))

    assert accepted == 3


async def test_unknown_route_uses_the_error_shape(client: QuartClient) -> None:
    response = await client.get("/v1/nothing")

    assert response.status_code == 404
    assert (await response.get_json())["message"] == "Not Found"
