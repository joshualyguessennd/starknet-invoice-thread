import { z } from "zod";
import { Address, NonZeroFelt } from "./felt.js";

/**
 * Where and how the payee wants to be paid. Part of the terms, so it is covered by the
 * payee's signature: nobody relaying the invoice can redirect the payment.
 */
export const PayTo = z.discriminatedUnion("rail", [
  /** A public ERC-20 transfer to the payee's account. Not private. */
  z.object({ rail: z.literal("erc20") }),
  /** A confidential Tongo transfer to the payee's Tongo key on a given ledger. */
  z.object({
    rail: z.literal("tongo"),
    ledger: Address,
    publicKey: z.object({ x: NonZeroFelt, y: NonZeroFelt }),
  }),
  /** A private transfer inside a STRK20 privacy pool, to the payee's account address. */
  z.object({ rail: z.literal("strk20"), pool: Address }),
]);
export type PayTo = z.infer<typeof PayTo>;

/**
 * The off-chain part of an invoice. Only its hash is in the signed `Invoice`, so the terms
 * stay between the two parties while still being bound to the signature.
 */
export const InvoiceTerms = z.object({
  description: z.string().min(1).max(2000),
  /** The payee's own reference, such as a purchase order number. */
  reference: z.string().max(200).optional(),
  lineItems: z
    .array(
      z.object({
        description: z.string().min(1).max(500),
        /** In the token's smallest unit, as a decimal string. */
        amount: z.string().regex(/^\d+$/),
      }),
    )
    .max(200)
    .default([]),
  payTo: PayTo,
});
export type InvoiceTerms = z.infer<typeof InvoiceTerms>;

/** JSON with object keys sorted at every level, so equal terms always serialise the same. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The value that goes in `Invoice.termsHash`: SHA-256 of the canonical JSON, cut to 250
 * bits so it fits in a field element.
 */
export async function termsHash(terms: InvoiceTerms): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(InvoiceTerms.parse(terms)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  return `0x${(BigInt(`0x${hex}`) >> 6n).toString(16)}`;
}
