import { z } from "zod";

/** Limits that bound what one caller can make the relay store. */
export const LIMITS = {
  /** Largest stored envelope, as JSON text. A 64 KiB padded message is about 90 KB. */
  maxPayloadBytes: 128 * 1024,
  minTtlSeconds: 60,
  maxTtlSeconds: 30 * 86_400,
  defaultTtlSeconds: 7 * 86_400,
  /** Unexpired envelopes one topic may hold. Stops a flood filling the disk. */
  maxPendingPerTopic: 1000,
  /** Envelopes returned per fetch. */
  pageSize: 100,
} as const;

/** A topic is the SHA-256 of an inbox label: 64 lowercase hex characters. */
export const Topic = z.string().regex(/^[0-9a-f]{64}$/, "topic must be 64 lowercase hex characters");
export type Topic = z.infer<typeof Topic>;

/** A position in a topic. Opaque to clients; envelopes are served in increasing order. */
export const Cursor = z.string().regex(/^\d{1,15}$/, "invalid cursor");
export type Cursor = z.infer<typeof Cursor>;

export const TtlSeconds = z
  .number()
  .int()
  .min(LIMITS.minTtlSeconds)
  .max(LIMITS.maxTtlSeconds);

/**
 * The envelope as the relay sees it: some JSON object. The relay does not interpret it, so
 * a change to the envelope format needs no relay change.
 */
export const OpaqueEnvelope = z.record(z.string(), z.unknown());
export type OpaqueEnvelope = z.infer<typeof OpaqueEnvelope>;

export type StoredEnvelope = { cursor: Cursor; envelope: OpaqueEnvelope };

export class PayloadTooLargeError extends Error {
  constructor() {
    super(`envelope exceeds ${LIMITS.maxPayloadBytes} bytes`);
  }
}

export class TopicFullError extends Error {
  constructor() {
    super(`topic already holds ${LIMITS.maxPendingPerTopic} undelivered envelopes`);
  }
}

/** Serialises an envelope for storage, enforcing the size limit. */
export function toPayload(envelope: OpaqueEnvelope): string {
  const payload = JSON.stringify(envelope);
  if (Buffer.byteLength(payload, "utf8") > LIMITS.maxPayloadBytes) {
    throw new PayloadTooLargeError();
  }
  return payload;
}
