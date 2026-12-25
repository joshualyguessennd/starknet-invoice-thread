import type { AnchorRecord } from "../domain/anchor.js";
import { computeCommitment } from "../domain/commitment.js";
import { sameFelt } from "../domain/felt.js";
import { invoiceHash, termsMatch } from "../domain/invoice.js";
import { ProofBundle } from "../domain/payment.js";
import type { InvoiceAnchorReader } from "./ports.js";

export type AuditResult =
  | { ok: true; anchor: AnchorRecord }
  | { ok: false; reason: string };

/**
 * What an accountant or auditor runs on a proof bundle. Needs only read access to the
 * chain: no keys, and no trust in whoever handed over the bundle.
 */
export async function auditPayment(
  deps: { anchor: InvoiceAnchorReader },
  input: unknown,
): Promise<AuditResult> {
  const parsed = ProofBundle.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: `malformed bundle: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  }
  const { invoice: signedInvoice, notice, receipt: signedReceipt } = parsed.data;
  const { invoice } = signedInvoice;
  const { receipt } = signedReceipt;

  const hash = invoiceHash(invoice, await deps.anchor.chainId());
  const commitment = computeCommitment(hash, notice.blinding, notice.attempt);

  if (!sameFelt(notice.invoiceHash, hash) || !sameFelt(receipt.invoiceHash, hash)) {
    return { ok: false, reason: "notice or receipt refers to a different invoice" };
  }
  if (!sameFelt(receipt.commitment, commitment)) {
    return { ok: false, reason: "receipt acknowledges a different commitment" };
  }
  if (!sameFelt(receipt.txHash, notice.txHash)) {
    return { ok: false, reason: "receipt and notice name different transactions" };
  }
  if (!(await termsMatch(signedInvoice))) {
    return { ok: false, reason: "terms do not match the signed invoice" };
  }
  if (!(await deps.anchor.verifyInvoice(signedInvoice))) {
    return { ok: false, reason: "invoice is not signed by its payee" };
  }
  if (!(await deps.anchor.verifyReceipt(signedReceipt, invoice.payee))) {
    return { ok: false, reason: "receipt is not signed by the payee" };
  }
  const anchor = await deps.anchor.verifyOpening(invoice, notice.blinding, notice.attempt);
  if (anchor === null) {
    return { ok: false, reason: "no anchored commitment matches" };
  }
  return { ok: true, anchor };
}
