import { describe, expect, it } from "vitest";
import { computeCommitment, randomBlinding } from "../../src/domain/commitment.js";
import { Invoice, invoiceHash } from "../../src/domain/invoice.js";

const CHAIN = "0x534e5f5345504f4c4941"; // SN_SEPOLIA

const valid = {
  payee: "0xa",
  payer: "0xb",
  token: "0xc",
  amount: "1000",
  invoiceId: "0x1",
  issuedAt: 100,
  dueAt: 200,
  termsHash: "0x1234",
};

describe("Invoice", () => {
  it("parses a valid invoice and normalises its fields", () => {
    const invoice = Invoice.parse({ ...valid, payee: "0x000A" });
    expect(invoice.payee).toBe("0xa");
    expect(invoice.amount).toBe(1000n);
  });

  it.each([
    ["zero amount", { amount: 0 }],
    ["payer equal to payee", { payer: "0xa" }],
    ["due before issue", { dueAt: 50 }],
    ["zero invoice id", { invoiceId: 0 }],
    ["zero token", { token: "0x0" }],
    ["amount above u128", { amount: 2n ** 128n }],
    ["a value that is not a felt", { termsHash: "hello" }],
  ])("rejects %s", (_label, override) => {
    expect(Invoice.safeParse({ ...valid, ...override }).success).toBe(false);
  });

  it("matches the hash the Cairo contract produced for the same invoice", () => {
    // Recorded from InvoiceAnchor.invoice_hash on devnet, with the version-1 domain.
    expect(invoiceHash(Invoice.parse(valid), CHAIN)).toBe(
      "0x3dda010ee8ad2a5bf4f31b82b73302a7430abe14089ddce1c29f15a1b309864",
    );
  });

  it("changes the hash when any field or the chain changes", () => {
    const base = invoiceHash(Invoice.parse(valid), CHAIN);
    expect(invoiceHash(Invoice.parse({ ...valid, amount: "1001" }), CHAIN)).not.toBe(base);
    expect(invoiceHash(Invoice.parse({ ...valid, termsHash: "0x1" }), CHAIN)).not.toBe(base);
    expect(invoiceHash(Invoice.parse(valid), "0x534e5f4d41494e")).not.toBe(base);
  });
});

describe("commitment", () => {
  it("is deterministic and depends on every input", () => {
    const base = computeCommitment("0x1", "0x2", 0);
    expect(computeCommitment("0x1", "0x2", 0)).toBe(base);
    expect(computeCommitment("0x9", "0x2", 0)).not.toBe(base);
    expect(computeCommitment("0x1", "0x9", 0)).not.toBe(base);
    expect(computeCommitment("0x1", "0x2", 1)).not.toBe(base);
  });

  it("rejects a zero blinding", () => {
    expect(() => computeCommitment("0x1", "0x0", 0)).toThrow("blinding");
  });

  it("generates distinct non-zero blindings", () => {
    const a = randomBlinding();
    const b = randomBlinding();
    expect(BigInt(a)).not.toBe(0n);
    expect(a).not.toBe(b);
  });
});
