import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { purgeExpired } from "../src/application/use-cases.js";
import { LIMITS } from "../src/domain/envelope.js";
import { buildServer } from "../src/infrastructure/http-server.js";
import { PrismaEnvelopeRepository } from "../src/infrastructure/prisma-envelope-repository.js";

const TOPIC_A = "a".repeat(64);
const TOPIC_B = "b".repeat(64);

describe("relay", () => {
  let dir: string;
  let prisma: PrismaClient;
  let repository: PrismaEnvelopeRepository;
  let app: FastifyInstance;
  let now: Date;

  const post = (topic: string, body: unknown) =>
    app.inject({ method: "POST", url: `/v1/topics/${topic}/envelopes`, payload: body as object });
  const fetchPage = (topic: string, after?: string) =>
    app.inject({
      method: "GET",
      url: `/v1/topics/${topic}/envelopes${after === undefined ? "" : `?after=${after}`}`,
    });

  beforeAll(() => {
    // A real SQLite database in a temp folder, created from the Prisma schema.
    dir = mkdtempSync(join(tmpdir(), "relay-test-"));
    const url = `file:${join(dir, "test.db")}`;
    execFileSync("pnpm", ["exec", "prisma", "db", "push", "--skip-generate"], {
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    repository = new PrismaEnvelopeRepository(prisma);
    app = buildServer({ repository, clock: () => now });
  });

  beforeEach(async () => {
    now = new Date("2026-11-21T12:00:00Z");
    await prisma.envelope.deleteMany();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it("stores an envelope and serves it back on its topic", async () => {
    const created = await post(TOPIC_A, { envelope: { v: 1, ciphertext: "abc" } });
    expect(created.statusCode).toBe(201);

    const page = (await fetchPage(TOPIC_A)).json();

    expect(page.envelopes).toEqual([
      { cursor: created.json().cursor, envelope: { v: 1, ciphertext: "abc" } },
    ]);
  });

  it("keeps topics separate", async () => {
    await post(TOPIC_A, { envelope: { n: 1 } });

    expect((await fetchPage(TOPIC_B)).json().envelopes).toEqual([]);
  });

  it("returns only what came after the cursor, oldest first", async () => {
    const first = (await post(TOPIC_A, { envelope: { n: 1 } })).json().cursor;
    await post(TOPIC_A, { envelope: { n: 2 } });
    await post(TOPIC_A, { envelope: { n: 3 } });

    const page = (await fetchPage(TOPIC_A, first)).json();

    expect(page.envelopes.map((e: { envelope: { n: number } }) => e.envelope.n)).toEqual([2, 3]);
  });

  it("stops serving an envelope once it expires, and purges it", async () => {
    await post(TOPIC_A, { envelope: { n: 1 }, ttlSeconds: 60 });
    await post(TOPIC_A, { envelope: { n: 2 }, ttlSeconds: 3600 });

    now = new Date(now.getTime() + 61_000);

    const page = (await fetchPage(TOPIC_A)).json();
    expect(page.envelopes.map((e: { envelope: { n: number } }) => e.envelope.n)).toEqual([2]);
    expect(await purgeExpired({ repository, clock: () => now })).toBe(1);
    expect(await prisma.envelope.count()).toBe(1);
  });

  it.each([
    ["a topic that is not a hash", "not-a-topic", { envelope: {} }],
    ["an uppercase topic", "A".repeat(64), { envelope: {} }],
    ["a missing envelope", TOPIC_A, {}],
    ["an envelope that is not an object", TOPIC_A, { envelope: "text" }],
    ["a TTL below the minimum", TOPIC_A, { envelope: {}, ttlSeconds: 1 }],
    ["a TTL above the maximum", TOPIC_A, { envelope: {}, ttlSeconds: LIMITS.maxTtlSeconds + 1 }],
  ])("rejects %s", async (_label, topic, body) => {
    expect((await post(topic, body)).statusCode).toBe(400);
  });

  it("rejects a cursor that is not a number", async () => {
    expect((await fetchPage(TOPIC_A, "1;DROP TABLE Envelope")).statusCode).toBe(400);
  });

  it("rejects an oversized envelope", async () => {
    const response = await post(TOPIC_A, {
      envelope: { blob: "x".repeat(LIMITS.maxPayloadBytes) },
    });
    expect(response.statusCode).toBe(413);
  });

  it("refuses new envelopes once a topic is full, without affecting others", async () => {
    const expiresAt = new Date(now.getTime() + 3_600_000);
    await prisma.envelope.createMany({
      data: Array.from({ length: LIMITS.maxPendingPerTopic }, () => ({
        topic: TOPIC_A,
        payload: "{}",
        createdAt: now,
        expiresAt,
      })),
    });

    expect((await post(TOPIC_A, { envelope: {} })).statusCode).toBe(429);
    expect((await post(TOPIC_B, { envelope: {} })).statusCode).toBe(201);
  });

  it("pages through a long topic", async () => {
    const expiresAt = new Date(now.getTime() + 3_600_000);
    await prisma.envelope.createMany({
      data: Array.from({ length: LIMITS.pageSize + 5 }, (_, n) => ({
        topic: TOPIC_A,
        payload: JSON.stringify({ n }),
        createdAt: now,
        expiresAt,
      })),
    });

    const first = (await fetchPage(TOPIC_A)).json().envelopes;
    const second = (await fetchPage(TOPIC_A, first.at(-1).cursor)).json().envelopes;

    expect(first).toHaveLength(LIMITS.pageSize);
    expect(second).toHaveLength(5);
  });
});
