import {
  CallData,
  ec,
  num,
  shortString,
  type BlockIdentifier,
  type ProviderInterface,
} from "starknet";
import type { Proof, ProofInvocation } from "../../.strk20-sdk/interfaces.js";
import { PrivacyPoolABI } from "../../.strk20-sdk/internal/abi.js";
import { CallMockProofProvider } from "../../.strk20-sdk/internal/mock-proving.js";
import { extractExecuteViewCalldata } from "../../.strk20-sdk/internal/proof-invocation-factory.js";

/**
 * The screener key a local pool is deployed with. On a real network a screening service
 * holds this key and decides which depositors to attest; here it is a public test value
 * so that deposits into a devnet pool can be attested without that service.
 */
export const LOCAL_SCREENER_PRIVATE_KEY = "0xCAFEBABE";
export const LOCAL_SCREENER_PUBLIC_KEY = ec.starkCurve.getStarkKey(LOCAL_SCREENER_PRIVATE_KEY);

// SNIP-12 (revision 1) constants of the pool's screening message, from
// packages/privacy/src/snip12.cairo in the pool repository.
const STARKNET_DOMAIN_TYPE_HASH = 0x1ff2f602e42168014d405a94f75e8a93d640751d71d16311266e140d8b0a210n;
const DEPOSITOR_VALIDATION_TYPE_HASH =
  0x32d43b7372c9ea8a35daf12b02c5f6f74837910ecbaf2a3ecfe71fec901913dn;
const DOMAIN_NAME = BigInt(shortString.encodeShortString("Screening"));
const DOMAIN_VERSION = 2n;
const DOMAIN_REVISION = 1n;
const MESSAGE_PREFIX = BigInt(shortString.encodeShortString("StarkNet Message"));

const CLIENT_ACTIONS_TYPE = "core::array::Span::<privacy::actions::ClientAction>";

function attest(chainId: bigint, depositor: bigint, issuedAt: number) {
  const hashMany = ec.starkCurve.poseidonHashMany;
  const screener = BigInt(LOCAL_SCREENER_PUBLIC_KEY);
  const messageHash = hashMany([
    MESSAGE_PREFIX,
    hashMany([STARKNET_DOMAIN_TYPE_HASH, DOMAIN_NAME, DOMAIN_VERSION, chainId, DOMAIN_REVISION]),
    screener,
    hashMany([DEPOSITOR_VALIDATION_TYPE_HASH, depositor, BigInt(issuedAt)]),
  ]);
  const signature = ec.starkCurve.sign(num.toHex(messageHash), LOCAL_SCREENER_PRIVATE_KEY);
  return { issued_at: issuedAt, sig_r: num.toHex(signature.r), sig_s: num.toHex(signature.s) };
}

/**
 * Stands in for the pool's proving service on a local devnet started with
 * `--proof-mode none`. It runs the pool's own compile step against the node and returns
 * its output with no zero-knowledge proof, which such a devnet accepts. It also plays the
 * screener for deposits.
 *
 * Nothing here is private or sound: the node sees the viewing key and the plain actions,
 * and a real network rejects the result. It exists so the rest of the flow can run locally.
 */
export class Strk20LocalProver extends CallMockProofProvider {
  private readonly actions = new CallData(PrivacyPoolABI);

  override async prove(invocation: ProofInvocation, block?: BlockIdentifier): Promise<Proof> {
    const proof = await super.prove(invocation, block);
    const depositor = this.depositor(invocation);
    if (depositor === null) {
      return proof;
    }
    const node: ProviderInterface = this.node;
    const { timestamp } = await node.getBlock(block ?? "latest");
    const signature = attest(BigInt(await node.getChainId()), depositor, Number(timestamp));
    return { ...proof, additionalData: { signature } };
  }

  /** The account whose deposit needs an attestation, or null when nothing is deposited. */
  private depositor(invocation: ProofInvocation): bigint | null {
    // Inner calldata is [user address, viewing key, ...client actions].
    const inner = extractExecuteViewCalldata(invocation.calldata as string[]);
    const [user] = inner;
    if (user === undefined || inner.length < 3) {
      return null;
    }
    const decoded = this.actions.decodeParameters(CLIENT_ACTIONS_TYPE, inner.slice(2)) as {
      activeVariant(): string;
    }[];
    return decoded.some((action) => action.activeVariant() === "Deposit") ? BigInt(user) : null;
  }
}
