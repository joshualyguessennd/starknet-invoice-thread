/**
 * A local RPC endpoint for browser wallets, in front of the devnet.
 *
 * The privacy pool needs devnet 0.10.1, which speaks RPC spec 0.10.2. Some wallets refuse
 * an endpoint unless it reports a spec version they know (Braavos: 0.9.0 or 0.10.0). This
 * forwards everything to the devnet unchanged, except that it answers
 * `starknet_specVersion` with 0.10.0. The two versions differ only in optional fields.
 *
 * Devnet-only. Point the wallet's devnet network at http://127.0.0.1:5051.
 */
import { createServer } from "node:http";

const DEVNET = process.env.DEVNET_URL ?? "http://127.0.0.1:5050";
const PORT = Number(process.env.WALLET_RPC_PORT ?? 5051);
const REPORTED_SPEC = "0.10.0";
const MAX_BODY = 5 * 1024 * 1024;

type RpcRequest = { id?: unknown; method?: unknown };
type RpcResponse = { id?: unknown; result?: unknown };

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

/** Ids of the spec-version requests in a body, which may be one request or a batch. */
function specVersionIds(body: string): Set<unknown> {
  try {
    const parsed = JSON.parse(body) as RpcRequest | RpcRequest[];
    const requests = Array.isArray(parsed) ? parsed : [parsed];
    return new Set(
      requests.filter((r) => r?.method === "starknet_specVersion").map((r) => r.id),
    );
  } catch {
    return new Set();
  }
}

function rewrite(responseBody: string, ids: Set<unknown>): string {
  if (ids.size === 0) {
    return responseBody;
  }
  try {
    const parsed = JSON.parse(responseBody) as RpcResponse | RpcResponse[];
    for (const response of Array.isArray(parsed) ? parsed : [parsed]) {
      if (ids.has(response.id) && typeof response.result === "string") {
        response.result = REPORTED_SPEC;
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return responseBody;
  }
}

createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS).end();
    return;
  }
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) {
        res.writeHead(413, CORS).end();
        return;
      }
      chunks.push(chunk as Buffer);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const upstream = await fetch(new URL(req.url ?? "/", DEVNET), {
      method: req.method ?? "POST",
      headers: { "content-type": "application/json" },
      ...(req.method === "POST" ? { body } : {}),
    });
    const text = rewrite(await upstream.text(), specVersionIds(body));
    res
      .writeHead(upstream.status, {
        ...CORS,
        "content-type": upstream.headers.get("content-type") ?? "application/json",
      })
      .end(text);
  } catch (cause) {
    res.writeHead(502, CORS).end(JSON.stringify({ error: `devnet unreachable: ${String(cause)}` }));
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Wallet RPC on http://127.0.0.1:${PORT} -> ${DEVNET} (reports spec ${REPORTED_SPEC})`);
});
