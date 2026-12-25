import { readFileSync } from "node:fs";
import {
  Account,
  type Call,
  CallData,
  Contract,
  RpcProvider,
  hash,
  num,
  shortString,
  stark,
  transaction,
} from "starknet";

process.loadEnvFile(new URL("../.env", import.meta.url));

const RPC_URL = requiredEnv("RPC_URL");
const PROVER_URL = process.env.PROVER_URL || "http://localhost:3000";
const PROOF_VALIDITY_BLOCKS = Number(process.env.PROOF_VALIDITY_BLOCKS || "1000");
// Devnet only mines a block per transaction, so the script creates the blocks it waits for.
const MINE_BLOCKS = process.env.MINE_BLOCKS === "true";
// Starknet accepts a proof only if its base block is at least 10 blocks old, and the prover
// only sees state written at least 10 blocks before the base block (starknet-privacy sdk README).
const BLOCK_BUFFER = 12;
// About 1M Cairo steps, the upper bound the prover README suggests.
const PROVING_L2_GAS = "0x5f5e100";

const provider = new RpcProvider({ nodeUrl: RPC_URL });
const account = new Account({
  provider,
  address: requiredEnv("ACCOUNT_ADDRESS"),
  signer: requiredEnv("ACCOUNT_PRIVATE_KEY"),
});

type ProveResult = {
  proof: string;
  proof_facts: string[];
  l2_to_l1_messages: { from_address: string; to_address: string; payload: string[] }[];
};

const contractAddress = process.env.PROVEN_CLAIM_ADDRESS || (await deployProvenClaim());
const contract = new Contract({
  abi: JSON.parse(readFileSync(artifactPath("contract_class"), "utf8")).abi,
  address: contractAddress,
  providerOrAccount: provider,
});
const classHash = await provider.getClassHashAt(contractAddress);
const deployBlock = await blockOfContractDeploy();

await waitForBlock(deployBlock + 2 * BLOCK_BUFFER);
const baseBlock = (await provider.getBlockNumber()) - BLOCK_BUFFER;
const claim = stark.randomAddress();
const otherClaim = num.toHex(BigInt(claim) + 1n);
log({ contractAddress, classHash, deployBlock, baseBlock, claim });

const provingStartedAt = Date.now();
const proved = await prove(claim, baseBlock);
log({ provingSeconds: (Date.now() - provingStartedAt) / 1000, proofBytes: proved.proof.length * 0.75 });
checkProofOutput(proved, claim, baseBlock);

const results = {
  "proof covering another claim is refused": await expectRefused(
    record(otherClaim, proved),
    "INVALID_PROOF_MSG"
  ),
  "no proof is refused": await expectRefused(record(claim), "EMPTY_PROOF_FACTS"),
  "proof covering the claim is recorded": await expectRecorded(record(claim, proved), claim, baseBlock),
};
log(results);
process.exit(Object.values(results).every(Boolean) ? 0 : 1);

async function deployProvenClaim(): Promise<string> {
  const { deploy } = await account.declareAndDeploy({
    contract: JSON.parse(readFileSync(artifactPath("contract_class"), "utf8")),
    casm: JSON.parse(readFileSync(artifactPath("compiled_contract_class"), "utf8")),
    constructorCalldata: CallData.compile({ proof_validity_blocks: PROOF_VALIDITY_BLOCKS }),
  });
  await provider.waitForTransaction(deploy.transaction_hash);
  return deploy.contract_address;
}

async function blockOfContractDeploy(): Promise<number> {
  // A contract that already existed is at least as old as the earliest block we can name.
  if (process.env.PROVEN_CLAIM_ADDRESS) return 0;
  const latest = await provider.getBlockNumber();
  for (let block = latest; block > latest - 200; block -= 1) {
    const classAtBlock = await provider.getClassHashAt(contractAddress, block).catch(() => undefined);
    if (classAtBlock === undefined) return block + 1;
  }
  throw new Error(`could not find the deploy block of ${contractAddress}`);
}

async function prove(claimToProve: string, block: number): Promise<ProveResult> {
  const calls: Call[] = [contract.populate("emit_claim", [claimToProve])];
  const nonce = await provider.getNonceForAddress(account.address, block);
  const zero = { max_amount: "0x0", max_price_per_unit: "0x0" };
  const resourceBounds = {
    l1_gas: zero,
    l2_gas: { max_amount: PROVING_L2_GAS, max_price_per_unit: "0x0" },
    l1_data_gas: zero,
  };
  const signature = await account.signer.signTransaction(calls, {
    walletAddress: account.address,
    chainId: await provider.getChainId(),
    cairoVersion: "1",
    version: "0x3",
    nonce,
    resourceBounds: {
      l1_gas: { max_amount: 0n, max_price_per_unit: 0n },
      l2_gas: { max_amount: BigInt(PROVING_L2_GAS), max_price_per_unit: 0n },
      l1_data_gas: { max_amount: 0n, max_price_per_unit: 0n },
    },
    tip: 0,
    paymasterData: [],
    accountDeploymentData: [],
    nonceDataAvailabilityMode: "L1",
    feeDataAvailabilityMode: "L1",
  });
  const response = await fetch(PROVER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "starknet_proveTransaction",
      params: {
        block_id: { block_number: block },
        transaction: {
          type: "INVOKE",
          version: "0x3",
          sender_address: account.address,
          calldata: transaction.getExecuteCalldata(calls, "1").map(num.toHex),
          signature: stark.formatSignature(signature),
          nonce: num.toHex(nonce),
          resource_bounds: resourceBounds,
          tip: "0x0",
          paymaster_data: [],
          account_deployment_data: [],
          nonce_data_availability_mode: "L1",
          fee_data_availability_mode: "L1",
        },
      },
    }),
  });
  const body = (await response.json()) as { result?: ProveResult; error?: unknown };
  if (!body.result) throw new Error(`prover refused: ${JSON.stringify(body.error ?? body)}`);
  return body.result;
}

// Checks the prover's output against what ProvenClaim.record_claim will require, so a refusal
// later on-chain can be told apart from a prover producing something else.
function checkProofOutput(proved: ProveResult, provedClaim: string, block: number): void {
  const expectedMessage = { from: BigInt(contractAddress), to: 0n, payload: [BigInt(classHash), BigInt(provedClaim)] };
  const messages = proved.l2_to_l1_messages.map((message) => ({
    from: BigInt(message.from_address),
    to: BigInt(message.to_address),
    payload: message.payload.map(BigInt),
  }));
  assertEqual("l2_to_l1_messages", messages, [expectedMessage]);

  // ProofFacts serialized: version, variant, program hash, output version, base block number,
  // base block hash, OS config hash, then the message hashes as a length-prefixed array.
  const facts = proved.proof_facts.map(BigInt);
  log({
    proofVersion: shortString.decodeShortString(num.toHex(facts[0])),
    programVariant: shortString.decodeShortString(num.toHex(facts[1])),
    virtualProgramHash: num.toHex(facts[2]),
    osOutputVersion: shortString.decodeShortString(num.toHex(facts[3])),
  });
  assertEqual("program_variant", facts[1], BigInt(shortString.encodeShortString("VIRTUAL_SNOS")));
  assertEqual("starknet_os_output_version", facts[3], BigInt(shortString.encodeShortString("VIRTUAL_SNOS0")));
  assertEqual("base_block_number", facts[4], BigInt(block));
  const expectedHash = BigInt(
    hash.computePoseidonHashOnElements([contractAddress, 0, 2, classHash, provedClaim])
  );
  assertEqual("message_to_l1_hashes", facts.slice(7), [1n, expectedHash]);
}

async function record(claimToRecord: string, proved?: ProveResult): Promise<string> {
  const options = proved ? { proofFacts: proved.proof_facts, proof: proved.proof } : {};
  const { transaction_hash } = await account.execute(contract.populate("record_claim", [claimToRecord]), options);
  const receipt = await provider.waitForTransaction(transaction_hash);
  if (!receipt.isSuccess()) {
    throw new Error(receipt.isReverted() ? receipt.value.revert_reason : `${transaction_hash} not accepted`);
  }
  return transaction_hash;
}

async function expectRefused(attempt: Promise<string>, expectedError: string): Promise<boolean> {
  try {
    log({ unexpectedlyAccepted: await attempt });
    return false;
  } catch (error) {
    const message = String(error);
    log({ expectedError, refusedWith: message.slice(0, 600) });
    return message.includes(shortString.encodeShortString(expectedError)) || message.includes(expectedError);
  }
}

async function expectRecorded(attempt: Promise<string>, recordedClaim: string, block: number): Promise<boolean> {
  try {
    const transactionHash = await attempt;
    const recordedBaseBlock = BigInt(await contract.call("get_claim", [recordedClaim]) as bigint);
    log({ transactionHash, recordedBaseBlock });
    return recordedBaseBlock === BigInt(block);
  } catch (error) {
    log({ recordFailed: String(error).slice(0, 2000) });
    return false;
  }
}

async function waitForBlock(target: number): Promise<void> {
  for (let latest = await provider.getBlockNumber(); latest < target; latest = await provider.getBlockNumber()) {
    log({ waitingForBlock: target, latest });
    if (MINE_BLOCKS) {
      await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_createBlock", params: {} }),
      });
    } else {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

function artifactPath(kind: "contract_class" | "compiled_contract_class"): URL {
  return new URL(`../target/dev/proven_claim_ProvenClaim.${kind}.json`, import.meta.url);
}

function assertEqual(field: string, actual: unknown, expected: unknown): void {
  const show = (value: unknown) => JSON.stringify(value, (_, inner) => (typeof inner === "bigint" ? num.toHex(inner) : inner));
  if (show(actual) !== show(expected)) {
    throw new Error(`prover output ${field}: expected ${show(expected)}, got ${show(actual)}`);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set in spikes/proven-claim/.env`);
  return value;
}

function log(entry: Record<string, unknown>): void {
  console.log(JSON.stringify(entry, (_, inner) => (typeof inner === "bigint" ? inner.toString() : inner)));
}
