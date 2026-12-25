import { Contract, type ProviderInterface } from "starknet";
import type { PoolIncomeSource } from "../application/ports.js";
import { PrivacyPoolABI } from "../../.strk20-sdk/internal/abi.js";
import {
  compute_channel_key,
  compute_note_id,
  encryptions,
} from "../../.strk20-sdk/utils/index.js";
import { computeCommitment } from "../domain/commitment.js";
import { sameFelt } from "../domain/felt.js";
import type { PaidInvoiceEvidence } from "../domain/income.js";
import { toCairoInvoice, type SignedInvoice } from "../domain/invoice.js";
import type { PaymentNotice } from "../domain/payment.js";
import type { StarknetInvoiceAnchor } from "./starknet-invoice-anchor.js";

type Channel = { index: number; key: bigint };

const OPEN_NOTE_SALT = 1n;
const U128 = 1n << 128n;

/**
 * Reads the payee's side of the pool with its viewing key, the way `IncomeAttestor` does, to
 * build the attestor's inputs. Everything here runs on the payee's machine; the key never
 * leaves it except inside a proof.
 */
export class PoolIncomeReader implements PoolIncomeSource {
  private readonly pool: Contract;
  private channels: Map<bigint, Channel> | undefined;

  constructor(
    provider: ProviderInterface,
    poolAddress: string,
    private readonly anchor: StarknetInvoiceAnchor,
    private readonly payee: string,
    private readonly viewingKey: string,
  ) {
    this.pool = new Contract({
      abi: PrivacyPoolABI,
      address: poolAddress,
      providerOrAccount: provider,
    });
  }

  /** Finds the pool note bound to this payment, in the payee's channel from the payer. */
  async paidInvoice(signed: SignedInvoice, notice: PaymentNotice): Promise<PaidInvoiceEvidence> {
    const { invoice } = signed;
    if (!sameFelt(invoice.payee, this.payee)) {
      throw new Error("invoice is not to this payee");
    }
    const channel =
      (await this.incomingChannels(false)).get(BigInt(invoice.payer)) ??
      (await this.incomingChannels(true)).get(BigInt(invoice.payer));
    if (channel === undefined) {
      throw new Error("no pool channel from this payer");
    }
    const commitment = computeCommitment(notice.invoiceHash, notice.blinding, notice.attempt);
    const token = BigInt(invoice.token);
    for (let index = 0; ; index += 1) {
      const noteId = compute_note_id(channel.key, token, index);
      const packed = await this.packedValue(noteId);
      if (packed === 0n) {
        throw new Error("no pool note is bound to this payment");
      }
      const bound = await this.anchor.noteBinding(`0x${noteId.toString(16)}`);
      if (bound !== null && sameFelt(bound, commitment)) {
        return {
          input: {
            invoice: toCairoInvoice(invoice),
            blinding: notice.blinding,
            attempt: notice.attempt,
            channel_index: channel.index,
            note_index: index,
          },
          payer: invoice.payer,
          amount: noteAmount(packed, channel.key, token, index),
        };
      }
    }
  }

  /** What the payee sent this payer in the pool, summed as `IncomeAttestor` nets it out. */
  async sentTo(payer: string, token: string): Promise<bigint> {
    const payerPublicKey = BigInt(await this.pool.get_public_key(payer));
    const key = compute_channel_key(
      BigInt(this.payee),
      BigInt(this.viewingKey),
      BigInt(payer),
      payerPublicKey,
    );
    let sent = 0n;
    for (let index = 0; ; index += 1) {
      const packed = await this.packedValue(compute_note_id(key, BigInt(token), index));
      if (packed === 0n) {
        return sent;
      }
      sent += noteAmount(packed, key, BigInt(token), index);
    }
  }

  /** The payee's incoming channels by sender. One per sender, as the pool allows. */
  private async incomingChannels(refresh: boolean): Promise<Map<bigint, Channel>> {
    if (this.channels === undefined || refresh) {
      const count = Number(await this.pool.get_num_of_channels(this.payee));
      const channels = new Map<bigint, Channel>();
      for (let index = 0; index < count; index += 1) {
        const info = await this.pool.get_channel_info(this.payee, index);
        const { key, sender } = encryptions.decryptChannelInfo(info, this.viewingKey);
        channels.set(sender, { index, key });
      }
      this.channels = channels;
    }
    return this.channels;
  }

  private async packedValue(noteId: bigint): Promise<bigint> {
    const note = (await this.pool.get_note(noteId)) as { packed_value: bigint };
    return BigInt(note.packed_value);
  }
}

/** A note's amount. Matches `pool_crypto::note_amount`. */
function noteAmount(packed: bigint, channelKey: bigint, token: bigint, index: number): bigint {
  if (packed / U128 === OPEN_NOTE_SALT) {
    return packed % U128;
  }
  return encryptions.decryptNoteAmount(packed, channelKey, token, index).amount;
}
