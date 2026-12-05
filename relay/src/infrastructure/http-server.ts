import Fastify, { type FastifyInstance } from "fastify";
import { ZodError, z } from "zod";
import type { Clock, EnvelopeRepository } from "../application/ports.js";
import { fetchEnvelopes, postEnvelope } from "../application/use-cases.js";
import {
  Cursor,
  LIMITS,
  OpaqueEnvelope,
  PayloadTooLargeError,
  Topic,
  TopicFullError,
  TtlSeconds,
} from "../domain/envelope.js";

const TopicParams = z.object({ topic: Topic });
const PostBody = z.object({ envelope: OpaqueEnvelope, ttlSeconds: TtlSeconds.optional() });
const FetchQuery = z.object({ after: Cursor.optional() });

/**
 * The relay's HTTP interface.
 *
 * - `POST /v1/topics/:topic/envelopes` stores an envelope.
 * - `GET  /v1/topics/:topic/envelopes?after=<cursor>` returns the next page.
 *
 * There is no authentication: anyone may post to or read any topic. Confidentiality comes
 * from the envelopes being encrypted to the recipient, not from the relay.
 */
export function buildServer(deps: {
  repository: EnvelopeRepository;
  clock?: Clock;
  logger?: boolean;
}): FastifyInstance {
  const useCaseDeps = { repository: deps.repository, clock: deps.clock ?? (() => new Date()) };
  const app = Fastify({
    logger: deps.logger ?? false,
    // Room for the JSON wrapper around the largest allowed envelope.
    bodyLimit: LIMITS.maxPayloadBytes + 4096,
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: error.issues[0]?.message ?? "invalid request" });
    }
    if (error instanceof PayloadTooLargeError) {
      return reply.code(413).send({ error: error.message });
    }
    if (error instanceof TopicFullError) {
      return reply.code(429).send({ error: error.message });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (error as Error).message });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal error" });
  });

  app.get("/health", async () => ({ ok: true }));

  app.post("/v1/topics/:topic/envelopes", async (request, reply) => {
    const { topic } = TopicParams.parse(request.params);
    const { envelope, ttlSeconds } = PostBody.parse(request.body);
    const cursor = await postEnvelope(useCaseDeps, { topic, envelope, ttlSeconds });
    return reply.code(201).send({ cursor });
  });

  app.get("/v1/topics/:topic/envelopes", async (request) => {
    const { topic } = TopicParams.parse(request.params);
    const { after } = FetchQuery.parse(request.query);
    return { envelopes: await fetchEnvelopes(useCaseDeps, { topic, after }) };
  });

  return app;
}
