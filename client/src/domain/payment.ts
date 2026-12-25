import { z } from "zod";
import { NonZeroFelt } from "./felt.js";
import { SignedInvoice } from "./invoice.js";
import { SignedReceipt } from "./receipt.js";

/**
 * What the payer sends the payee after paying: enough to find the payment and open the
 * commitment. Private between the two parties.
 */
export const PaymentNotice = z.object({
  invoiceHash: NonZeroFelt,
  /** The payer's secret for this payment. Reveals nothing until shared. */
  blinding: NonZeroFelt,
  attempt: z.number().int().nonnegative(),
  txHash: NonZeroFelt,
});
export type PaymentNotice = z.infer<typeof PaymentNotice>;

/**
 * Everything a third party needs to check, without trusting either side, that a specific
 * invoice was issued by the payee, paid, and acknowledged.
 */
export const ProofBundle = z.object({
  invoice: SignedInvoice,
  notice: PaymentNotice,
  receipt: SignedReceipt,
});
export type ProofBundle = z.infer<typeof ProofBundle>;
