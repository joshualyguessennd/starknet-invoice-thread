import type { TypedData } from "starknet";
import type { AnchorRecord } from "../domain/anchor.js";
import type { IncomeClaim, PaidInvoice, PaidInvoiceEvidence } from "../domain/income.js";
import type { Invoice, SignedInvoice } from "../domain/invoice.js";
import type { PaymentNotice } from "../domain/payment.js";
import type { SignedReceipt } from "../domain/receipt.js";
import type { PayTo } from "../domain/terms.js";

/** Signs typed data as an account. Implemented by a wallet or a local key. */
export interface TypedDataSigner {
  readonly address: string;
  sign(data: TypedData): Promise<string[]>;
}

/** Read access to the InvoiceAnchor contract. */
export interface InvoiceAnchorReader {
  chainId(): Promise<string>;
  verifyInvoice(signed: SignedInvoice): Promise<boolean>;
  verifyReceipt(signed: SignedReceipt, payee: string): Promise<boolean>;
  /** The anchor record for this invoice, blinding and attempt, or null. */
  verifyOpening(invoice: Invoice, blinding: string, attempt: number): Promise<AnchorRecord | null>;
}

/**
 * A way of moving the money and anchoring the commitment in one transaction. One
 * implementation per rail (public ERC-20, Tongo, STRK20 pool).
 */
export interface PaymentRail {
  /**
   * Pays the invoice to the destination its terms name and anchors the commitment, in one
   * transaction. Returns the transaction hash. Throws if `payTo` is for another rail.
   */
  pay(invoice: Invoice, payTo: PayTo, commitment: string): Promise<string>;
  /**
   * True when the transaction delivered the invoiced amount of the token to the payee and
   * anchored this commitment, and no other. Tying the two to one transaction is what stops
   * a payer from presenting one payment as the settlement of two invoices.
   */
  confirmReceived(invoice: Invoice, txHash: string, commitment: string): Promise<boolean>;
}

/** The payee's side of the pool, read with its viewing key. */
export interface PoolIncomeSource {
  /** The pool note bound to this payment. Throws if there is none. */
  paidInvoice(signed: SignedInvoice, notice: PaymentNotice): Promise<PaidInvoiceEvidence>;
  /** What the payee sent this payer in the pool, in this token. */
  sentTo(payer: string, token: string): Promise<bigint>;
}

/** Read access to the IncomeAttestor contract. */
export interface IncomeAttestorReader {
  /** The base block of the proof that recorded this claim hash, or null if none did. */
  claimBaseBlock(claimHash: string): Promise<number | null>;
  blockNumber(): Promise<number>;
}

/** Proves income claims and records them in the IncomeAttestor contract. */
export interface IncomeAttestor extends IncomeAttestorReader {
  /** Proves `attest` for these payments and this claim, then records the claim hash. */
  attest(invoices: PaidInvoice[], claim: IncomeClaim): Promise<string>;
}

/** Source of the current time, in Unix seconds. Injected so use cases stay testable. */
export type Clock = () => number;

export const systemClock: Clock = () => Math.floor(Date.now() / 1000);
