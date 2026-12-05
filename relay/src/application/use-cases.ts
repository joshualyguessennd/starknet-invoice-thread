import {
  LIMITS,
  OpaqueEnvelope,
  TopicFullError,
  toPayload,
  type Cursor,
  type StoredEnvelope,
  type Topic,
} from "../domain/envelope.js";
import type { Clock, EnvelopeRepository } from "./ports.js";

type Deps = { repository: EnvelopeRepository; clock: Clock };

/** Accepts an envelope for a topic and keeps it until it expires. */
export async function postEnvelope(
  deps: Deps,
  input: { topic: Topic; envelope: OpaqueEnvelope; ttlSeconds?: number | undefined },
): Promise<Cursor> {
  const now = deps.clock();
  const ttl = input.ttlSeconds ?? LIMITS.defaultTtlSeconds;
  const id = await deps.repository.addIfUnderLimit({
    topic: input.topic,
    payload: toPayload(input.envelope),
    now,
    expiresAt: new Date(now.getTime() + ttl * 1000),
    maxPending: LIMITS.maxPendingPerTopic,
  });
  if (id === null) {
    throw new TopicFullError();
  }
  return String(id);
}

/** Returns the next page of unexpired envelopes on a topic, after the given cursor. */
export async function fetchEnvelopes(
  deps: Deps,
  input: { topic: Topic; after?: Cursor | undefined },
): Promise<StoredEnvelope[]> {
  const records = await deps.repository.listAfter({
    topic: input.topic,
    afterId: input.after === undefined ? 0 : Number(input.after),
    now: deps.clock(),
    limit: LIMITS.pageSize,
  });
  return records.map((record) => ({
    cursor: String(record.id),
    envelope: OpaqueEnvelope.parse(JSON.parse(record.payload)),
  }));
}

/** Removes expired envelopes. Run periodically. */
export async function purgeExpired(deps: Deps): Promise<number> {
  return deps.repository.deleteExpired(deps.clock());
}
