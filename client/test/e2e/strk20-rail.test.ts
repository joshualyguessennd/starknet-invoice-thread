import { constants, ec, encode, type Account, type RpcProvider } from "starknet";
import { beforeAll, describe, expect, it } from "vitest";
import { auditPayment } from "../../src/application/audit-payment.js";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { issueReceipt } from "../../src/application/issue-receipt.js";
import { payInvoice } from "../../src/application/pay-invoice.js";
import type { InvoiceTerms } from "../../src/domain/terms.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { CallSetSigner } from "../../src/infrastructure/call-set-signer.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { Strk20LocalProver } from "../../src/infrastructure/strk20-local-prover.js";
import { Strk20Rail } from "../../src/infrastructure/strk20-rail.js";
import {
  STRK,
  connect,
  deploy,
  deployPool,
  devnetAccount,
  mineBlocks,
  mintStrk,
} from "./devnet.js";

const now = () => Math.floor(Date.now() / 1000);
/** A viewing key must be at most half the curve order; 124 random bits is well inside. */
const randomViewingKey = () =>
  encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()).slice(0, 31));

const AMOUNT = 25n * 10n ** 18n;
const DEPOSIT = 100n * 10n ** 18n;

describe("invoice flow on a local devnet, STRK20 privacy pool rail", () => {
  let provider: RpcProvider;
  let payee: Account;
  let payer: Account;
  let paymaster: Account;
  let anchor: StarknetInvoiceAnchor;
  let pool: string;
  let payerRail: Strk20Rail;
  let payeeRail: Strk20Rail;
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

  const issue = (overrides: Record<string, unknown> = {}, invoiceTerms = terms()) =>
    issueInvoice({ anchor, payee: new AccountSigner(payee) }, draft(overrides), invoiceTerms);

  beforeAll(async () => {
    provider = await connect();
    payee = devnetAccount(provider, 0);
    payer = devnetAccount(provider, 1);
    paymaster = devnetAccount(provider, 2);

    pool = await deployPool(provider, payee);
    const anchorAddress = await deploy(provider, payee, "InvoiceAnchor", [pool]);
    anchor = new StarknetInvoiceAnchor(provider, anchorAddress, loadArtifact("InvoiceAnchor").abi);

    const chainId = (await provider.getChainId()) as constants.StarknetChainId;
    const shared = {
      provider,
      anchor,
      pool,
      prover: new Strk20LocalProver(provider, chainId),
      submitter: paymaster,
      settle: mineBlocks,
    };
    // The payer authorizes with typed data, as a connected wallet would; the payee signs
    // transaction hashes. The pool accepts both.
    payerRail = new Strk20Rail({
      ...shared,
      account: payer,
      authorizer: new CallSetSigner(payer),
      viewingKey: randomViewingKey(),
    });
    payeeRail = new Strk20Rail({ ...shared, account: payee, viewingKey: randomViewingKey() });

    await mintStrk(payer.address, 500n * 10n ** 18n);
    // The public steps, done once and ahead of any payment.
    await payeeRail.register();
    await payerRail.register();
    await payerRail.deposit(STRK, DEPOSIT);
    await payerRail.openChannel(payee.address, STRK);
  });

  it("starts with the deposited balance and an open channel", async () => {
    expect(await payerRail.balance(STRK)).toBe(DEPOSIT);
    expect(await payerRail.hasChannel(payee.address, STRK)).toBe(true);
  });

  it("issues, pays privately, receipts and audits an invoice", async () => {
    const invoice = await issue();

    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);
    const receipt = await issueReceipt(
      { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
      invoice,
      notice,
    );
    const result = await auditPayment({ anchor }, { invoice, notice, receipt });

    expect(result).toMatchObject({ ok: true, anchor: { rail: "Strk20" } });
    expect(await payerRail.balance(STRK)).toBe(DEPOSIT - AMOUNT);
    expect(await payeeRail.balance(STRK)).toBe(AMOUNT);
  });

  it("keeps payer, payee and amount out of the payment transaction", async () => {
    const invoice = await issue({ amount: 7n * 10n ** 18n });
    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);

    const tx = JSON.stringify(await provider.getTransactionByHash(notice.txHash));
    const receipt = JSON.stringify(await provider.getTransactionReceipt(notice.txHash));
    const secrets = [BigInt(payer.address), BigInt(payee.address), invoice.invoice.amount];
    const needles = secrets.flatMap((n) => [`0x${n.toString(16)}"`, `"${n.toString()}"`]);

    for (const needle of needles) {
      expect(tx.includes(needle), `calldata contains ${needle}`).toBe(false);
      expect(receipt.includes(needle), `events contain ${needle}`).toBe(false);
    }
    expect(tx).toContain(BigInt(paymaster.address).toString(16));
  });

  it("refuses a receipt when the payment was for a different invoice", async () => {
    const first = await issue({ amount: 3n * 10n ** 18n });
    const firstNotice = await payInvoice({ anchor, rail: payerRail }, first);
    const second = await issue({ amount: 3n * 10n ** 18n });
    const secondNotice = await payInvoice({ anchor, rail: payerRail }, second);

    // The payer presents the first payment's transaction as settling the second invoice.
    await expect(
      issueReceipt(
        { anchor, rail: payeeRail, payee: new AccountSigner(payee) },
        second,
        { ...secondNotice, txHash: firstNotice.txHash },
      ),
    ).rejects.toThrow("did not deliver the invoiced amount");
  });

  it("refuses to pay a pool invoice on another rail's terms", async () => {
    const invoice = await issue({}, {
      description: "Wants a public transfer",
      lineItems: [],
      payTo: { rail: "erc20" },
    });

    await expect(payInvoice({ anchor, rail: payerRail }, invoice)).rejects.toThrow("erc20 rail");
  });
});
