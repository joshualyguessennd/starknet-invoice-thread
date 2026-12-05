import { z } from "zod";
import { ConversationSecret } from "./conversation.js";
import { Address } from "./felt.js";
import { SignedInvoice } from "./invoice.js";
import { PaymentNotice } from "./payment.js";
import { SignedReceipt } from "./receipt.js";

/**
 * The messages two parties exchange. Typed documents only: there is no free-form chat.
 */
export const ThreadMessage = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invoice"), invoice: SignedInvoice }),
  z.object({ kind: z.literal("payment-notice"), notice: PaymentNotice }),
  z.object({ kind: z.literal("receipt"), receipt: SignedReceipt }),
]);
export type ThreadMessage = z.infer<typeof ThreadMessage>;

/** What travels inside a conversation: one message and when it was sent. */
export const Letter = z.object({
  v: z.literal(1),
  sentAt: z.number().int().nonnegative(),
  message: ThreadMessage,
});
export type Letter = z.infer<typeof Letter>;

/**
 * The only thing sent to an account's public inbox: an invitation to a conversation.
 *
 * `from` is the sender's account as claimed by the sender. It is not proof. A stranger can
 * open a conversation under any name; what they cannot do is forge the signed documents
 * exchanged in it, or a payment on-chain.
 */
export const Hello = z.object({
  v: z.literal(1),
  kind: z.literal("hello"),
  from: Address,
  sentAt: z.number().int().nonnegative(),
  secret: ConversationSecret,
});
export type Hello = z.infer<typeof Hello>;

function encode(value: unknown): Uint8Array {
  const json = JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v));
  return new TextEncoder().encode(json);
}

function decode<T>(schema: z.ZodType<T>, bytes: Uint8Array): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const encodeLetter = (letter: Letter): Uint8Array => encode(letter);
export const encodeHello = (hello: Hello): Uint8Array => encode(hello);

/** Parses and validates a decrypted letter. Returns null for anything malformed. */
export const decodeLetter = (bytes: Uint8Array): Letter | null => decode(Letter, bytes);
export const decodeHello = (bytes: Uint8Array): Hello | null => decode(Hello, bytes);

/**
 * The relay topic an account's inbox lives on. Derived from the address, so the relay can
 * tell which account a first-contact invitation is for. Everything after that invitation
 * goes to conversation topics, which the relay cannot link to anyone.
 */
export async function inboxTopic(address: string): Promise<string> {
  const data = new TextEncoder().encode(`InvoiceThread.inbox.v1|${Address.parse(address)}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
