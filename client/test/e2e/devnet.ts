import {
  Account,
  CairoOption,
  CairoOptionVariant,
  Contract,
  RpcProvider,
  cairo,
  shortString,
} from "starknet";
import { LOCAL_SCREENER_PUBLIC_KEY } from "../../src/infrastructure/strk20-local-prover.js";
import {
  loadArtifact,
  loadArtifactFrom,
  type Artifact,
  type ContractName,
} from "../../src/infrastructure/artifacts.js";

/**
 * Local devnet fixtures. Start it with `starknet-devnet --seed 0`.
 *
 * These are starknet-devnet's predeployed accounts for seed 0. Their private keys are
 * public knowledge, printed by devnet at startup. Never use them on a real network.
 */
export const DEVNET_URL = process.env.DEVNET_URL ?? "http://127.0.0.1:5050/rpc";

export const DEVNET_ACCOUNTS = [
  {
    address: "0x064b48806902a367c8598f4f95c305e8c1a1acba5f082d294a43793113115691",
    privateKey: "0x71d7bb07b9a64f6f78ac4c816aff4da9",
  },
  {
    address: "0x078662e7352d062084b0010068b99288486c2d8b914f6e2a55ce945f8792c8b1",
    privateKey: "0x0e1406455b7d66b1690803be066cbe5e",
  },
  {
    address: "0x049dfb8ce986e21d354ac93ea65e6a11f639c1934ea253e5ff14ca62eca0f38e",
    privateKey: "0xa20a02f0ac53692d144b20cb371a60d7",
  },
] as const;

/** The STRK fee token, predeployed on devnet at its mainnet address. */
export const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

/** One Tongo unit is 0.001 STRK. With 32-bit amounts that allows about 4.29M STRK. */
export const TONGO_RATE = 10n ** 15n;
const TONGO_BIT_SIZE = 32;

export async function connect(): Promise<RpcProvider> {
  const provider = new RpcProvider({ nodeUrl: DEVNET_URL });
  try {
    await provider.getChainId();
  } catch (cause) {
    throw new Error(
      `no devnet at ${DEVNET_URL}; start one with \`starknet-devnet --seed 0\``,
      { cause },
    );
  }
  return provider;
}

/**
 * Tops up an account with test STRK from devnet's faucet. Devnet-only: the method does not
 * exist on a real network. Lets the suite run any number of times against one devnet.
 */
export async function mintStrk(address: string, amount: bigint): Promise<void> {
  const response = await fetch(DEVNET_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "devnet_mint",
      params: { address, amount: Number(amount / 10n ** 18n) * 1e18, unit: "FRI" },
    }),
  });
  const body = (await response.json()) as { error?: { message: string } };
  if (!response.ok || body.error) {
    throw new Error(`devnet_mint failed: ${body.error?.message ?? response.status}`);
  }
}

export function devnetAccount(provider: RpcProvider, index: 0 | 1 | 2): Account {
  const { address, privateKey } = DEVNET_ACCOUNTS[index];
  return new Account({ provider, address, signer: privateKey });
}

/** Every account devnet predeployed, for tests that need more than three parties. */
export async function devnetAccounts(provider: RpcProvider): Promise<Account[]> {
  const accounts = (await devnetRpc("devnet_getPredeployedAccounts")) as {
    address: string;
    private_key: string;
  }[];
  return accounts.map(
    ({ address, private_key }) => new Account({ provider, address, signer: private_key }),
  );
}

async function declare(provider: RpcProvider, deployer: Account, artifact: Artifact) {
  const declared = await deployer.declareIfNot({ contract: artifact.sierra, casm: artifact.casm });
  if (declared.transaction_hash) {
    await provider.waitForTransaction(declared.transaction_hash);
  }
  return declared.class_hash;
}

async function deployClass(
  provider: RpcProvider,
  deployer: Account,
  classHash: string,
  constructorCalldata: (string | number | bigint)[],
): Promise<string> {
  const deployed = await deployer.deployContract({ classHash, constructorCalldata });
  await provider.waitForTransaction(deployed.transaction_hash);
  return deployed.contract_address;
}

/** Declares one of our contracts if needed and deploys a fresh instance. */
export async function deploy(
  provider: RpcProvider,
  deployer: Account,
  name: ContractName,
  constructorCalldata: string[] = [],
): Promise<string> {
  const classHash = await declare(provider, deployer, loadArtifact(name));
  return deployClass(provider, deployer, classHash, constructorCalldata);
}

function tongoArtifact(name: "Tongo" | "Vault"): Artifact {
  return loadArtifactFrom(
    ".vendor/tongo/packages/contracts/target/dev",
    "tongo",
    name,
    "scripts/setup-tongo.sh",
  );
}

/**
 * Deploys a fresh Tongo ledger wrapping STRK, with no auditor key, and returns its address.
 * A ledger is created by a Vault contract, which holds the wrapped tokens.
 */
export async function deployTongoLedger(provider: RpcProvider, deployer: Account): Promise<string> {
  const tongoClass = await declare(provider, deployer, tongoArtifact("Tongo"));
  const vaultClass = await declare(provider, deployer, tongoArtifact("Vault"));
  const rate = cairo.uint256(TONGO_RATE);
  const vaultAddress = await deployClass(provider, deployer, vaultClass, [
    STRK,
    rate.low,
    rate.high,
    TONGO_BIT_SIZE,
    tongoClass,
  ]);

  // Called on the vault contract directly: the SDK's own vault helper (2.0.0) calls a
  // method the contract does not have.
  const vault = new Contract({
    abi: tongoArtifact("Vault").abi,
    address: vaultAddress,
    providerOrAccount: deployer,
  });
  const { transaction_hash } = await deployer.execute(
    vault.populate("deploy_tongo", [
      deployer.address,
      shortString.encodeShortString("local"),
      new CairoOption(CairoOptionVariant.None),
    ]),
  );
  const receipt = await provider.waitForTransaction(transaction_hash);
  if (!receipt.isSuccess()) {
    throw new Error("deploying the Tongo ledger failed");
  }

  // The vault's event names the new ledger. Rather than depend on the event layout, take
  // the value in it that is a deployed contract of the Tongo class.
  const candidates = receipt.value.events
    .filter((event) => BigInt(event.from_address) === BigInt(vaultAddress))
    .flatMap((event) => [...event.keys, ...event.data]);
  for (const candidate of candidates) {
    const classHash = await provider.getClassHashAt(candidate).catch(() => null);
    if (classHash !== null && BigInt(classHash) === BigInt(tongoClass)) {
      return candidate;
    }
  }
  throw new Error("could not find the deployed Tongo ledger address");
}

async function devnetRpc(method: string, params?: unknown): Promise<unknown> {
  const response = await fetch(DEVNET_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  const body = (await response.json()) as { result?: unknown; error?: { message: string } };
  if (!response.ok || body.error) {
    throw new Error(`${method} failed: ${body.error?.message ?? response.status}`);
  }
  return body.result;
}

/**
 * Mines empty blocks. Devnet-only. A pool proof is built against a block about 10 behind
 * the tip, so state written just now (a deposit, a registration) has to age that much
 * before the next proof can read it. On a real network that is a wait of about a minute.
 */
export async function mineBlocks(count = 10): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await devnetRpc("devnet_createBlock");
  }
}

/**
 * Deploys a STRK20 privacy pool built from the pinned source (scripts/setup-strk20.sh).
 * The deployer governs it, the auditor key is a dummy, and the screener is the local test
 * key that `Strk20LocalProver` signs deposit attestations with.
 */
export async function deployPool(provider: RpcProvider, deployer: Account): Promise<string> {
  const artifact = loadArtifactFrom(
    ".vendor/starknet-privacy/target/dev",
    "privacy",
    "Privacy",
    "scripts/setup-strk20.sh",
  );
  const classHash = await declare(provider, deployer, artifact);
  const proofValidityBlocks = 450;
  return deployClass(provider, deployer, classHash, [
    deployer.address,
    "0x1",
    LOCAL_SCREENER_PUBLIC_KEY,
    proofValidityBlocks,
  ]);
}
