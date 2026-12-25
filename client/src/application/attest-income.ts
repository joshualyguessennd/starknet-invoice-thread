import { sameFelt } from "../domain/felt.js";
import { randomClaimSalt, summarizeIncome, type IncomeClaim } from "../domain/income.js";
import type { SignedInvoice } from "../domain/invoice.js";
import type { PaymentNotice } from "../domain/payment.js";
import type { IncomeAttestor, PoolIncomeSource } from "./ports.js";

export type AttestIncomeRequest = {
  payee: string;
  token: string;
  periodStart: number;
  periodEnd: number;
  threshold: bigint;
  /** The paid invoices to count, each with the notice its payer sent. */
  paid: { signed: SignedInvoice; notice: PaymentNotice }[];
};

/**
 * The payee proves its net income from these payments is at least the threshold, and records
 * the claim. Returns the claim, which the payee gives to whoever is to check it.
 */
export async function attestIncome(
  deps: { pool: PoolIncomeSource; attestor: IncomeAttestor },
  request: AttestIncomeRequest,
): Promise<{ claim: IncomeClaim; txHash: string }> {
  const evidence = [];
  for (const { signed, notice } of request.paid) {
    evidence.push(await deps.pool.paidInvoice(signed, notice));
  }
  if (evidence.some(({ input }) => !sameFelt(input.invoice.token, request.token))) {
    throw new Error("an invoice is in another token");
  }
  const received = new Map<bigint, bigint>();
  for (const { payer, amount } of evidence) {
    received.set(BigInt(payer), (received.get(BigInt(payer)) ?? 0n) + amount);
  }
  const netByPayer: bigint[] = [];
  for (const [payer, amount] of received) {
    const sent = await deps.pool.sentTo(`0x${payer.toString(16)}`, request.token);
    netByPayer.push(amount - sent);
  }
  const summary = summarizeIncome(netByPayer);
  if (summary.total < request.threshold) {
    throw new Error("net income is below the threshold");
  }
  const claim: IncomeClaim = {
    payee: request.payee,
    token: request.token,
    periodStart: request.periodStart,
    periodEnd: request.periodEnd,
    threshold: request.threshold,
    payerCount: summary.payerCount,
    maxPayerShareBps: summary.maxPayerShareBps,
    salt: randomClaimSalt(),
  };
  const txHash = await deps.attestor.attest(
    evidence.map(({ input }) => input),
    claim,
  );
  return { claim, txHash };
}
