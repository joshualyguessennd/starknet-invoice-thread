import { Contract, num, type Abi, type Account } from "starknet";
import type { IncomeAttestor } from "../application/ports.js";
import { sameFelt } from "../domain/felt.js";
import {
  incomeClaimHash,
  toCairoIncomeClaim,
  type IncomeClaim,
  type PaidInvoice,
} from "../domain/income.js";
import type { ProvenTransaction, TransactionProver } from "./transaction-prover.js";

/**
 * Blocks between the proof's base block and the chain tip. The prover reads state as of the
 * base block, and the chain can only check a block hash old enough to be stored.
 */
const BASE_BLOCK_LAG = 10;

/**
 * The payee's IncomeAttestor. `attest` runs only inside the prover, with the viewing key in
 * its calldata; the chain sees the claim hash in the message the proof carries, never the key.
 */
export class StarknetIncomeAttestor implements IncomeAttestor {
  private readonly contract: Contract;

  constructor(
    private readonly account: Account,
    readonly address: string,
    abi: Abi,
    private readonly viewingKey: string,
    private readonly prover: TransactionProver,
  ) {
    this.contract = new Contract({ abi, address, providerOrAccount: account });
  }

  async attest(invoices: PaidInvoice[], claim: IncomeClaim): Promise<string> {
    const tip = await this.blockNumber();
    const proven = await this.prover.prove(
      this.account,
      [this.contract.populate("attest", [this.viewingKey, invoices, toCairoIncomeClaim(claim)])],
      Math.max(tip - BASE_BLOCK_LAG, 0),
    );
    const claimHash = incomeClaimHash(claim);
    await this.checkProvesClaim(proven, claimHash);
    const { transaction_hash } = await this.account.execute(
      this.contract.populate("record_claim", [claimHash]),
      {
        proofFacts: proven.proofFacts,
        ...(proven.proof === undefined ? {} : { proof: proven.proof }),
      },
    );
    const receipt = await this.account.provider.waitForTransaction(transaction_hash);
    if (!receipt.isSuccess()) {
      throw new Error(
        `record_claim failed: ${receipt.isReverted() ? receipt.value.revert_reason : "rejected"}`,
      );
    }
    return transaction_hash;
  }

  async claimBaseBlock(claimHash: string): Promise<number | null> {
    const block = Number(await this.contract.call("get_claim", [claimHash]));
    return block === 0 ? null : block;
  }

  async blockNumber(): Promise<number> {
    return (await this.account.provider.getBlockLatestAccepted()).block_number;
  }

  /** Refuses a proof of anything but this claim, before paying to record it. */
  private async checkProvesClaim(proven: ProvenTransaction, claimHash: string): Promise<void> {
    const classHash = await this.account.provider.getClassHashAt(this.address);
    const [message] = proven.messages;
    const proves =
      proven.messages.length === 1 &&
      message !== undefined &&
      sameFelt(message.fromAddress, this.address) &&
      BigInt(message.toAddress) === 0n &&
      message.payload.length === 2 &&
      sameFelt(message.payload[0]!, classHash) &&
      sameFelt(message.payload[1]!, num.toHex(claimHash));
    if (!proves) {
      throw new Error("the proof is not of this claim");
    }
  }
}
