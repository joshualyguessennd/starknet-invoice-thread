import { typedData, type TypedData } from "starknet";
import { z } from "zod";
import { Address, Felt, NonZeroFelt, Signature, Timestamp, U128, sameFelt } from "./felt.js";
import { InvoiceTerms, termsHash } from "./terms.js";
import { buildTypedData } from "./typed-data.js";

/**
 * An invoice: the off-chain document the payee signs. Mirrors `domain::invoice::Invoice`
 * in the Cairo contracts, with the same validity rules.
 */
export const Invoice = z
  .object({
    /** Account that issues the invoice, signs it and is paid. */
    payee: Address,
    /** Account expected to pay. */
    payer: Address,
    /** ERC-20 the invoice is denominated in. */
    token: Address,
    /** Amount due, in the token's smallest unit. */
    amount: U128.refine((v) => v > 0n, "amount must be positive"),
    /** Payee-chosen unique id. */
    invoiceId: NonZeroFelt,
    issuedAt: Timestamp,
    dueAt: Timestamp,
    /** Hash of the off-chain terms (line items, references, notes). */
    termsHash: Felt,
  })
  .refine((i) => BigInt(i.payee) !== BigInt(i.payer), "payee and payer must differ")
  .refine((i) => i.dueAt >= i.issuedAt, "due date is before issue date");
export type Invoice = z.infer<typeof Invoice>;

/** An invoice as it travels between the parties: signed fields, full terms, signature. */
export const SignedInvoice = z.object({
  invoice: Invoice,
  terms: InvoiceTerms,
  signature: Signature,
});
export type SignedInvoice = z.infer<typeof SignedInvoice>;

/** True when the terms are the ones the signed invoice commits to. */
export async function termsMatch(signed: SignedInvoice): Promise<boolean> {
  return sameFelt(await termsHash(signed.terms), signed.invoice.termsHash);
}

const INVOICE_FIELDS = [
  { name: "payee", type: "ContractAddress" },
  { name: "payer", type: "ContractAddress" },
  { name: "token", type: "ContractAddress" },
  { name: "amount", type: "u128" },
  { name: "invoice_id", type: "felt" },
  { name: "issued_at", type: "timestamp" },
  { name: "due_at", type: "timestamp" },
  { name: "terms_hash", type: "felt" },
];

/** The invoice in the field names and encoding the contracts use. */
export function toCairoInvoice(invoice: Invoice) {
  return {
    payee: invoice.payee,
    payer: invoice.payer,
    token: invoice.token,
    amount: invoice.amount.toString(),
    invoice_id: invoice.invoiceId,
    issued_at: invoice.issuedAt,
    due_at: invoice.dueAt,
    terms_hash: invoice.termsHash,
  };
}

export function invoiceTypedData(invoice: Invoice, chainId: string): TypedData {
  return buildTypedData({
    chainId,
    primaryType: "Invoice",
    fields: INVOICE_FIELDS,
    message: toCairoInvoice(invoice),
  });
}

/** The hash the payee signs. Also the invoice's identity everywhere else. */
export function invoiceHash(invoice: Invoice, chainId: string): string {
  return typedData.getMessageHash(invoiceTypedData(invoice, chainId), invoice.payee);
}
