import { sameFelt } from "../domain/felt.js";
import { Invoice, invoiceTypedData, type SignedInvoice } from "../domain/invoice.js";
import { InvoiceTerms, termsHash } from "../domain/terms.js";
import type { InvoiceAnchorReader, TypedDataSigner } from "./ports.js";

/**
 * The payee validates and signs an invoice. `draft` holds the invoice fields without
 * `termsHash`, which is computed from `terms`. Nothing goes on-chain.
 */
export async function issueInvoice(
  deps: { anchor: InvoiceAnchorReader; payee: TypedDataSigner },
  draft: Record<string, unknown>,
  termsInput: unknown,
): Promise<SignedInvoice> {
  const terms = InvoiceTerms.parse(termsInput);
  const invoice = Invoice.parse({ ...draft, termsHash: await termsHash(terms) });
  if (!sameFelt(invoice.payee, deps.payee.address)) {
    throw new Error("only the payee can issue an invoice");
  }
  const chainId = await deps.anchor.chainId();
  const signature = await deps.payee.sign(invoiceTypedData(invoice, chainId));
  return { invoice, terms, signature };
}
