from sqlalchemy.orm import Session, sessionmaker

from .controller import Clock, RelayController, utc_now
from .db_service import RelayDbService


class RelayFactory:
    @staticmethod
    def create_relay_controller(db_session_factory: sessionmaker[Session], clock: Clock = utc_now) -> RelayController:
        return RelayController(db_service=RelayDbService(session_factory=db_session_factory), clock=clock)
