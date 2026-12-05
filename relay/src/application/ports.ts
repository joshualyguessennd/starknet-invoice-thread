/** A row as the repository returns it. */
export type EnvelopeRecord = { id: number; payload: string };

/** Persistence for envelopes. Implemented with Prisma; tests can substitute another. */
export interface EnvelopeRepository {
  /**
   * Stores an envelope unless the topic already holds `maxPending` unexpired ones. The
   * check and the insert happen in one transaction. Returns the new id, or null if full.
   */
  addIfUnderLimit(input: {
    topic: string;
    payload: string;
    now: Date;
    expiresAt: Date;
    maxPending: number;
  }): Promise<number | null>;

  /** Unexpired envelopes on a topic with id greater than `afterId`, oldest first. */
  listAfter(input: {
    topic: string;
    afterId: number;
    now: Date;
    limit: number;
  }): Promise<EnvelopeRecord[]>;

  /** Deletes expired envelopes. Returns how many were removed. */
  deleteExpired(now: Date): Promise<number>;
}

export type Clock = () => Date;
