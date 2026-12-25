from collections.abc import Generator
from contextlib import contextmanager

from sqlalchemy.orm import Session, sessionmaker


class SqlaDbQueries:
    def __init__(self, session_factory: sessionmaker[Session]):
        self._session_factory = session_factory

    @contextmanager
    def session_context(self, *, expire_on_commit: bool = True) -> Generator[Session, None, None]:
        db_session = self._session_factory()
        db_session.expire_on_commit = expire_on_commit
        try:
            with db_session.begin():
                yield db_session
        finally:
            db_session.close()
