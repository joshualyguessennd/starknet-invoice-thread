import logging

from . import create_relay_app
from ...config import RelayConfig
from ...db.session import create_session_factory
from ...domains.relay.openapi.factory import RelayOpenApiFactory

logging.basicConfig(level=logging.INFO)

app = create_relay_app(
    RelayOpenApiFactory.create_relay_openapi_controller(create_session_factory()),
    purge_interval_in_s=RelayConfig.purge_interval_in_s,
)
