import type { PrismaClient } from "@prisma/client";
import type { EnvelopeRecord, EnvelopeRepository } from "../application/ports.js";

export class PrismaEnvelopeRepository implements EnvelopeRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async addIfUnderLimit(input: {
    topic: string;
    payload: string;
    now: Date;
    expiresAt: Date;
    maxPending: number;
  }): Promise<number | null> {
    return this.prisma.$transaction(async (tx) => {
      const pending = await tx.envelope.count({
        where: { topic: input.topic, expiresAt: { gt: input.now } },
      });
      if (pending >= input.maxPending) {
        return null;
      }
      const created = await tx.envelope.create({
        data: {
          topic: input.topic,
          payload: input.payload,
          createdAt: input.now,
          expiresAt: input.expiresAt,
        },
        select: { id: true },
      });
      return created.id;
    });
  }

  async listAfter(input: {
    topic: string;
    afterId: number;
    now: Date;
    limit: number;
  }): Promise<EnvelopeRecord[]> {
    return this.prisma.envelope.findMany({
      where: { topic: input.topic, id: { gt: input.afterId }, expiresAt: { gt: input.now } },
      orderBy: { id: "asc" },
      take: input.limit,
      select: { id: true, payload: true },
    });
  }

  async deleteExpired(now: Date): Promise<number> {
    const { count } = await this.prisma.envelope.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return count;
  }
}
