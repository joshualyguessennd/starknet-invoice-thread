import { ec, encode, hash, shortString } from "starknet";
import type { toCairoInvoice } from "./invoice.js";

/**
 * What a payee claims about its income in the pool. Mirrors `domain::income::IncomeClaim`.
 * The chain only ever sees its hash; the payee hands the claim itself to whoever checks it.
 */
export type IncomeClaim = {
  payee: string;
  token: string;
  /** Unix seconds, inclusive, compared with each payment's anchoring time. */
  periodStart: number;
  periodEnd: number;
  /** Net income is at least this. */
  threshold: bigint;
  /** Payers whose net income from them is above zero. */
  payerCount: number;
  /** The largest payer's share of the net income, in basis points, rounded down. */
  maxPayerShareBps: number;
  /** Random and non-zero, so the hash of a guessed claim can't be checked against the chain. */
  salt: string;
};

const INCOME_CLAIM_TAG = shortString.encodeShortString("InvoiceThread.income.v1");
export const BPS = 10_000;

/** Must match `IncomeClaim::hash` in the Cairo contracts. */
export function incomeClaimHash(claim: IncomeClaim): string {
  return hash.computePoseidonHashOnElements([
    INCOME_CLAIM_TAG,
    claim.payee,
    claim.token,
    claim.periodStart,
    claim.periodEnd,
    claim.threshold,
    claim.payerCount,
    claim.maxPayerShareBps,
    claim.salt,
  ]);
}

/** The claim in the field names and encoding the contracts use. */
export function toCairoIncomeClaim(claim: IncomeClaim) {
  return {
    payee: claim.payee,
    token: claim.token,
    period_start: claim.periodStart,
    period_end: claim.periodEnd,
    threshold: claim.threshold.toString(),
    payer_count: claim.payerCount,
    max_payer_share_bps: claim.maxPayerShareBps,
    salt: claim.salt,
  };
}

/** Totals the attestor derives from net income per payer, computed as it does. */
export function summarizeIncome(netByPayer: bigint[]): {
  total: bigint;
  payerCount: number;
  maxPayerShareBps: number;
} {
  const counted = netByPayer.filter((net) => net > 0n);
  const total = counted.reduce((sum, net) => sum + net, 0n);
  const largest = counted.reduce((max, net) => (net > max ? net : max), 0n);
  return {
    total,
    payerCount: counted.length,
    maxPayerShareBps: total === 0n ? 0 : Number((largest * BigInt(BPS)) / total),
  };
}

/** A fresh random non-zero salt for a claim. */
export function randomClaimSalt(): string {
  return encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));
}

/** A paid invoice as `IncomeAttestor.attest` takes it. Mirrors `domain::income::PaidInvoice`. */
export type PaidInvoice = {
  invoice: ReturnType<typeof toCairoInvoice>;
  blinding: string;
  attempt: number;
  channel_index: number;
  note_index: number;
};

/** A paid invoice, with who paid it and what the pool note bound to it holds. */
export type PaidInvoiceEvidence = { input: PaidInvoice; payer: string; amount: bigint };
