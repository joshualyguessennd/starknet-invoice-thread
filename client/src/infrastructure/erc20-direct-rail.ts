import { cairo, hash, type AccountInterface, type ProviderInterface } from "starknet";
import type { PaymentRail } from "../application/ports.js";
import { sameFelt } from "../domain/felt.js";
import type { Invoice } from "../domain/invoice.js";
import type { PayTo } from "../domain/terms.js";
import type { StarknetInvoiceAnchor } from "./starknet-invoice-anchor.js";

const TRANSFER_SELECTOR = hash.getSelectorFromName("Transfer");

/**
 * Pays with a plain ERC-20 transfer and anchors the commitment in the same multicall.
 *
 * This rail is NOT private: sender, receiver and amount are public. It exists so the whole
 * invoice flow can run on a local devnet, and as the shape the private rails follow.
 */
export class Erc20DirectRail implements PaymentRail {
  constructor(
    private readonly provider: ProviderInterface,
    private readonly anchor: StarknetInvoiceAnchor,
    /** The payer's account. Omit on the payee's side, which only confirms receipt. */
    private readonly payer?: AccountInterface,
  ) {}

  async pay(invoice: Invoice, payTo: PayTo, commitment: string): Promise<string> {
    if (payTo.rail !== "erc20") {
      throw new Error(`this invoice asks to be paid on the ${payTo.rail} rail`);
    }
    if (!this.payer) {
      throw new Error("this rail was created without a payer account");
    }
    if (!sameFelt(this.payer.address, invoice.payer)) {
      throw new Error("the paying account is not the invoice's payer");
    }
    const { transaction_hash } = await this.payer.execute([
      {
        contractAddress: invoice.token,
        entrypoint: "transfer",
        calldata: [invoice.payee, cairo.uint256(invoice.amount)],
      },
      this.anchor.anchorPaymentCall(commitment),
    ]);
    const receipt = await this.provider.waitForTransaction(transaction_hash);
    if (!receipt.isSuccess()) {
      throw new Error(`payment transaction ${transaction_hash} did not succeed`);
    }
    return transaction_hash;
  }

  async confirmReceived(invoice: Invoice, txHash: string, commitment: string): Promise<boolean> {
    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt.isSuccess() || !this.anchor.anchoredAloneIn(receipt.value, commitment)) {
      return false;
    }
    return receipt.value.events.some((event) => {
      if (!sameFelt(event.from_address, invoice.token)) {
        return false;
      }
      const [selector, ...indexed] = event.keys;
      if (selector === undefined || !sameFelt(selector, TRANSFER_SELECTOR)) {
        return false;
      }
      // Standard layout is keys [from, to] and data [amount.low, amount.high]; older tokens
      // put everything in data. Reading keys then data covers both.
      const [from, to, low, high] = [...indexed, ...event.data];
      if (from === undefined || to === undefined || low === undefined || high === undefined) {
        return false;
      }
      const amount = BigInt(low) + (BigInt(high) << 128n);
      return (
        sameFelt(from, invoice.payer) && sameFelt(to, invoice.payee) && amount === invoice.amount
      );
    });
  }
}
