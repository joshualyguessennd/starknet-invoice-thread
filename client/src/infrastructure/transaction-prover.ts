import { TransactionType, num, stark, transaction, type Account, type Call } from "starknet";
import { buildProofFacts } from "../../.strk20-sdk/utils/proof-facts.js";

/** An L2-to-L1 message the proven transaction sent. */
export type ProvenMessage = { fromAddress: string; toAddress: string; payload: string[] };

/**
 * A transaction run against a past block, with the facts a later transaction carries so the
 * chain can check it ran. Only its messages are public; its calldata never reaches the chain.
 */
export type ProvenTransaction = {
  baseBlock: number;
  proofFacts: string[];
  /** Absent where the node does not check proofs. */
  proof?: string;
  messages: ProvenMessage[];
};

export interface TransactionProver {
  /** Proves the account's calls as of `baseBlock`. Throws if they would revert there. */
  prove(account: Account, calls: Call[], baseBlock: number): Promise<ProvenTransaction>;
}

type TraceInvocation = {
  contract_address: string;
  messages?: { to_address: string; payload: string[] }[];
  calls?: TraceInvocation[];
};

/**
 * Stands in for the transaction prover on a devnet started with `--proof-mode none`: it
 * simulates the calls at the base block and builds the facts the real prover would, with no
 * proof. The node sees the calldata, viewing key included, so it is for local tests only.
 */
export class SimulatedTransactionProver implements TransactionProver {
  async prove(account: Account, calls: Call[], baseBlock: number): Promise<ProvenTransaction> {
    const [block, nonce, chainId] = await Promise.all([
      account.provider.getBlock(baseBlock),
      account.provider.getNonceForAddress(account.address, baseBlock),
      account.provider.getChainId(),
    ]);
    const { simulated_transactions } = await account.simulateTransaction(
      [{ type: TransactionType.INVOKE, payload: calls }],
      { blockIdentifier: baseBlock, nonce, skipValidate: true },
    );
    const trace = simulated_transactions[0]?.transaction_trace as
      { execute_invocation?: TraceInvocation | { revert_reason: string } } | undefined;
    const execution = trace?.execute_invocation;
    if (execution === undefined || "revert_reason" in execution) {
      throw new Error(execution?.revert_reason ?? "simulation returned no execution");
    }
    const messages = collectMessages(execution);
    if (messages.length !== 1) {
      throw new Error(`expected one message to prove, got ${messages.length}`);
    }
    const [message] = messages as [ProvenMessage];
    const [classHash, ...rest] = message.payload;
    return {
      baseBlock,
      proofFacts: buildProofFacts(
        message.fromAddress,
        classHash!,
        rest,
        BigInt(baseBlock),
        block.block_hash ?? "0x0",
        chainId,
      ),
      messages,
    };
  }
}

function collectMessages(invocation: TraceInvocation): ProvenMessage[] {
  return [
    ...(invocation.messages ?? []).map((message) => ({
      fromAddress: num.toHex(invocation.contract_address),
      toAddress: num.toHex(message.to_address),
      payload: message.payload.map((felt) => num.toHex(felt)),
    })),
    ...(invocation.calls ?? []).flatMap(collectMessages),
  ];
}

/** L2 gas the prover may spend running the transaction. Fees are zero: it never goes on chain. */
const PROVING_L2_GAS = 100_000_000n;

type ProveResult = {
  proof: string;
  proof_facts: string[];
  l2_to_l1_messages: { from_address: string; to_address: string; payload: string[] }[];
};

/**
 * Proves an account's calls with a transaction prover (`starknet_proveTransaction`): the
 * account signs a zero-fee invoke the prover runs against the base block and never sends.
 */
export class ServiceTransactionProver implements TransactionProver {
  constructor(private readonly proverUrl: string) {}

  async prove(account: Account, calls: Call[], baseBlock: number): Promise<ProvenTransaction> {
    const [nonce, chainId] = await Promise.all([
      account.provider.getNonceForAddress(account.address, baseBlock),
      account.provider.getChainId(),
    ]);
    const zero = { max_amount: 0n, max_price_per_unit: 0n };
    const resourceBounds = {
      l1_gas: zero,
      l2_gas: { max_amount: PROVING_L2_GAS, max_price_per_unit: 0n },
      l1_data_gas: zero,
    };
    const signature = await account.signer.signTransaction(calls, {
      walletAddress: account.address,
      chainId,
      cairoVersion: "1",
      version: "0x3",
      nonce,
      resourceBounds,
      tip: 0,
      paymasterData: [],
      accountDeploymentData: [],
      nonceDataAvailabilityMode: "L1",
      feeDataAvailabilityMode: "L1",
    });
    const hex = (bounds: typeof zero) => ({
      max_amount: num.toHex(bounds.max_amount),
      max_price_per_unit: num.toHex(bounds.max_price_per_unit),
    });
    const response = await fetch(this.proverUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "starknet_proveTransaction",
        params: {
          block_id: { block_number: baseBlock },
          transaction: {
            type: "INVOKE",
            version: "0x3",
            sender_address: account.address,
            calldata: transaction.getExecuteCalldata(calls, "1").map((felt) => num.toHex(felt)),
            signature: stark.formatSignature(signature),
            nonce: num.toHex(nonce),
            resource_bounds: {
              l1_gas: hex(resourceBounds.l1_gas),
              l2_gas: hex(resourceBounds.l2_gas),
              l1_data_gas: hex(resourceBounds.l1_data_gas),
            },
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
    if (body.result === undefined) {
      throw new Error(`the prover refused: ${JSON.stringify(body.error ?? body)}`);
    }
    return {
      baseBlock,
      proofFacts: body.result.proof_facts,
      proof: body.result.proof,
      messages: body.result.l2_to_l1_messages.map((message) => ({
        fromAddress: num.toHex(message.from_address),
        toAddress: num.toHex(message.to_address),
        payload: message.payload.map((felt) => num.toHex(felt)),
      })),
    };
  }
}
