from sqlalchemy.orm import Session, sessionmaker

from .controller import RelayOpenApiController
from ..controller import Clock, utc_now
from ..db_service import RelayDbService


class RelayOpenApiFactory:
    @staticmethod
    def create_relay_openapi_controller(
        db_session_factory: sessionmaker[Session], clock: Clock = utc_now
    ) -> RelayOpenApiController:
        return RelayOpenApiController(db_service=RelayDbService(session_factory=db_session_factory), clock=clock)
