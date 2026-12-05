import { Account as TongoAccount, parseCipherBalance } from "@fatsolutions/tongo-sdk";
import { Contract, type Abi, type AccountInterface, type Call, type ProviderInterface } from "starknet";
import type { PaymentRail } from "../application/ports.js";
import { sameFelt } from "../domain/felt.js";
import type { Invoice } from "../domain/invoice.js";
import type { PayTo } from "../domain/terms.js";
import type { StarknetInvoiceAnchor } from "./starknet-invoice-anchor.js";

type TongoPayTo = Extract<PayTo, { rail: "tongo" }>;

const TRANSFER_EVENT = "tongo::structs::events::TransferEvent";

type Point = { x: bigint; y: bigint };
/** The fields of Tongo's transfer event that this rail reads. */
type TransferEvent = { to: Point; transferBalance: { L: Point; R: Point } };

/**
 * Pays with a confidential Tongo transfer and anchors the commitment in the same multicall.
 *
 * What an observer sees: the paying Starknet account, both Tongo public keys, and that a
 * transfer and an anchor happened. What is hidden: the amount, and which invoice it paid.
 *
 * Each party holds a Tongo key separate from its Starknet account key. The payer must have
 * funded its Tongo balance beforehand; funding is a public deposit.
 */
export class TongoRail implements PaymentRail {
  private readonly tongo: TongoAccount;
  /** The ledger contract, used only to decode its events from a receipt. */
  private readonly ledgerEvents: Contract;

  constructor(
    private readonly opts: {
      provider: ProviderInterface;
      /** RPC URL. The Tongo SDK builds its own provider from it. */
      nodeUrl: string;
      anchor: StarknetInvoiceAnchor;
      /** Address of the Tongo ledger contract. */
      ledger: string;
      /** This party's Tongo private key. */
      tongoPrivateKey: string;
      /** This party's Starknet account. Needed to pay or fund; not to confirm receipt. */
      account?: AccountInterface;
    },
  ) {
    this.tongo = new TongoAccount(opts.tongoPrivateKey, opts.ledger, opts.nodeUrl);
    this.ledgerEvents = new Contract({
      abi: this.tongo.Tongo.abi as Abi,
      address: opts.ledger,
      providerOrAccount: opts.provider,
    });
  }

  /** What a payee puts in its invoice terms to be paid on this rail. */
  payTo(): TongoPayTo {
    const { x, y } = this.tongo.publicKey;
    return {
      rail: "tongo",
      ledger: this.opts.ledger,
      publicKey: { x: `0x${BigInt(x).toString(16)}`, y: `0x${BigInt(y).toString(16)}` },
    };
  }

  /** Converts a token amount to Tongo units, refusing amounts the ledger cannot represent. */
  async toUnits(tokenAmount: bigint): Promise<bigint> {
    const rate = await this.tongo.rate();
    if (tokenAmount % rate !== 0n) {
      throw new Error(`amount is not a multiple of the ledger's unit (${rate})`);
    }
    return tokenAmount / rate;
  }

  /** Spendable Tongo balance, in Tongo units. Incoming transfers count after a rollover. */
  async balance(): Promise<bigint> {
    return (await this.tongo.state()).balance;
  }

  /** Deposits tokens into this party's Tongo balance. Public: the amount is visible. */
  async fund(tokenAmount: bigint): Promise<string> {
    const account = this.requireAccount();
    const op = await this.tongo.fund({
      amount: await this.toUnits(tokenAmount),
      sender: account.address,
    });
    return this.execute(account, [...(op.approve ? [op.approve] : []), ...op.toCalldata()]);
  }

  async pay(invoice: Invoice, payTo: PayTo, commitment: string): Promise<string> {
    if (payTo.rail !== "tongo") {
      throw new Error(`this invoice asks to be paid on the ${payTo.rail} rail`);
    }
    if (!sameFelt(payTo.ledger, this.opts.ledger)) {
      throw new Error("this invoice asks to be paid on a different Tongo ledger");
    }
    const account = this.requireAccount();
    if (!sameFelt(account.address, invoice.payer)) {
      throw new Error("the paying account is not the invoice's payer");
    }
    const transfer = await this.tongo.transfer({
      amount: await this.toUnits(invoice.amount),
      to: { x: BigInt(payTo.publicKey.x), y: BigInt(payTo.publicKey.y) },
      sender: account.address,
    });
    return this.execute(account, [
      ...transfer.toCalldata(),
      this.opts.anchor.anchorPaymentCall(commitment),
    ]);
  }

  /** Decrypts this party's incoming transfers in that transaction and checks the amount. */
  async confirmReceived(invoice: Invoice, txHash: string, commitment: string): Promise<boolean> {
    const receipt = await this.opts.provider.getTransactionReceipt(txHash);
    if (!receipt.isSuccess() || !this.opts.anchor.anchoredAloneIn(receipt.value, commitment)) {
      return false;
    }
    const expected = await this.toUnits(invoice.amount);
    const mine = this.tongo.publicKey;

    // Read the transfer from the receipt and decrypt it here. The SDK's own event reader
    // (2.0.0) rejects events whose index in the block is 0.
    return this.ledgerEvents.parseEvents(receipt).some((parsed) => {
      const transfer = parsed[TRANSFER_EVENT] as TransferEvent | undefined;
      if (!transfer || BigInt(transfer.to.x) !== BigInt(mine.x)) {
        return false;
      }
      const cipher = parseCipherBalance(transfer.transferBalance);
      return this.tongo.decryptCipherBalance(cipher, expected) === expected;
    });
  }

  private requireAccount(): AccountInterface {
    if (!this.opts.account) {
      throw new Error("this rail was created without a Starknet account");
    }
    return this.opts.account;
  }

  private async execute(account: AccountInterface, calls: Call[]): Promise<string> {
    const { transaction_hash } = await account.execute(calls);
    const receipt = await this.opts.provider.waitForTransaction(transaction_hash);
    if (!receipt.isSuccess()) {
      throw new Error(`transaction ${transaction_hash} did not succeed`);
    }
    return transaction_hash;
  }
}
