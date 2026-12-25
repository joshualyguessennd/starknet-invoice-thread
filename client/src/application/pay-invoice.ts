import { computeCommitment, randomBlinding } from "../domain/commitment.js";
import { SignedInvoice, invoiceHash, termsMatch } from "../domain/invoice.js";
import type { PaymentNotice } from "../domain/payment.js";
import type { Clock, InvoiceAnchorReader, PaymentRail } from "./ports.js";
import { systemClock } from "./ports.js";

/**
 * The payer checks the invoice really comes from the payee, pays it where the signed terms
 * say, and anchors a blinded commitment in the same transaction. Returns the notice to
 * send to the payee.
 *
 * `attempt` is 0 for a first payment; raise it to pay the same invoice again.
 */
export async function payInvoice(
  deps: { anchor: InvoiceAnchorReader; rail: PaymentRail; clock?: Clock },
  input: unknown,
  attempt = 0,
): Promise<PaymentNotice> {
  const signed = SignedInvoice.parse(input);
  const now = (deps.clock ?? systemClock)();

  if (!(await termsMatch(signed))) {
    throw new Error("terms do not match the signed invoice");
  }
  if (!(await deps.anchor.verifyInvoice(signed))) {
    throw new Error("invoice is not signed by its payee");
  }
  if (signed.invoice.dueAt < now) {
    throw new Error("invoice is past its due date");
  }

  const hash = invoiceHash(signed.invoice, await deps.anchor.chainId());
  const blinding = randomBlinding();
  const commitment = computeCommitment(hash, blinding, attempt);
  const txHash = await deps.rail.pay(signed.invoice, signed.terms.payTo, commitment);

  return { invoiceHash: hash, blinding, attempt, txHash };
}
