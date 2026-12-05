import { z } from "zod";
import type { Relay } from "../application/mailbox.js";

const FetchResponse = z.object({
  envelopes: z.array(z.object({ cursor: z.string(), envelope: z.unknown() })),
});

/** Talks to a relay service over HTTP. */
export class HttpRelay implements Relay {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    /** How long the relay should keep each envelope, in seconds. */
    private readonly ttlSeconds = 7 * 86_400,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async post(topic: string, envelope: unknown): Promise<void> {
    const response = await fetch(`${this.baseUrl}/v1/topics/${topic}/envelopes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope, ttlSeconds: this.ttlSeconds }),
    });
    if (!response.ok) {
      throw new Error(`relay refused the envelope: ${response.status} ${await response.text()}`);
    }
  }

  async fetch(topic: string, after?: string): Promise<{ cursor: string; envelope: unknown }[]> {
    const url = new URL(`${this.baseUrl}/v1/topics/${topic}/envelopes`);
    if (after !== undefined) {
      url.searchParams.set("after", after);
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`relay fetch failed: ${response.status} ${await response.text()}`);
    }
    return FetchResponse.parse(await response.json()).envelopes.map(({ cursor, envelope }) => ({
      cursor,
      envelope,
    }));
  }
}
