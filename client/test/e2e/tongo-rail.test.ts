import { ec, encode, type Account, type RpcProvider } from "starknet";
import { beforeAll, describe, expect, it } from "vitest";
import { auditPayment } from "../../src/application/audit-payment.js";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { issueReceipt } from "../../src/application/issue-receipt.js";
import { payInvoice } from "../../src/application/pay-invoice.js";
import type { InvoiceTerms } from "../../src/domain/terms.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { TongoRail } from "../../src/infrastructure/tongo-rail.js";
import {
  DEVNET_URL,
  STRK,
  TONGO_RATE,
  connect,
  deploy,
  deployTongoLedger,
  devnetAccount,
  mintStrk,
} from "./devnet.js";

const now = () => Math.floor(Date.now() / 1000);
const randomKey = () => encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));

/** 25 STRK, which is 25,000 Tongo units at the test ledger's rate. */
const AMOUNT = 25n * 10n ** 18n;

describe("invoice flow on a local devnet, confidential Tongo rail", () => {
  let provider: RpcProvider;
  let payee: Account;
  let payer: Account;
  let anchor: StarknetInvoiceAnchor;
  let payerRail: TongoRail;
  let payeeRail: TongoRail;
  let nextInvoiceId = BigInt(Date.now());

  function terms(): InvoiceTerms {
    return { description: "Consulting, November", lineItems: [], payTo: payeeRail.payTo() };
  }

  function draft(overrides: Record<string, unknown> = {}) {
    nextInvoiceId += 1n;
    return {
      payee: payee.address,
      payer: payer.address,
      token: STRK,
      amount: AMOUNT,
      invoiceId: nextInvoiceId,
      issuedAt: now(),
      dueAt: now() + 30 * 86_400,
      ...overrides,
    };
  }

  beforeAll(async () => {
    provider = await connect();
    payee = devnetAccount(provider, 0);
    payer = devnetAccount(provider, 1);

    const anchorAddress = await deploy(provider, payee, "InvoiceAnchor", [
      devnetAccount(provider, 2).address,
    ]);
    anchor = new StarknetInvoiceAnchor(provider, anchorAddress, loadArtifact("InvoiceAnchor").abi);
    const ledger = await deployTongoLedger(provider, payee);

    const shared = { provider, nodeUrl: DEVNET_URL, anchor, ledger };
    payerRail = new TongoRail({ ...shared, tongoPrivateKey: randomKey(), account: payer });
    payeeRail = new TongoRail({ ...shared, tongoPrivateKey: randomKey() });

    await mintStrk(payer.address, 500n * 10n ** 18n);
    // Funding is the one public step: the deposit amount is visible on-chain.
    await payerRail.fund(100n * 10n ** 18n);
  });

  it("starts with the funded balance", async () => {
    expect(await payerRail.balance()).toBe((100n * 10n ** 18n) / TONGO_RATE);
  });

  it("issues, pays confidentially, receipts and audits an invoice", async () => {
    const before = await payerRail.balance();
    const invoice = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft(),
      terms(),
    );

    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);
    const receipt = await issueReceipt(
      { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
      invoice,
      notice,
    );
    const result = await auditPayment({ anchor }, { invoice, notice, receipt });

    expect(result).toMatchObject({ ok: true, anchor: { rail: "Direct" } });
    expect(await payerRail.balance()).toBe(before - AMOUNT / TONGO_RATE);
  });

  it("keeps the amount out of the payment transaction", async () => {
    const invoice = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft(),
      terms(),
    );
    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);

    const tx = JSON.stringify(await provider.getTransactionByHash(notice.txHash));
    const receipt = JSON.stringify(await provider.getTransactionReceipt(notice.txHash));
    const units = AMOUNT / TONGO_RATE;
    const needles = [AMOUNT, units].flatMap((n) => [`0x${n.toString(16)}"`, `"${n.toString()}"`]);

    for (const needle of needles) {
      expect(tx.includes(needle), `calldata contains ${needle}`).toBe(false);
      expect(receipt.includes(needle), `events contain ${needle}`).toBe(false);
    }
  });

  it("refuses a receipt when the transfer was for a different amount", async () => {
    const small = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft({ amount: 3n * 10n ** 18n }),
      terms(),
    );
    const notice = await payInvoice({ anchor, rail: payerRail }, small);
    // The payee is shown the small payment's transaction as if it had paid a larger invoice.
    const large = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft({ amount: 9n * 10n ** 18n }),
      terms(),
    );
    const largeNotice = await payInvoice({ anchor, rail: payerRail }, large);

    await expect(
      issueReceipt(
        { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
        large,
        { ...largeNotice, txHash: notice.txHash },
      ),
    ).rejects.toThrow("did not deliver the invoiced amount");
  });

  it("refuses an amount the ledger cannot represent", async () => {
    const invoice = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft({ amount: AMOUNT + 1n }),
      terms(),
    );

    await expect(payInvoice({ anchor, rail: payerRail }, invoice)).rejects.toThrow(
      "not a multiple",
    );
  });

  it("refuses to pay a Tongo invoice on the public rail's terms", async () => {
    const invoice = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      draft(),
      { description: "Wants a public transfer", lineItems: [], payTo: { rail: "erc20" } },
    );

    await expect(payInvoice({ anchor, rail: payerRail }, invoice)).rejects.toThrow("erc20 rail");
  });
});
