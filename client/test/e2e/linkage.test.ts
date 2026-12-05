import { constants, ec, encode, type Account, type RpcProvider } from "starknet";
import { beforeAll, describe, expect, it } from "vitest";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { payInvoice } from "../../src/application/pay-invoice.js";
import { guessLinks, scoreLinks, type TruePayment } from "../../src/domain/linkage.js";
import { depositSizes, spread, withdrawalSizes } from "../../src/domain/treasury.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { readPoolFlows } from "../../src/infrastructure/pool-flows.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { Strk20LocalProver } from "../../src/infrastructure/strk20-local-prover.js";
import { Strk20Rail } from "../../src/infrastructure/strk20-rail.js";
import { STRK, connect, deploy, deployPool, devnetAccounts, mineBlocks } from "./devnet.js";

const UNIT = 10n ** 18n;
const now = () => Math.floor(Date.now() / 1000);
const randomViewingKey = () =>
  encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()).slice(0, 31));

type World = {
  pool: string;
  anchor: StarknetInvoiceAnchor;
  rail: (account: Account) => Strk20Rail;
};

/**
 * Three buyers each pay one supplier through a pool, then an outsider who sees only the
 * pool's public deposits and withdrawals tries to tell who paid whom. Each scenario gets
 * its own pool, so that the outsider's view of one is not mixed with the other.
 */
describe("what the pool's edges give away, on a local devnet", () => {
  const INVOICES = [25n * UNIT, 40n * UNIT, 65n * UNIT];
  let provider: RpcProvider;
  let deployer: Account;
  let paymaster: Account;
  let buyers: Account[];
  let suppliers: Account[];
  let nextInvoiceId = BigInt(Date.now());

  async function newWorld(): Promise<World> {
    const pool = await deployPool(provider, deployer);
    const anchorAddress = await deploy(provider, deployer, "InvoiceAnchor", [pool]);
    const anchor = new StarknetInvoiceAnchor(
      provider,
      anchorAddress,
      loadArtifact("InvoiceAnchor").abi,
    );
    const chainId = (await provider.getChainId()) as constants.StarknetChainId;
    const prover = new Strk20LocalProver(provider, chainId);
    const rails = new Map(
      [...buyers, ...suppliers].map((account) => [
        account,
        new Strk20Rail({
          provider,
          anchor,
          pool,
          account,
          viewingKey: randomViewingKey(),
          prover,
          submitter: paymaster,
          settle: mineBlocks,
        }),
      ]),
    );
    for (const rail of rails.values()) {
      await rail.register();
    }
    return { pool, anchor, rail: (account) => rails.get(account)! };
  }

  /** Buyer i pays supplier i its invoice. Returns what really happened. */
  async function payAll({ anchor, rail }: World): Promise<TruePayment[]> {
    const truth: TruePayment[] = [];
    for (const [i, buyer] of buyers.entries()) {
      const supplier = suppliers[i]!;
      nextInvoiceId += 1n;
      const invoice = await issueInvoice(
        { anchor, payee: new AccountSigner(supplier) },
        {
          payee: supplier.address,
          payer: buyer.address,
          token: STRK,
          amount: INVOICES[i]!,
          invoiceId: nextInvoiceId,
          issuedAt: now(),
          dueAt: now() + 30 * 86_400,
        },
        { description: "Simulated invoice", lineItems: [], payTo: rail(supplier).payTo() },
      );
      await rail(buyer).openChannel(supplier.address, STRK);
      await payInvoice({ anchor, rail: rail(buyer) }, invoice);
      truth.push({ payer: buyer.address, payee: supplier.address, token: STRK });
    }
    return truth;
  }

  beforeAll(async () => {
    provider = await connect();
    const accounts = await devnetAccounts(provider);
    [deployer, , paymaster] = accounts as [Account, Account, Account];
    buyers = accounts.slice(3, 6);
    suppliers = accounts.slice(6, 9);
  });

  it("links every payment when each invoice amount is deposited and withdrawn as is", async () => {
    // The careless pattern: deposit exactly what the invoice says, pay, and have the
    // supplier withdraw exactly what it received.
    const world = await newWorld();
    for (const [i, buyer] of buyers.entries()) {
      await world.rail(buyer).deposit(STRK, INVOICES[i]!);
    }
    const truth = await payAll(world);
    // Withdrawn in another order than deposited, so timing alone would not give it away.
    for (const i of [1, 2, 0]) {
      await world.rail(suppliers[i]!).withdraw(STRK, INVOICES[i]!);
    }

    const flows = await readPoolFlows(provider, world.pool);
    const score = scoreLinks(flows, guessLinks(flows), truth);
    console.log("careless pattern:", score);

    expect(flows.filter((flow) => flow.kind === "deposit")).toHaveLength(3);
    expect(score.payees).toBe(3);
    expect(score.accuracy).toBe(1);
    expect(score.chance).toBeCloseTo(1 / 3);
  }, 900_000);

  it("does no better than chance when money moves in standard sizes at random times", async () => {
    const SIZES = [20n * UNIT, 100n * UNIT];
    const FLOAT = 100n * UNIT;
    const WINDOW = 86_400;
    const world = await newWorld();

    // Every buyer funds the same round float, ahead of time and in a random order.
    const deposits = buyers
      .flatMap((buyer) =>
        spread(depositSizes(FLOAT, SIZES), WINDOW).map((move) => ({ account: buyer, ...move })),
      )
      .sort((a, b) => a.afterSeconds - b.afterSeconds);
    for (const { account, amount } of deposits) {
      await world.rail(account).deposit(STRK, amount);
    }

    const truth = await payAll(world);

    // Suppliers take out standard sizes only, in a random order across all of them. What
    // does not fill a size stays in the pool.
    const withdrawals = suppliers
      .flatMap((supplier, i) =>
        spread(withdrawalSizes(INVOICES[i]!, SIZES), WINDOW).map((move) => ({
          account: supplier,
          ...move,
        })),
      )
      .sort((a, b) => a.afterSeconds - b.afterSeconds);
    for (const { account, amount } of withdrawals) {
      await world.rail(account).withdraw(STRK, amount);
    }

    const flows = await readPoolFlows(provider, world.pool);
    const guesses = guessLinks(flows);
    const score = scoreLinks(flows, guesses, truth);
    console.log("standard sizes, random times:", score);

    expect(flows.every((flow) => SIZES.includes(flow.amount))).toBe(true);
    expect(guesses.every((guess) => guess.reason === "latest-deposit")).toBe(true);
    expect(score.payees).toBe(3);
    expect(score.accuracy).toBeLessThanOrEqual(score.chance + 1e-9);
  }, 900_000);
});
