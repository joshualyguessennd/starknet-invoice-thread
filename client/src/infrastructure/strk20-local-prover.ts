import type { BlockIdentifier } from "starknet";
import type { Proof, ProofInvocation } from "../../.strk20-sdk/interfaces.js";
import { CallMockProofProvider } from "../../.strk20-sdk/internal/mock-proving.js";
import { Strk20Screener } from "./strk20-screener.js";

/**
 * The screener key a local pool is deployed with. On a real network a screening service
 * holds this key and decides which depositors to attest; here it is a public test value
 * so that deposits into a devnet pool can be attested without that service.
 */
export const LOCAL_SCREENER_PRIVATE_KEY = "0xCAFEBABE";
const screener = new Strk20Screener(LOCAL_SCREENER_PRIVATE_KEY);
export const LOCAL_SCREENER_PUBLIC_KEY = screener.publicKey;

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
  override async prove(invocation: ProofInvocation, block?: BlockIdentifier): Promise<Proof> {
    const proof = await super.prove(invocation, block);
    const signature = await screener.attestationFor(invocation, this.node, block ?? "latest");
    return signature === null ? proof : { ...proof, additionalData: { signature } };
  }
}
