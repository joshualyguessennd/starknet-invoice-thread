import { computeCommitment } from "../domain/commitment.js";
import { sameFelt } from "../domain/felt.js";
import { SignedInvoice, invoiceHash } from "../domain/invoice.js";
import { PaymentNotice } from "../domain/payment.js";
import { receiptTypedData, type Receipt, type SignedReceipt } from "../domain/receipt.js";
import type { InvoiceAnchorReader, PaymentRail, TypedDataSigner } from "./ports.js";

/**
 * The payee checks a payment notice against the chain and, if the money arrived and the
 * commitment opens, signs a receipt. Throws instead of signing when anything is off.
 */
export async function issueReceipt(
  deps: { anchor: InvoiceAnchorReader; rail: PaymentRail; payee: TypedDataSigner },
  invoiceInput: unknown,
  noticeInput: unknown,
): Promise<SignedReceipt> {
  const { invoice } = SignedInvoice.parse(invoiceInput);
  const notice = PaymentNotice.parse(noticeInput);
  if (!sameFelt(invoice.payee, deps.payee.address)) {
    throw new Error("only the payee can issue a receipt");
  }

  const chainId = await deps.anchor.chainId();
  const hash = invoiceHash(invoice, chainId);
  if (!sameFelt(hash, notice.invoiceHash)) {
    throw new Error("payment notice is for a different invoice");
  }

  const record = await deps.anchor.verifyOpening(invoice, notice.blinding, notice.attempt);
  if (record === null) {
    throw new Error("no anchored commitment matches this notice");
  }
  const commitment = computeCommitment(hash, notice.blinding, notice.attempt);
  if (!(await deps.rail.confirmReceived(invoice, notice.txHash, commitment))) {
    throw new Error("the transaction did not deliver the invoiced amount");
  }

  const receipt: Receipt = {
    invoiceHash: hash,
    commitment,
    txHash: notice.txHash,
    paidAt: record.anchoredAt,
  };
  const signature = await deps.payee.sign(receiptTypedData(receipt, chainId));
  return { receipt, signature };
}
