import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../backend");
const PYTHON = join(BACKEND_DIR, ".venv/bin/python");
// The docker-compose database in backend/. Any Postgres the tests may create databases on works.
const POSTGRES_URI =
  process.env.RELAY_TEST_POSTGRES_URI ?? "postgresql://postgres:invoice@127.0.0.1:5433/postgres";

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

function databaseUri(name: string): string {
  const uri = new URL(POSTGRES_URI);
  uri.pathname = `/${name}`;
  return uri.toString();
}

/**
 * Starts the Python relay as a separate process, on a free local port with a fresh Postgres
 * database. Needs `make venv` in `backend/` and a Postgres at RELAY_TEST_POSTGRES_URI.
 */
export async function startRelay(): Promise<{
  url: string;
  dumpDatabase: () => string;
  stop: () => Promise<void>;
}> {
  const name = `relay_e2e_${randomBytes(6).toString("hex")}`;
  const uri = databaseUri(name);
  execFileSync("psql", [POSTGRES_URI, "-qc", `CREATE DATABASE ${name}`], { stdio: "pipe" });
  execFileSync(PYTHON, ["-m", "worker.cli.migrate", uri, "migrations"], {
    cwd: BACKEND_DIR,
    stdio: "pipe",
  });
  const port = String(await freePort());
  // Run the server as a direct child, not through make: a signal sent to a wrapper does not
  // reach the server, which would then outlive the test run.
  const child = spawn(PYTHON, ["-m", "worker.app.relay"], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      SECRET_SQLALCHEMY_DATABASE_URI: uri,
      CONFIG_RELAY_HOST: "127.0.0.1",
      CONFIG_RELAY_PORT: port,
    },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  await waitForHealth(url, child);

  return {
    url,
    dumpDatabase: () => execFileSync("pg_dump", ["--data-only", uri]).toString("utf8"),
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
      execFileSync("psql", [POSTGRES_URI, "-qc", `DROP DATABASE ${name}`], { stdio: "pipe" });
    },
  };
}
