import { sameFelt } from "../domain/felt.js";
import { incomeClaimHash, type IncomeClaim } from "../domain/income.js";
import type { IncomeAttestorReader } from "./ports.js";

/** What a checker, such as a lender, asks of a payee's income. */
export type IncomeRequirement = {
  payee: string;
  token: string;
  /** The claim's period must lie inside this one. */
  periodStart: number;
  periodEnd: number;
  minimum: bigint;
  /** At most this share of the income from one payer, in basis points. */
  maxPayerShareBps?: number;
  /** The proof read the pool at most this many blocks ago. */
  maxAgeBlocks?: number;
};

/**
 * True when the payee's claim meets the requirement and a proof recorded it. The claim says
 * nothing about payments after the proof's base block, hence `maxAgeBlocks`.
 */
export async function verifyIncome(
  attestor: IncomeAttestorReader,
  claim: IncomeClaim,
  requirement: IncomeRequirement,
): Promise<boolean> {
  const meets =
    sameFelt(claim.payee, requirement.payee) &&
    sameFelt(claim.token, requirement.token) &&
    claim.periodStart >= requirement.periodStart &&
    claim.periodEnd <= requirement.periodEnd &&
    claim.threshold >= requirement.minimum &&
    (requirement.maxPayerShareBps === undefined ||
      claim.maxPayerShareBps <= requirement.maxPayerShareBps);
  if (!meets) {
    return false;
  }
  const baseBlock = await attestor.claimBaseBlock(incomeClaimHash(claim));
  if (baseBlock === null) {
    return false;
  }
  return (
    requirement.maxAgeBlocks === undefined ||
    (await attestor.blockNumber()) - baseBlock <= requirement.maxAgeBlocks
  );
}
