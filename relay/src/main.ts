import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { purgeExpired } from "./application/use-cases.js";
import { buildServer } from "./infrastructure/http-server.js";
import { PrismaEnvelopeRepository } from "./infrastructure/prisma-envelope-repository.js";

const Config = z.object({
  /** Loopback by default: exposing the relay to a network is a deliberate choice. */
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  DATABASE_URL: z.string().min(1),
  PURGE_INTERVAL_SECONDS: z.coerce.number().int().min(10).default(600),
});

const config = Config.parse(process.env);
const prisma = new PrismaClient();
const repository = new PrismaEnvelopeRepository(prisma);
const clock = () => new Date();
const app = buildServer({ repository, clock, logger: true });

const purge = setInterval(() => {
  purgeExpired({ repository, clock }).catch((error) => app.log.error(error));
}, config.PURGE_INTERVAL_SECONDS * 1000);

async function shutdown(): Promise<void> {
  clearInterval(purge);
  await app.close();
  await prisma.$disconnect();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    shutdown().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ host: config.HOST, port: config.PORT });
