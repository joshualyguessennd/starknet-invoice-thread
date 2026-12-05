import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../relay");

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object" ? done(address.port) : fail(new Error("no port")),
      );
    });
  });
}

async function waitForHealth(url: string, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`relay exited with code ${child.exitCode} before becoming healthy`);
    }
    try {
      if ((await fetch(`${url}/health`)).ok) {
        return;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("relay did not become healthy in time");
}

/**
 * Starts the real relay service as a separate process, on a free local port with a fresh
 * SQLite database in a temp folder. Run `pnpm install` in `relay/` first.
 */
export async function startRelay(): Promise<{
  url: string;
  databaseFile: string;
  stop: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), "relay-e2e-"));
  const databaseFile = join(dir, "relay.db");
  const env = {
    ...process.env,
    DATABASE_URL: `file:${databaseFile}`,
    HOST: "127.0.0.1",
    PORT: String(await freePort()),
  };
  execFileSync("pnpm", ["exec", "prisma", "db", "push", "--skip-generate"], {
    cwd: RELAY_DIR,
    env,
    stdio: "pipe",
  });
  // Run the server as a direct child (node with the tsx loader), not through a package
  // manager wrapper: a signal sent to a wrapper does not reach the server, which would
  // then outlive the test run.
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: RELAY_DIR,
    env,
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${env.PORT}`;
  await waitForHealth(url, child);

  return {
    url,
    databaseFile,
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
