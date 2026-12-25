import {
  CallData,
  ec,
  num,
  shortString,
  type BlockIdentifier,
  type ProviderInterface,
} from "starknet";
import type { ProofInvocation } from "../../.strk20-sdk/interfaces.js";
import { PrivacyPoolABI } from "../../.strk20-sdk/internal/abi.js";
import { extractExecuteViewCalldata } from "../../.strk20-sdk/internal/proof-invocation-factory.js";

// SNIP-12 (revision 1) constants of the pool's screening message, from
// packages/privacy/src/snip12.cairo in the pool repository.
const STARKNET_DOMAIN_TYPE_HASH =
  0x1ff2f602e42168014d405a94f75e8a93d640751d71d16311266e140d8b0a210n;
const DEPOSITOR_VALIDATION_TYPE_HASH =
  0x32d43b7372c9ea8a35daf12b02c5f6f74837910ecbaf2a3ecfe71fec901913dn;
const DOMAIN_NAME = BigInt(shortString.encodeShortString("Screening"));
const DOMAIN_VERSION = 2n;
const DOMAIN_REVISION = 1n;
const MESSAGE_PREFIX = BigInt(shortString.encodeShortString("StarkNet Message"));

const CLIENT_ACTIONS_TYPE = "core::array::Span::<privacy::actions::ClientAction>";

export type ScreeningSignature = { issued_at: number; sig_r: string; sig_s: string };

/**
 * Signs the depositor attestation a pool deployed with this screener key checks. It attests
 * every depositor: it is the screener of a pool we deploy ourselves, not a screening service.
 */
export class Strk20Screener {
  readonly publicKey: string;
  private readonly actions = new CallData(PrivacyPoolABI);

  constructor(private readonly privateKey: string) {
    this.publicKey = ec.starkCurve.getStarkKey(privateKey);
  }

  /** The attestation for an invocation that deposits, or null when nothing is deposited. */
  async attestationFor(
    invocation: ProofInvocation,
    node: ProviderInterface,
    block: BlockIdentifier,
  ): Promise<ScreeningSignature | null> {
    const depositor = this.depositor(invocation);
    if (depositor === null) {
      return null;
    }
    const { timestamp } = await node.getBlock(block);
    return this.sign(BigInt(await node.getChainId()), depositor, Number(timestamp));
  }

  private sign(chainId: bigint, depositor: bigint, issuedAt: number): ScreeningSignature {
    const hashMany = ec.starkCurve.poseidonHashMany;
    const messageHash = hashMany([
      MESSAGE_PREFIX,
      hashMany([STARKNET_DOMAIN_TYPE_HASH, DOMAIN_NAME, DOMAIN_VERSION, chainId, DOMAIN_REVISION]),
      BigInt(this.publicKey),
      hashMany([DEPOSITOR_VALIDATION_TYPE_HASH, depositor, BigInt(issuedAt)]),
    ]);
    const signature = ec.starkCurve.sign(num.toHex(messageHash), this.privateKey);
    return { issued_at: issuedAt, sig_r: num.toHex(signature.r), sig_s: num.toHex(signature.s) };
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
