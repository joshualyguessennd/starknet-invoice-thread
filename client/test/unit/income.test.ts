import { describe, expect, it } from "vitest";
import { attestIncome } from "../../src/application/attest-income.js";
import type { IncomeAttestor, PoolIncomeSource } from "../../src/application/ports.js";
import { verifyIncome, type IncomeRequirement } from "../../src/application/verify-income.js";
import {
  incomeClaimHash,
  summarizeIncome,
  type IncomeClaim,
  type PaidInvoice,
  type PaidInvoiceEvidence,
} from "../../src/domain/income.js";
import type { SignedInvoice } from "../../src/domain/invoice.js";
import type { PaymentNotice } from "../../src/domain/payment.js";

const PAYEE = "0xa";
const TOKEN = "0x7";

describe("summarizeIncome", () => {
  it("counts only payers with net income and rounds the share down", () => {
    expect(summarizeIncome([2n, 1n, 0n, -5n])).toEqual({
      total: 3n,
      payerCount: 2,
      maxPayerShareBps: 6666,
    });
  });

  it("is zero with no net income", () => {
    expect(summarizeIncome([0n, -1n])).toEqual({ total: 0n, payerCount: 0, maxPayerShareBps: 0 });
  });
});

describe("incomeClaimHash", () => {
  const claim: IncomeClaim = {
    payee: PAYEE,
    token: TOKEN,
    periodStart: 100,
    periodEnd: 200,
    threshold: 10n,
    payerCount: 1,
    maxPayerShareBps: 10_000,
    salt: "0x5",
  };

  it("changes with every field", () => {
    const changed: IncomeClaim[] = [
      { ...claim, payee: "0xb" },
      { ...claim, token: "0x8" },
      { ...claim, periodStart: 101 },
      { ...claim, periodEnd: 201 },
      { ...claim, threshold: 11n },
      { ...claim, payerCount: 2 },
      { ...claim, maxPayerShareBps: 9_999 },
      { ...claim, salt: "0x6" },
    ];
    const hashes = new Set([claim, ...changed].map(incomeClaimHash));
    expect(hashes.size).toBe(changed.length + 1);
  });
});

/** A paid invoice the fake pool knows, keyed by the invoice hash in its notice. */
function payment(invoiceHash: string, payer: string, amount: bigint, token = TOKEN) {
  const signed = { invoice: { payee: PAYEE, payer, token } } as unknown as SignedInvoice;
  const notice = { invoiceHash, blinding: "0x1", attempt: 0, txHash: "0x1" } as PaymentNotice;
  const evidence: PaidInvoiceEvidence = {
    input: { invoice: { token } } as unknown as PaidInvoice,
    payer,
    amount,
  };
  return { signed, notice, evidence };
}

function fakePool(
  payments: ReturnType<typeof payment>[],
  sent: Record<string, bigint> = {},
): PoolIncomeSource {
  return {
    paidInvoice: async (_signed, notice) =>
      payments.find((p) => p.notice.invoiceHash === notice.invoiceHash)!.evidence,
    sentTo: async (payer) => sent[payer] ?? 0n,
  };
}

function fakeAttestor() {
  const attested: { invoices: PaidInvoice[]; claim: IncomeClaim }[] = [];
  const attestor: IncomeAttestor = {
    attest: async (invoices, claim) => {
      attested.push({ invoices, claim });
      return "0x99";
    },
    claimBaseBlock: async () => null,
    blockNumber: async () => 0,
  };
  return { attestor, attested };
}

describe("attestIncome", () => {
  const request = { payee: PAYEE, token: TOKEN, periodStart: 100, periodEnd: 200 };

  it("claims the net income, payers and largest share the attestor will compute", async () => {
    const payments = [
      payment("0x1", "0xb", 5n),
      payment("0x2", "0xb", 3n),
      payment("0x3", "0xc", 4n),
    ];
    const { attestor, attested } = fakeAttestor();
    const { claim, txHash } = await attestIncome(
      { pool: fakePool(payments, { "0xb": 2n }), attestor },
      { ...request, threshold: 10n, paid: payments },
    );
    // 0xb: 8 - 2 = 6, 0xc: 4.
    expect(claim).toMatchObject({ threshold: 10n, payerCount: 2, maxPayerShareBps: 6000 });
    expect(BigInt(claim.salt)).not.toBe(0n);
    expect(txHash).toBe("0x99");
    expect(attested).toHaveLength(1);
    expect(attested[0]!.invoices).toEqual(payments.map((p) => p.evidence.input));
    expect(attested[0]!.claim).toBe(claim);
  });

  it("refuses a threshold above the net income without proving", async () => {
    const payments = [payment("0x1", "0xb", 5n)];
    const { attestor, attested } = fakeAttestor();
    await expect(
      attestIncome(
        { pool: fakePool(payments, { "0xb": 1n }), attestor },
        { ...request, threshold: 5n, paid: payments },
      ),
    ).rejects.toThrow("net income is below the threshold");
    expect(attested).toHaveLength(0);
  });

  it("refuses an invoice in another token", async () => {
    const payments = [payment("0x1", "0xb", 5n, "0x8")];
    const { attestor } = fakeAttestor();
    await expect(
      attestIncome(
        { pool: fakePool(payments), attestor },
        { ...request, threshold: 1n, paid: payments },
      ),
    ).rejects.toThrow("another token");
  });
});

describe("verifyIncome", () => {
  const claim: IncomeClaim = {
    payee: PAYEE,
    token: TOKEN,
    periodStart: 100,
    periodEnd: 200,
    threshold: 1_000n,
    payerCount: 3,
    maxPayerShareBps: 5_000,
    salt: "0x5",
  };
  const requirement: IncomeRequirement = {
    payee: PAYEE,
    token: TOKEN,
    periodStart: 50,
    periodEnd: 250,
    minimum: 1_000n,
    maxPayerShareBps: 5_000,
    maxAgeBlocks: 100,
  };
  const recorded = {
    claimBaseBlock: async (hash: string) => (hash === incomeClaimHash(claim) ? 400 : null),
    blockNumber: async () => 500,
  };

  it("accepts a recorded claim that meets the requirement", async () => {
    await expect(verifyIncome(recorded, claim, requirement)).resolves.toBe(true);
  });

  it.each([
    ["another payee", { payee: "0xb" }],
    ["another token", { token: "0x8" }],
    ["a period starting earlier", { periodStart: 49 }],
    ["a period ending later", { periodEnd: 251 }],
    ["a lower threshold", { threshold: 999n }],
    ["a larger payer share", { maxPayerShareBps: 5_001 }],
  ])("refuses a claim with %s", async (_, change) => {
    const changed = { ...claim, ...change };
    const all = { claimBaseBlock: async () => 400, blockNumber: async () => 500 };
    await expect(verifyIncome(all, changed, requirement)).resolves.toBe(false);
  });

  it("refuses a claim no proof recorded", async () => {
    await expect(verifyIncome(recorded, { ...claim, salt: "0x6" }, requirement)).resolves.toBe(
      false,
    );
  });

  it("refuses a proof older than the requirement allows", async () => {
    await expect(
      verifyIncome({ ...recorded, blockNumber: async () => 501 }, claim, requirement),
    ).resolves.toBe(false);
  });
});
