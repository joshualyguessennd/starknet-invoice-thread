/**
 * Prepares a local devnet for the demo UI: deploys a STRK20 privacy pool and fresh copies
 * of the contracts, then writes their addresses and ABIs where the UI reads them.
 *
 * Run it again for a clean slate: the UI keys its saved state to the deployment id, so a
 * new deployment starts the demo from scratch.
 *
 * Needs `scarb build`, `scripts/setup-strk20.sh`, and devnet 0.10.1 or later running as
 * `starknet-devnet --seed 0 --state-archive-capacity full --proof-mode none`.
 *
 * To use a browser wallet, add `--fork-network <a Sepolia RPC URL>`: a wallet deploys its own
 * account contract, and the fork is where devnet finds the wallet's account classes. The fork
 * stays local; it only reads from Sepolia.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadArtifact } from "../../client/src/infrastructure/artifacts.js";
import {
  DEVNET_ACCOUNTS,
  STRK,
  connect,
  deploy,
  deployPool,
  devnetAccount,
  mintStrk,
} from "../../client/test/e2e/devnet.js";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../src/generated/local.json");

const provider = await connect();
const deployer = devnetAccount(provider, 2);

console.log("Deploying a privacy pool, InvoiceAnchor and KeyRegistry to devnet...");
const pool = await deployPool(provider, deployer);
const anchor = await deploy(provider, deployer, "InvoiceAnchor", [pool]);
const registry = await deploy(provider, deployer, "KeyRegistry");
await mintStrk(DEVNET_ACCOUNTS[1].address, 1000n * 10n ** 18n);

const deployment = {
  deploymentId: `${Date.now()}`,
  chainId: await provider.getChainId(),
  pool,
  anchor,
  registry,
  strk: STRK,
  anchorAbi: loadArtifact("InvoiceAnchor").abi,
  registryAbi: loadArtifact("KeyRegistry").abi,
  // starknet-devnet's predeployed accounts for seed 0. Their keys are public test keys,
  // printed by devnet at startup. They must never be used on a real network.
  parties: {
    supplier: { name: "Supplier", ...DEVNET_ACCOUNTS[0] },
    buyer: { name: "Buyer", ...DEVNET_ACCOUNTS[1] },
    // Sends the parties' pool transactions to the network, as a paymaster would.
    paymaster: { name: "Paymaster", ...DEVNET_ACCOUNTS[2] },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(`Wrote ${OUT}`);
console.log({ pool, anchor, registry });
