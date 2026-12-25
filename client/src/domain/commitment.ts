import { ec, encode, hash, shortString } from "starknet";

/**
 * The payment commitment: the only trace of an invoice that reaches the chain.
 * Must match `domain::commitment::compute` in the Cairo contracts.
 */
const COMMITMENT_TAG = shortString.encodeShortString("InvoiceThread.commitment.v1");

export function computeCommitment(invoiceHash: string, blinding: string, attempt: number): string {
  if (BigInt(blinding) === 0n) {
    throw new Error("blinding must not be zero");
  }
  if (!Number.isInteger(attempt) || attempt < 0 || attempt > 0xffff_ffff) {
    throw new Error("attempt must be a u32");
  }
  return hash.computePoseidonHashOnElements([COMMITMENT_TAG, invoiceHash, blinding, attempt]);
}

/**
 * A fresh random blinding value. Uses the library's private-key generator, which draws a
 * uniformly random non-zero field element from the platform's secure random source.
 */
export function randomBlinding(): string {
  return encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));
}
