import { cairo, type Account, type RpcProvider } from "starknet";
import { beforeAll, describe, expect, it } from "vitest";
import { auditPayment } from "../../src/application/audit-payment.js";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { issueReceipt } from "../../src/application/issue-receipt.js";
import { payInvoice } from "../../src/application/pay-invoice.js";

import { computeCommitment, randomBlinding } from "../../src/domain/commitment.js";
import { invoiceHash, type SignedInvoice } from "../../src/domain/invoice.js";
import type { ProofBundle } from "../../src/domain/payment.js";
import type { InvoiceTerms } from "../../src/domain/terms.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { Erc20DirectRail } from "../../src/infrastructure/erc20-direct-rail.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { StarknetKeyRegistry } from "../../src/infrastructure/starknet-key-registry.js";
import { STRK, connect, deploy, devnetAccount, mintStrk } from "./devnet.js";

const now = () => Math.floor(Date.now() / 1000);

const TERMS: InvoiceTerms = {
  description: "Consulting, November",
  reference: "PO-1042",
  lineItems: [{ description: "Design review", amount: (25n * 10n ** 18n).toString() }],
  payTo: { rail: "erc20" },
};

describe("invoice flow on a local devnet, public ERC-20 rail", () => {
  let provider: RpcProvider;
  let payee: Account;
  let payer: Account;
  let anchor: StarknetInvoiceAnchor;
  let registry: StarknetKeyRegistry;
  let payerRail: Erc20DirectRail;
  let payeeRail: Erc20DirectRail;
  let nextInvoiceId = BigInt(Date.now());

  function draft(overrides: Record<string, unknown> = {}) {
    nextInvoiceId += 1n;
    return {
      payee: payee.address,
      payer: payer.address,
      token: STRK,
      amount: 25n * 10n ** 18n,
      invoiceId: nextInvoiceId,
      issuedAt: now(),
      dueAt: now() + 30 * 86_400,
      ...overrides,
    };
  }

  const issue = (overrides: Record<string, unknown> = {}, terms: InvoiceTerms = TERMS) =>
    issueInvoice({ anchor, payee: new AccountSigner(payee) }, draft(overrides), terms);

  /** Runs the whole flow and returns the bundle an auditor would receive. */
  async function paidBundle(): Promise<ProofBundle> {
    const invoice = await issue();
    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);
    const receipt = await issueReceipt(
      { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
      invoice,
      notice,
    );
    return { invoice, notice, receipt };
  }

  beforeAll(async () => {
    provider = await connect();
    payee = devnetAccount(provider, 0);
    payer = devnetAccount(provider, 1);
    // This suite does not use the pool (see strk20-rail.test.ts); a third account stands in.
    const poolStandIn = devnetAccount(provider, 2).address;

    const anchorAddress = await deploy(provider, payee, "InvoiceAnchor", [poolStandIn]);
    const registryAddress = await deploy(provider, payee, "KeyRegistry");
    anchor = new StarknetInvoiceAnchor(provider, anchorAddress, loadArtifact("InvoiceAnchor").abi);
    registry = new StarknetKeyRegistry(provider, registryAddress, loadArtifact("KeyRegistry").abi);
    payerRail = new Erc20DirectRail(provider, anchor, payer);
    await mintStrk(payer.address, 500n * 10n ** 18n);
    payeeRail = new Erc20DirectRail(provider, anchor);
  });

  it("computes the same invoice hash as the contract", async () => {
    const { invoice } = await issue();
    const local = invoiceHash(invoice, await anchor.chainId());
    expect(BigInt(await anchor.invoiceHash(invoice))).toBe(BigInt(local));
  });

  it("accepts an invoice signed by the payee's real account", async () => {
    expect(await anchor.verifyInvoice(await issue())).toBe(true);
  });

  it("issues, pays, receipts and audits an invoice", async () => {
    const bundle = await paidBundle();

    const result = await auditPayment({ anchor }, bundle);

    expect(result).toMatchObject({ ok: true, anchor: { rail: "Direct" } });
  });

  it("survives a JSON round trip, as it would over a relay", async () => {
    const bundle = await paidBundle();
    const wire = JSON.stringify(bundle, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );

    const result = await auditPayment({ anchor }, JSON.parse(wire));

    expect(result.ok).toBe(true);
  });

  it("refuses to pay an invoice the payee did not sign", async () => {
    const real = await issue();
    const forged: SignedInvoice = {
      ...real,
      invoice: { ...real.invoice, amount: real.invoice.amount * 2n },
    };

    await expect(payInvoice({ anchor, rail: payerRail }, forged)).rejects.toThrow(
      "not signed by its payee",
    );
  });

  it("refuses to pay when the terms were swapped after signing", async () => {
    const real = await issue();
    const redirected: SignedInvoice = {
      ...real,
      terms: { ...real.terms, description: "Pay someone else instead" },
    };

    await expect(payInvoice({ anchor, rail: payerRail }, redirected)).rejects.toThrow(
      "terms do not match",
    );
  });

  it("refuses to pay an overdue invoice", async () => {
    const invoice = await issue({ issuedAt: now() - 100, dueAt: now() - 10 });

    await expect(payInvoice({ anchor, rail: payerRail }, invoice)).rejects.toThrow("past its due");
  });

  it("refuses a receipt when the notice does not open a commitment", async () => {
    const invoice = await issue();
    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);

    await expect(
      issueReceipt(
        { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
        invoice,
        { ...notice, blinding: "0x1234" },
      ),
    ).rejects.toThrow("no anchored commitment");
  });

  it("refuses a receipt when the named transaction paid a different invoice", async () => {
    const first = await issue();
    const second = await issue({ amount: 7n * 10n ** 18n });
    const firstNotice = await payInvoice({ anchor, rail: payerRail }, first);
    const secondNotice = await payInvoice({ anchor, rail: payerRail }, second);

    await expect(
      issueReceipt(
        { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
        second,
        { ...secondNotice, txHash: firstNotice.txHash },
      ),
    ).rejects.toThrow("did not deliver the invoiced amount");
  });

  it("refuses receipts when one payment anchors the commitments of two invoices", async () => {
    const chainId = await anchor.chainId();
    const invoices = [await issue(), await issue()];
    const notices = invoices.map(({ invoice }) => ({
      invoiceHash: invoiceHash(invoice, chainId),
      blinding: randomBlinding(),
      attempt: 0,
    }));
    const commitments = notices.map((n) => computeCommitment(n.invoiceHash, n.blinding, n.attempt));

    // One transfer of the invoiced amount, with both commitments anchored beside it.
    const { transaction_hash: txHash } = await payer.execute([
      {
        contractAddress: STRK,
        entrypoint: "transfer",
        calldata: [payee.address, cairo.uint256(invoices[0]!.invoice.amount)],
      },
      ...commitments.map((commitment) => anchor.anchorPaymentCall(commitment)),
    ]);
    await provider.waitForTransaction(txHash);

    for (const [index, invoice] of invoices.entries()) {
      await expect(
        issueReceipt(
          { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
          invoice,
          { ...notices[index]!, txHash },
        ),
      ).rejects.toThrow("did not deliver the invoiced amount");
    }
  });

  it("fails the audit when the invoice was altered after signing", async () => {
    const bundle = await paidBundle();
    const tampered: ProofBundle = {
      ...bundle,
      invoice: {
        ...bundle.invoice,
        invoice: { ...bundle.invoice.invoice, amount: bundle.invoice.invoice.amount + 1n },
      },
    };

    const result = await auditPayment({ anchor }, tampered);

    expect(result.ok).toBe(false);
  });

  it("fails the audit when the receipt is signed by the payer", async () => {
    const bundle = await paidBundle();
    const forgedReceipt = await issueReceipt(
      {
        anchor,
        rail: payeeRail,
        // The payer pretends to be the payee by reporting the payee's address.
        payee: {
          address: payee.address,
          sign: (data) => new AccountSigner(payer).sign(data),
        },
      },
      bundle.invoice,
      bundle.notice,
    );

    const result = await auditPayment({ anchor }, { ...bundle, receipt: forgedReceipt });

    expect(result).toEqual({ ok: false, reason: "receipt is not signed by the payee" });
  });

  it("registers a device key and reads it back", async () => {
    const deviceId = `0x${nextInvoiceId.toString(16)}`;
    await registry.registerDevice(payer, { deviceId, encPubkey: "0xabc123" });

    const devices = await registry.getActiveDevices(payer.address);

    expect(devices).toContainEqual(
      expect.objectContaining({ deviceId, encPubkey: "0xabc123", revoked: false }),
    );
    await registry.revokeDevice(payer, deviceId);
    expect(
      (await registry.getActiveDevices(payer.address)).some((d) => d.deviceId === deviceId),
    ).toBe(false);
  });
});
