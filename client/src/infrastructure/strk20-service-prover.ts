import type { BlockIdentifier, ProviderInterface, constants } from "starknet";
import type {
  Proof,
  ProofInvocation,
  ProofInvocationFactoryDetails,
  ProofProviderInterface,
} from "../../.strk20-sdk/interfaces.js";
import { getDefaultProofDetails } from "../../.strk20-sdk/internal/proof-invocation-factory.js";
import { ProvingService } from "../../.strk20-sdk/internal/proving-service.js";
import type { Strk20Screener } from "./strk20-screener.js";

/** Blocks between the base block and the tip, so the chain can check the base block's hash. */
const BASE_BLOCK_LAG = 10;
/** A proof takes 2 to 5 minutes on a local prover that swaps. */
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;

/**
 * Proves pool transactions with a transaction prover (`starknet_proveTransaction`), such as
 * the one run locally from StarkWare's image, and signs deposits as the pool's screener.
 * For a pool we deploy with our own screener key; StarkWare's pool needs its screening service.
 */
export class Strk20ServiceProver implements ProofProviderInterface {
  private readonly service: ProvingService;

  constructor(
    proverUrl: string,
    private readonly node: ProviderInterface,
    private readonly chainId: constants.StarknetChainId,
    private readonly pool: string,
    private readonly screener: Strk20Screener,
  ) {
    this.service = new ProvingService({ baseUrl: proverUrl, requestTimeoutMs: REQUEST_TIMEOUT_MS });
  }

  async getDefaultDetails(): Promise<ProofInvocationFactoryDetails> {
    const nonce = BigInt(await this.node.getNonceForAddress(this.pool, "latest"));
    return { ...getDefaultProofDetails(this.chainId), nonce };
  }

  async prove(invocation: ProofInvocation, block?: BlockIdentifier): Promise<Proof> {
    const baseBlock = block ?? Math.max((await this.node.getBlockNumber()) - BASE_BLOCK_LAG, 0);
    const result = await this.service.proveTransaction(baseBlock, invocation);
    const poolMessage = result.l2_to_l1_messages.find(
      (message) => BigInt(message.from_address) === BigInt(invocation.sender_address),
    );
    const signature = await this.screener.attestationFor(invocation, this.node, baseBlock);
    return {
      data: result.proof,
      output: poolMessage?.payload ?? [],
      proofFacts: result.proof_facts ?? [],
      ...(signature === null ? {} : { additionalData: { signature } }),
    };
  }
}
