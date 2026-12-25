import datetime

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from ...db.models import Envelope
from ...db.sqla_db_queries import SqlaDbQueries


class RelayDbService(SqlaDbQueries):
    def add_envelope_if_under_limit(
        self,
        db_session: Session,
        *,
        topic: str,
        payload: str,
        now: datetime.datetime,
        expires_at: datetime.datetime,
        max_pending: int,
    ) -> int | None:
        # Serialises posts to one topic until commit, so two posts cannot both pass the count.
        db_session.execute(text("SELECT pg_advisory_xact_lock(hashtext(:topic))"), {"topic": topic})
        pending = db_session.execute(
            select(func.count()).select_from(Envelope).where(Envelope.topic == topic, Envelope.expires_at > now)
        ).scalar_one()
        if pending >= max_pending:
            return None
        envelope = Envelope(topic=topic, payload=payload, created_at=now, expires_at=expires_at)
        db_session.add(envelope)
        db_session.flush()
        return envelope.id

    def get_envelopes_after(
        self, db_session: Session, *, topic: str, after_id: int, now: datetime.datetime, limit: int
    ) -> list[Envelope]:
        return list(
            db_session.scalars(
                select(Envelope)
                .where(Envelope.topic == topic, Envelope.id > after_id, Envelope.expires_at > now)
                .order_by(Envelope.id)
                .limit(limit)
            )
        )

    def delete_expired_envelopes(self, db_session: Session, *, now: datetime.datetime) -> int:
        result = db_session.execute(delete(Envelope).where(Envelope.expires_at <= now))
        return result.rowcount
