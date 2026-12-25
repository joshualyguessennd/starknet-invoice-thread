/**
 * Proof of income on Sepolia, end to end, with real proofs from a local transaction prover.
 *
 * Deploys our own instance of StarkWare's declared Sepolia pool class (with our screener key),
 * the anchor and the attestor. A payer pays the payee two invoices in the pool, the payee
 * proves and records a claim on its income, and a lender checks it. A claim above the income
 * must fail in the prover.
 *
 *   tsx scripts/sepolia-income.ts setup   writes missing keys to the env file, prints the payer
 *   tsx scripts/sepolia-income.ts         runs, resuming from scripts/.sepolia-income.json
 *
 * Env (ENV_FILE, default spikes/proven-claim/.env): RPC_URL, PROVER_URL, ACCOUNT_ADDRESS and
 * ACCOUNT_PRIVATE_KEY (the payee, a deployed account that pays the fees). `setup` adds
 * PAYER_PRIVATE_KEY, PAYEE_VIEWING_KEY, PAYER_VIEWING_KEY and SCREENER_PRIVATE_KEY. A pool
 * keeps an account's first viewing key forever, so these must not be lost.
 * Contracts: `SCARB_TARGET_DIR=target/sepolia scarb build` with Scarb 2.22 (Sierra 1.10).
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, RpcProvider, ec, encode, hash, num, uint256, type constants } from "starknet";
import { attestIncome } from "../src/application/attest-income.js";
import { issueInvoice } from "../src/application/issue-invoice.js";
import { payInvoice } from "../src/application/pay-invoice.js";
import { verifyIncome } from "../src/application/verify-income.js";
import { randomClaimSalt, type IncomeClaim } from "../src/domain/income.js";
import type { SignedInvoice } from "../src/domain/invoice.js";
import type { PaymentNotice } from "../src/domain/payment.js";
import { AccountSigner } from "../src/infrastructure/account-signer.js";
import { loadArtifactFrom, type Artifact } from "../src/infrastructure/artifacts.js";
import { PoolIncomeReader } from "../src/infrastructure/pool-income.js";
import { StarknetIncomeAttestor } from "../src/infrastructure/starknet-income-attestor.js";
import { StarknetInvoiceAnchor } from "../src/infrastructure/starknet-invoice-anchor.js";
import { Strk20Rail } from "../src/infrastructure/strk20-rail.js";
import { Strk20Screener } from "../src/infrastructure/strk20-screener.js";
import { Strk20ServiceProver } from "../src/infrastructure/strk20-service-prover.js";
import { ServiceTransactionProver } from "../src/infrastructure/transaction-prover.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = resolve(HERE, process.env.ENV_FILE ?? "../../spikes/proven-claim/.env");
const STATE_FILE = resolve(HERE, ".sepolia-income.json");
const TARGET_DIR = "target/sepolia/dev";

/** StarkWare's STRK20 pool class on Sepolia (strk20.starknet.io/docs/contract-addresses). */
const POOL_CLASS_HASH = "0x6d163f2b27df0f53c5b0d019366261ba8034af1bef949dee920a60fe58bcf83";
/** OpenZeppelin account 0.8.1, declared on Sepolia. */
const OZ_ACCOUNT_CLASS_HASH = "0x061dac032f228abef9c6626f995015233097ae253a7f72d68552db02f2971b8f";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const PROOF_VALIDITY_BLOCKS = 450;
const DEPOSIT = 20n * 10n ** 18n;
const INVOICES = [5n * 10n ** 18n, 3n * 10n ** 18n];
const INCOME = INVOICES.reduce((sum, amount) => sum + amount, 0n);
/** What the payer needs: the deposit, and fees for its own transactions. */
const PAYER_FUNDING = DEPOSIT + 5n * 10n ** 18n;

type State = {
  pool?: string;
  anchor?: string;
  attestor?: string;
  periodStart?: number;
  paid: { signed: SignedInvoice; notice: PaymentNotice }[];
  claim?: IncomeClaim;
  results: Record<string, unknown>;
};

process.loadEnvFile(ENV_FILE);
const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set in ${ENV_FILE}; run \`setup\` first`);
  return value;
};
const randomKey = () =>
  encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()).slice(0, 31));

const provider = new RpcProvider({ nodeUrl: env("RPC_URL") });
const payerKey = process.env.PAYER_PRIVATE_KEY;
const payerPublicKey = payerKey ? ec.starkCurve.getStarkKey(payerKey) : undefined;
const payerAddress = payerPublicKey
  ? hash.calculateContractAddressFromHash(
      payerPublicKey,
      OZ_ACCOUNT_CLASS_HASH,
      [payerPublicKey],
      0,
    )
  : undefined;

if (process.argv[2] === "setup") {
  for (const name of [
    "PAYER_PRIVATE_KEY",
    "PAYEE_VIEWING_KEY",
    "PAYER_VIEWING_KEY",
    "SCREENER_PRIVATE_KEY",
  ]) {
    if (!process.env[name]) {
      appendFileSync(ENV_FILE, `${name}=${randomKey()}\n`);
      console.log(`wrote ${name} to ${ENV_FILE}`);
    }
  }
  process.loadEnvFile(ENV_FILE);
  const key = env("PAYER_PRIVATE_KEY");
  const pub = ec.starkCurve.getStarkKey(key);
  const address = hash.calculateContractAddressFromHash(pub, OZ_ACCOUNT_CLASS_HASH, [pub], 0);
  console.log({
    payer: address,
    strk: format(await balance(address)),
    needs: format(PAYER_FUNDING),
  });
  process.exit(0);
}

const state: State = existsSync(STATE_FILE)
  ? (JSON.parse(readFileSync(STATE_FILE, "utf8"), (_, v) =>
      typeof v === "string" && v.startsWith("bigint:") ? BigInt(v.slice(7)) : v,
    ) as State)
  : { paid: [], results: {} };
const save = () =>
  writeFileSync(
    STATE_FILE,
    JSON.stringify(state, (_, v) => (typeof v === "bigint" ? `bigint:${v}` : v), 2),
  );

const chainId = (await provider.getChainId()) as constants.StarknetChainId;
// A proof under swap can take more than the 300 s Node's fetch waits for response headers.
// Node exposes no option for it, so replace the dispatcher its fetch uses (created by the
// call above) with one that does not time out. The prover clients still time out by signal.
const DISPATCHER = Symbol.for("undici.globalDispatcher.1");
const globals = globalThis as unknown as Record<symbol, { constructor: new (o: object) => unknown }>;
globals[DISPATCHER] = new globals[DISPATCHER]!.constructor({ headersTimeout: 0, bodyTimeout: 0 }) as never;
const payee = new Account({
  provider,
  address: env("ACCOUNT_ADDRESS"),
  signer: env("ACCOUNT_PRIVATE_KEY"),
});
const payer = new Account({ provider, address: payerAddress!, signer: env("PAYER_PRIVATE_KEY") });
const screener = new Strk20Screener(env("SCREENER_PRIVATE_KEY"));

await step("payer account deployed", async () => {
  if (await provider.getClassHashAt(payer.address).catch(() => undefined)) return "already";
  const strk = await balance(payer.address);
  if (strk < PAYER_FUNDING) {
    throw new Error(
      `fund the payer ${payer.address}: has ${format(strk)}, needs ${format(PAYER_FUNDING)}`,
    );
  }
  const { transaction_hash } = await payer.deployAccount({
    classHash: OZ_ACCOUNT_CLASS_HASH,
    constructorCalldata: [payerPublicKey!],
    addressSalt: payerPublicKey!,
  });
  await succeeded(transaction_hash);
  return transaction_hash;
});

state.pool ??= await step("pool instance deployed", () =>
  deployClass(POOL_CLASS_HASH, [payee.address, "0x1", screener.publicKey, PROOF_VALIDITY_BLOCKS]),
);
save();
state.anchor ??= await step("anchor deployed", async () =>
  deployClass(await declare(artifact("InvoiceAnchor")), [state.pool!]),
);
save();
state.attestor ??= await step("attestor deployed", async () =>
  deployClass(await declare(artifact("IncomeAttestor")), [
    state.pool!,
    state.anchor!,
    PROOF_VALIDITY_BLOCKS,
  ]),
);
state.periodStart ??= Math.floor(Date.now() / 1000) - 60;
save();

const anchor = new StarknetInvoiceAnchor(provider, state.anchor!, artifact("InvoiceAnchor").abi);
const prover = new Strk20ServiceProver(env("PROVER_URL"), provider, chainId, state.pool!, screener);
const rail = (account: Account, viewingKey: string) =>
  new Strk20Rail({
    provider,
    anchor,
    pool: state.pool!,
    account,
    viewingKey,
    prover,
    // The payee's account stands in for a paymaster and pays the fees of every proven pool
    // transaction, as a separate devnet account does in the e2e tests. The payer only needs
    // what it deposits.
    submitter: payee,
    settle,
  });
const payeeRail = rail(payee, env("PAYEE_VIEWING_KEY"));
const payerRail = rail(payer, env("PAYER_VIEWING_KEY"));

await step("payee viewing key registered", async () =>
  (await payeeRail.isRegistered()) ? "already" : payeeRail.register(),
);
await step("payer viewing key registered", async () =>
  (await payerRail.isRegistered()) ? "already" : payerRail.register(),
);
await step("payer deposited", async () =>
  (await payerRail.isRegistered()) && (await payerRail.balance(STRK)) > 0n
    ? "already"
    : payerRail.deposit(STRK, DEPOSIT),
);
await step("payer channel to the payee opened", async () =>
  (await payerRail.hasChannel(payee.address, STRK))
    ? "already"
    : payerRail.openChannel(payee.address, STRK),
);
for (const [i, amount] of INVOICES.entries()) {
  if (state.paid[i] !== undefined) continue;
  await step(`invoice ${i + 1} paid`, async () => {
    const now = Math.floor(Date.now() / 1000);
    const signed = await issueInvoice(
      { anchor, payee: new AccountSigner(payee) },
      {
        payee: payee.address,
        payer: payer.address,
        token: STRK,
        amount,
        invoiceId: BigInt(now) * 10n + BigInt(i),
        issuedAt: now,
        dueAt: now + 30 * 86_400,
      },
      {
        description: `Sepolia income proof, invoice ${i + 1}`,
        lineItems: [],
        payTo: payeeRail.payTo(),
      },
    );
    const notice = await payInvoice({ anchor, rail: payerRail }, signed);
    state.paid[i] = { signed, notice };
    save();
    return notice.txHash;
  });
}

const attestor = new StarknetIncomeAttestor(
  payee,
  state.attestor!,
  artifact("IncomeAttestor").abi,
  env("PAYEE_VIEWING_KEY"),
  new ServiceTransactionProver(env("PROVER_URL")),
);
const periodEnd = Math.floor(Date.now() / 1000) + 3600;
const reader = () =>
  new PoolIncomeReader(provider, state.pool!, anchor, payee.address, env("PAYEE_VIEWING_KEY"));

if (state.claim === undefined) {
  await settle();
  await step("claim proven and recorded", async () => {
    const { claim, txHash } = await attestIncome(
      { pool: reader(), attestor },
      {
        payee: payee.address,
        token: STRK,
        periodStart: state.periodStart!,
        periodEnd,
        threshold: INCOME,
        paid: state.paid,
      },
    );
    state.claim = claim;
    save();
    return txHash;
  });
}
const claim = state.claim!;
const lender = (minimum: bigint) => ({
  payee: payee.address,
  token: STRK,
  periodStart: state.periodStart!,
  periodEnd: claim.periodEnd,
  minimum,
  maxAgeBlocks: 100_000,
});
await step("lender accepts the claim", async () => verifyIncome(attestor, claim, lender(INCOME)));
await step(
  "lender refuses a higher minimum",
  async () => !(await verifyIncome(attestor, claim, lender(INCOME + 1n))),
);
await step("prover refuses a claim above the income", async () => {
  const source = reader();
  const inputs = [];
  for (const { signed, notice } of state.paid) {
    inputs.push((await source.paidInvoice(signed, notice)).input);
  }
  await settle();
  try {
    await attestor.attest(inputs, { ...claim, threshold: INCOME + 1n, salt: randomClaimSalt() });
    return false;
  } catch (error) {
    const message = String(error);
    console.log(`  refused: ${message.slice(0, 300)}`);
    return message.includes("Income below the threshold");
  }
});
console.log(JSON.stringify(state.results, null, 2));
process.exit(Object.values(state.results).every((v) => v !== false) ? 0 : 1);

// --- helpers ---

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  console.log(`${name}...`);
  const result = await run();
  console.log(`  ${name}: ${String(result)} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  state.results[name] = result;
  save();
  return result;
}

/** Waits until the base block of the next proof (tip - 10) is past every transaction so far. */
async function settle(): Promise<void> {
  const target = (await provider.getBlockNumber()) + 11;
  while ((await provider.getBlockNumber()) < target) {
    await new Promise((done) => setTimeout(done, 3000));
  }
}

function artifact(name: "InvoiceAnchor" | "IncomeAttestor"): Artifact {
  return loadArtifactFrom(
    TARGET_DIR,
    "invoice_thread",
    name,
    "SCARB_TARGET_DIR=target/sepolia scarb build (Scarb 2.22)",
  );
}

async function declare({ sierra, casm }: Artifact): Promise<string> {
  const { class_hash, transaction_hash } = await payee.declareIfNot({ contract: sierra, casm });
  if (transaction_hash) await succeeded(transaction_hash);
  return class_hash;
}

async function deployClass(classHash: string, calldata: (string | number)[]): Promise<string> {
  const { contract_address, transaction_hash } = await payee.deployContract({
    classHash,
    constructorCalldata: calldata.map((v) => num.toHex(v)),
  });
  await succeeded(transaction_hash);
  return contract_address;
}

async function succeeded(txHash: string): Promise<void> {
  const receipt = await provider.waitForTransaction(txHash);
  if (!receipt.isSuccess()) throw new Error(`${txHash} did not succeed`);
}

async function balance(address: string): Promise<bigint> {
  const [low, high] = await provider.callContract({
    contractAddress: STRK,
    entrypoint: "balance_of",
    calldata: [address],
  });
  return uint256.uint256ToBN({ low: low!, high: high! });
}

function format(amount: bigint): string {
  return `${Number(amount) / 1e18} STRK`;
}
