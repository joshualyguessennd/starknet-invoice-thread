import { z } from "zod";
import {
  Base64Url,
  bytes,
  fromBase64Url,
  pad,
  randomBytes,
  toBase64Url,
  unpad,
  type Bytes,
} from "./envelope.js";
import { Address } from "./felt.js";

/**
 * Conversations: how two parties keep talking without the relay learning who they are.
 *
 * A conversation starts from one random 256-bit secret, delivered once inside a sealed
 * envelope to the peer's inbox. From it each direction gets a key chain:
 *
 *   chain[0]   = HMAC(secret, "chain | sender | receiver")
 *   topic[n]   = HMAC(chain[n], "topic")      where message n is posted
 *   key[n]     = HMAC(chain[n], "message")    what encrypts message n
 *   chain[n+1] = HMAC(chain[n], "next")
 *
 * What this gives:
 * - Every message goes to a fresh topic that looks random, so the relay cannot tell who it
 *   is for or link two messages of the same conversation.
 * - Envelopes carry no device ids or public keys, only a nonce and ciphertext.
 * - Forward secrecy: once a chain key has been stepped and discarded, a later compromise
 *   of the device cannot decrypt earlier messages.
 * - Only the two holders of the secret can produce a valid message.
 *
 * What it does not give: recovery after a compromise. Someone who copies the current chain
 * keys can read on, until the conversation is restarted with a new secret.
 */
const HEX_64 = z.string().regex(/^[0-9a-f]{64}$/);

/** One direction's position in its key chain. */
export const ChainState = z.object({ key: HEX_64, index: z.number().int().nonnegative() });
export type ChainState = z.infer<typeof ChainState>;

export const ConversationSecret = HEX_64;

export const ChainEnvelope = z.object({
  v: z.literal(2),
  nonce: Base64Url,
  ciphertext: Base64Url,
});
export type ChainEnvelope = z.infer<typeof ChainEnvelope>;

const utf8 = new TextEncoder();

function toHex(value: Uint8Array): string {
  return Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Bytes {
  const out = bytes(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function hmac(key: Bytes, label: string): Promise<Bytes> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, utf8.encode(label))) as Bytes;
}

export function newConversationSecret(): string {
  return toHex(randomBytes(32));
}

/** A stable public-safe identifier for a conversation, derived from its secret. */
export async function conversationId(secret: string): Promise<string> {
  return toHex(await hmac(fromHex(ConversationSecret.parse(secret)), "InvoiceThread.id.v1"));
}

/** The two chains of a conversation, from one party's point of view. */
export async function initialChains(
  secret: string,
  self: string,
  peer: string,
): Promise<{ send: ChainState; receive: ChainState }> {
  const root = fromHex(ConversationSecret.parse(secret));
  const me = Address.parse(self);
  const them = Address.parse(peer);
  const chain = async (sender: string, receiver: string): Promise<ChainState> => ({
    key: toHex(await hmac(root, `InvoiceThread.chain.v1|${sender}|${receiver}`)),
    index: 0,
  });
  return { send: await chain(me, them), receive: await chain(them, me) };
}

/** The relay topic the message at this chain position is posted to. */
export async function chainTopic(chain: ChainState): Promise<string> {
  return toHex(await hmac(fromHex(chain.key), "topic"));
}

/** The next chain position. The caller must discard the old one to keep forward secrecy. */
export async function advance(chain: ChainState): Promise<ChainState> {
  return { key: toHex(await hmac(fromHex(chain.key), "next")), index: chain.index + 1 };
}

async function messageKey(chain: ChainState, usage: KeyUsage): Promise<CryptoKey> {
  const raw = await hmac(fromHex(chain.key), "message");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);
}

/** Encrypts the message for this chain position. Returns where to post it and what. */
export async function sealOnChain(
  chain: ChainState,
  message: Uint8Array,
): Promise<{ topic: string; envelope: ChainEnvelope }> {
  const topic = await chainTopic(chain);
  const nonce = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: utf8.encode(topic) },
    await messageKey(chain, "encrypt"),
    pad(message),
  );
  return {
    topic,
    envelope: {
      v: 2,
      nonce: toBase64Url(nonce),
      ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    },
  };
}

/** Decrypts an envelope found on this chain position's topic. Null if it does not open. */
export async function openOnChain(chain: ChainState, input: unknown): Promise<Uint8Array | null> {
  const parsed = ChainEnvelope.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  try {
    const padded = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64Url(parsed.data.nonce),
        additionalData: utf8.encode(await chainTopic(chain)),
      },
      await messageKey(chain, "decrypt"),
      fromBase64Url(parsed.data.ciphertext),
    );
    return unpad(new Uint8Array(padded));
  } catch {
    return null;
  }
}
