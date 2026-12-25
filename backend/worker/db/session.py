from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from ..config import SQLAlchemyConfig


def create_session_factory(database_uri: str = SQLAlchemyConfig.database_uri) -> sessionmaker[Session]:
    engine = create_engine(database_uri, echo=SQLAlchemyConfig.echo, pool_pre_ping=True)
    return sessionmaker(bind=engine)
