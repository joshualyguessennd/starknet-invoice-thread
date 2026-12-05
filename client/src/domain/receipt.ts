import { typedData, type TypedData } from "starknet";
import { z } from "zod";
import { NonZeroFelt, Signature, Timestamp } from "./felt.js";
import { buildTypedData } from "./typed-data.js";

/**
 * A receipt: the off-chain statement the payee signs once it has found the payment.
 * Mirrors `domain::receipt::Receipt` in the Cairo contracts.
 */
export const Receipt = z.object({
  /** Hash of the invoice being acknowledged. */
  invoiceHash: NonZeroFelt,
  /** The commitment the payer anchored on-chain for this payment. */
  commitment: NonZeroFelt,
  /** Hash of the transaction that carried the payment. */
  txHash: NonZeroFelt,
  paidAt: Timestamp,
});
export type Receipt = z.infer<typeof Receipt>;

export const SignedReceipt = z.object({ receipt: Receipt, signature: Signature });
export type SignedReceipt = z.infer<typeof SignedReceipt>;

const RECEIPT_FIELDS = [
  { name: "invoice_hash", type: "felt" },
  { name: "commitment", type: "felt" },
  { name: "tx_hash", type: "felt" },
  { name: "paid_at", type: "timestamp" },
];

export function toCairoReceipt(receipt: Receipt) {
  return {
    invoice_hash: receipt.invoiceHash,
    commitment: receipt.commitment,
    tx_hash: receipt.txHash,
    paid_at: receipt.paidAt,
  };
}

export function receiptTypedData(receipt: Receipt, chainId: string): TypedData {
  return buildTypedData({
    chainId,
    primaryType: "Receipt",
    fields: RECEIPT_FIELDS,
    message: toCairoReceipt(receipt),
  });
}

/** The hash the payee signs. */
export function receiptHash(receipt: Receipt, chainId: string, payee: string): string {
  return typedData.getMessageHash(receiptTypedData(receipt, chainId), payee);
}
