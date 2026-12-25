import {
  Contract,
  constants,
  ec,
  encode,
  hash,
  type Account,
  type Call,
  type RpcProvider,
} from "starknet";
import { beforeAll, describe, expect, it } from "vitest";
import { attestIncome } from "../../src/application/attest-income.js";
import { auditPayment } from "../../src/application/audit-payment.js";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { issueReceipt } from "../../src/application/issue-receipt.js";
import { payInvoice } from "../../src/application/pay-invoice.js";
import { verifyIncome } from "../../src/application/verify-income.js";
import { computeCommitment } from "../../src/domain/commitment.js";
import { incomeClaimHash, randomClaimSalt, type IncomeClaim } from "../../src/domain/income.js";
import type { PaymentNotice } from "../../src/domain/payment.js";
import type { InvoiceTerms } from "../../src/domain/terms.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { CallSetSigner } from "../../src/infrastructure/call-set-signer.js";
import { PoolIncomeReader } from "../../src/infrastructure/pool-income.js";
import { StarknetIncomeAttestor } from "../../src/infrastructure/starknet-income-attestor.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { Strk20LocalProver } from "../../src/infrastructure/strk20-local-prover.js";
import { Strk20Rail } from "../../src/infrastructure/strk20-rail.js";
import { SimulatedTransactionProver } from "../../src/infrastructure/transaction-prover.js";
import type { InvokeEncNote, PrivateTransfersInterface } from "../../.strk20-sdk/interfaces.js";
import { PrivacyPoolABI } from "../../.strk20-sdk/internal/abi.js";
import { ContractDiscoveryProvider } from "../../.strk20-sdk/internal/contract-discovery.js";
import {
  PrivateTransfers,
  type PrivacyPoolContract,
} from "../../.strk20-sdk/internal/private-transfers.js";
import { ProofInvocationFactory } from "../../.strk20-sdk/internal/proof-invocation-factory.js";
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
  let payerViewingKey: string;
  let payeeViewingKey: string;
  let prover: Strk20LocalProver;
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

  /** The SDK client a rail builds inside, for tests that look past the rail. */
  function transfersFor(
    account: Account,
    viewingKey: string,
    signer = account.signer,
  ): PrivateTransfersInterface {
    const poolContract = new Contract({
      abi: PrivacyPoolABI,
      address: pool,
      providerOrAccount: provider,
    }).typedv2(PrivacyPoolABI) as PrivacyPoolContract;
    return new PrivateTransfers({
      account: { address: account.address, signer },
      viewingKeyProvider: { getViewingKey: async () => BigInt(viewingKey) },
      provingProvider: prover,
      discoveryProvider: new ContractDiscoveryProvider(poolContract),
      proofInvocationFactory: new ProofInvocationFactory(),
      poolContractAddress: pool,
    });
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
    prover = new Strk20LocalProver(provider, chainId);
    payerViewingKey = randomViewingKey();
    payeeViewingKey = randomViewingKey();
    const shared = {
      provider,
      anchor,
      pool,
      prover,
      submitter: paymaster,
      settle: mineBlocks,
    };
    // The payer authorizes with typed data, as a connected wallet would; the payee signs
    // transaction hashes. The pool accepts both.
    payerRail = new Strk20Rail({
      ...shared,
      account: payer,
      authorizer: new CallSetSigner(payer),
      viewingKey: payerViewingKey,
    });
    payeeRail = new Strk20Rail({ ...shared, account: payee, viewingKey: payeeViewingKey });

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

  it("binds the payment's note to the commitment, once", async () => {
    const invoice = await issue({ amount: 4n * 10n ** 18n });
    const notice = await payInvoice({ anchor, rail: payerRail }, invoice);
    const commitment = computeCommitment(notice.invoiceHash, notice.blinding, notice.attempt);

    const receipt = await provider.getTransactionReceipt(notice.txHash);
    const created = (receipt.isSuccess() ? receipt.value.events : [])
      .filter(
        (event) =>
          BigInt(event.from_address) === BigInt(pool) &&
          BigInt(event.keys[0] ?? 0) === BigInt(hash.getSelectorFromName("EncNoteCreated")),
      )
      .map((event) => event.keys[1]!);
    const bindings = await Promise.all(
      created.map(async (noteId) => ({ noteId, bound: await anchor.noteBinding(noteId) })),
    );
    const bound = bindings.filter(({ bound }) => bound !== null);
    expect(bound.map(({ bound }) => BigInt(bound!))).toEqual([BigInt(commitment)]);

    // The bound note is the payee's, for the invoiced amount, not the payer's change.
    const { notes } = await transfersFor(payee, payeeViewingKey).discoverNotes({
      tokens: [BigInt(STRK)],
    });
    const payeeNote = (notes.get(BigInt(STRK)) ?? []).find(
      (note) => BigInt(note.id) === BigInt(bound[0]!.noteId),
    );
    expect(payeeNote?.amount).toBe(invoice.invoice.amount);
  });

  it("refuses a receipt when the payment was for a different invoice", async () => {
    const first = await issue({ amount: 3n * 10n ** 18n });
    const firstNotice = await payInvoice({ anchor, rail: payerRail }, first);
    const second = await issue({ amount: 3n * 10n ** 18n });
    const secondNotice = await payInvoice({ anchor, rail: payerRail }, second);

    // The payer presents the first payment's transaction as settling the second invoice.
    await expect(
      issueReceipt({ anchor, rail: payeeRail, payee: new AccountSigner(payee) }, second, {
        ...secondNotice,
        txHash: firstNotice.txHash,
      }),
    ).rejects.toThrow("did not deliver the invoiced amount");
  });

  it("refuses to pay a pool invoice on another rail's terms", async () => {
    const invoice = await issue(
      {},
      {
        description: "Wants a public transfer",
        lineItems: [],
        payTo: { rail: "erc20" },
      },
    );

    await expect(payInvoice({ anchor, rail: payerRail }, invoice)).rejects.toThrow("erc20 rail");
  });

  it("gives the anchor call the id of the encrypted note the transfer creates", async () => {
    const poolContract = new Contract({
      abi: PrivacyPoolABI,
      address: pool,
      providerOrAccount: provider,
    }).typedv2(PrivacyPoolABI) as PrivacyPoolContract;
    const transfers = transfersFor(payer, payerViewingKey, new CallSetSigner(payer));
    const amount = 2n * 10n ** 18n;
    let seen: InvokeEncNote[] = [];

    await mineBlocks();
    const { callAndProof } = await transfers
      .build({ autoSelectNotes: "naive", autoDiscover: { notes: "refresh", channels: "refresh" } })
      .with(STRK)
      .transfer({ recipient: payee.address, amount })
      .surplusTo(payer.address)
      .done()
      .invoke(({ encNotes }) => {
        seen = encNotes;
        const toPayee = encNotes.find((note) => note.recipient === BigInt(payee.address));
        return {
          contractAddress: anchor.address,
          calldata: [BigInt(randomViewingKey()), BigInt(toPayee?.noteId ?? 0)],
        };
      })
      .execute();
    const { transaction_hash } = await paymaster.execute(callAndProof.call as Call, {
      proofFacts: callAndProof.proof.proofFacts,
    });
    const receipt = await provider.waitForTransaction(transaction_hash);
    expect(receipt.isSuccess()).toBe(true);

    const toPayee = seen.filter((note) => note.recipient === BigInt(payee.address));
    expect(toPayee).toHaveLength(1);
    expect(toPayee[0]).toMatchObject({ token: BigInt(STRK), amount });

    const created = new Set(
      (receipt.isSuccess() ? receipt.value.events : [])
        .filter(
          (event) =>
            BigInt(event.from_address) === BigInt(pool) &&
            BigInt(event.keys[0] ?? 0) === BigInt(hash.getSelectorFromName("EncNoteCreated")),
        )
        .map((event) => BigInt(event.keys[1] ?? 0)),
    );
    expect(created.has(BigInt(toPayee[0]!.noteId))).toBe(true);
    expect(created.size).toBe(seen.length);
    expect(BigInt((await poolContract.get_note(toPayee[0]!.noteId)).packed_value)).not.toBe(0n);
  });

  describe("proof of income, proven by simulating attest on devnet", () => {
    let attestor: StarknetIncomeAttestor;
    const start = now() - 3600;
    const end = now() + 3600;
    const paid: { signed: Awaited<ReturnType<typeof issue>>; notice: PaymentNotice }[] = [];

    beforeAll(async () => {
      const address = await deploy(provider, payee, "IncomeAttestor", [
        pool,
        anchor.address,
        "1000",
      ]);
      attestor = new StarknetIncomeAttestor(
        payee,
        address,
        loadArtifact("IncomeAttestor").abi,
        payeeViewingKey,
        new SimulatedTransactionProver(),
      );
    });

    /** A fresh reader per claim: the pool moves between claims. */
    const reader = () =>
      new PoolIncomeReader(provider, pool, anchor, payee.address, payeeViewingKey);

    const attest = (threshold: bigint) =>
      attestIncome(
        { pool: reader(), attestor },
        { payee: payee.address, token: STRK, periodStart: start, periodEnd: end, threshold, paid },
      );

    /** Proves a claim the client would refuse to make, to show the attestor refuses it too. */
    async function attestUnchecked(claim: IncomeClaim) {
      const source = reader();
      const inputs = [];
      for (const { signed, notice } of paid) {
        inputs.push((await source.paidInvoice(signed, notice)).input);
      }
      return attestor.attest(inputs, { ...claim, salt: randomClaimSalt() });
    }

    const lender = (minimum: bigint) => ({
      payee: payee.address,
      token: STRK,
      periodStart: start,
      periodEnd: end,
      minimum,
      maxAgeBlocks: 100,
    });

    it("proves and records the income the pool and the anchor hold", async () => {
      const first = await issue({ amount: 5n * 10n ** 18n });
      const second = await issue({ amount: 3n * 10n ** 18n });
      paid.push({ signed: first, notice: await payInvoice({ anchor, rail: payerRail }, first) });
      paid.push({ signed: second, notice: await payInvoice({ anchor, rail: payerRail }, second) });
      // The proof reads the pool as of a block ten behind the tip.
      await mineBlocks();

      // 8 STRK from one payer.
      const { claim } = await attest(8n * 10n ** 18n);
      expect(claim).toMatchObject({ payerCount: 1, maxPayerShareBps: 10_000 });
      expect(await attestor.claimBaseBlock(incomeClaimHash(claim))).not.toBeNull();
      expect(await verifyIncome(attestor, claim, lender(8n * 10n ** 18n))).toBe(true);
      expect(await verifyIncome(attestor, claim, lender(8n * 10n ** 18n + 1n))).toBe(false);

      await expect(attestUnchecked({ ...claim, threshold: 8n * 10n ** 18n + 1n })).rejects.toThrow(
        "Income below the threshold",
      );
    });

    it("nets out what the payee sent back to the payer", async () => {
      // The payee sends 2 STRK back to the payer: 6 STRK is left.
      await payeeRail.openChannel(payer.address, STRK);
      // A party that has only been paid has no channel to itself for its change yet; a
      // withdrawal opens it. `pay` does not.
      await payeeRail.withdraw(STRK, 1n);
      nextInvoiceId += 1n;
      const reverse = await issueInvoice(
        { anchor, payee: new AccountSigner(payer) },
        {
          payee: payer.address,
          payer: payee.address,
          token: STRK,
          amount: 2n * 10n ** 18n,
          invoiceId: nextInvoiceId,
          issuedAt: now(),
          dueAt: now() + 86_400,
        },
        { description: "Refund", lineItems: [], payTo: payerRail.payTo() },
      );
      await payInvoice({ anchor, rail: payeeRail }, reverse);
      await mineBlocks();

      const { claim } = await attest(6n * 10n ** 18n);
      expect(await verifyIncome(attestor, claim, lender(6n * 10n ** 18n))).toBe(true);
      expect(await reader().sentTo(payer.address, STRK)).toBe(2n * 10n ** 18n);
      await expect(attest(6n * 10n ** 18n + 1n)).rejects.toThrow(
        "net income is below the threshold",
      );
      await expect(attestUnchecked({ ...claim, threshold: 6n * 10n ** 18n + 1n })).rejects.toThrow(
        "Income below the threshold",
      );
    });
  });
});
