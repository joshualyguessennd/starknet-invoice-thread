import {
  Contract,
  hash,
  num,
  type Abi,
  type Call,
  type CairoCustomEnum,
  type CairoOption,
  type ProviderInterface,
  type SuccessfulTransactionReceiptResponse,
} from "starknet";
import type { InvoiceAnchorReader } from "../application/ports.js";
import type { AnchorRecord, Rail } from "../domain/anchor.js";
import { toCairoInvoice, type Invoice, type SignedInvoice } from "../domain/invoice.js";
import { toCairoReceipt, type SignedReceipt } from "../domain/receipt.js";

type RawAnchorRecord = { rail: CairoCustomEnum; anchored_at: bigint; block_number: bigint };

const RAILS: readonly Rail[] = ["Strk20", "Direct"];

/** `PaymentAnchored { #[key] commitment, rail, payer }`: keys are [selector, commitment]. */
const PAYMENT_ANCHORED = BigInt(hash.getSelectorFromName("PaymentAnchored"));

function toAnchorRecord(option: CairoOption<RawAnchorRecord>): AnchorRecord | null {
  if (!option.isSome()) {
    return null;
  }
  const raw = option.unwrap() as RawAnchorRecord;
  const rail = raw.rail.activeVariant() as Rail;
  if (!RAILS.includes(rail)) {
    throw new Error(`unknown rail returned by the contract: ${rail}`);
  }
  return { rail, anchoredAt: Number(raw.anchored_at), blockNumber: Number(raw.block_number) };
}

/** The InvoiceAnchor contract on a Starknet network. Read-only. */
export class StarknetInvoiceAnchor implements InvoiceAnchorReader {
  private readonly contract: Contract;
  private cachedChainId: string | undefined;

  constructor(
    private readonly provider: ProviderInterface,
    readonly address: string,
    abi: Abi,
  ) {
    this.contract = new Contract({ abi, address, providerOrAccount: provider });
  }

  async chainId(): Promise<string> {
    this.cachedChainId ??= await this.provider.getChainId();
    return this.cachedChainId;
  }

  async verifyInvoice(signed: SignedInvoice): Promise<boolean> {
    return Boolean(
      await this.contract.call("verify_invoice", [toCairoInvoice(signed.invoice), signed.signature]),
    );
  }

  async verifyReceipt(signed: SignedReceipt, payee: string): Promise<boolean> {
    return Boolean(
      await this.contract.call("verify_receipt", [
        toCairoReceipt(signed.receipt),
        payee,
        signed.signature,
      ]),
    );
  }

  async verifyOpening(
    invoice: Invoice,
    blinding: string,
    attempt: number,
  ): Promise<AnchorRecord | null> {
    const result = await this.contract.call("verify_opening", [
      toCairoInvoice(invoice),
      blinding,
      attempt,
    ]);
    return toAnchorRecord(result as CairoOption<RawAnchorRecord>);
  }

  /** The commitment a pool note is bound to, or null if the note is not bound. */
  async noteBinding(noteId: string): Promise<string | null> {
    const commitment = BigInt((await this.contract.call("get_note_binding", [noteId])) as bigint);
    return commitment === 0n ? null : num.toHex(commitment);
  }

  /** The invoice hash as the contract computes it. For checking the client agrees. */
  async invoiceHash(invoice: Invoice): Promise<string> {
    const result = await this.contract.call("invoice_hash", [toCairoInvoice(invoice)]);
    return `0x${BigInt(result as bigint).toString(16)}`;
  }

  /**
   * True when this transaction anchored exactly one commitment, and it is this one. A
   * transaction that anchors several could pass one payment off as paying several invoices.
   */
  anchoredAloneIn(receipt: SuccessfulTransactionReceiptResponse, commitment: string): boolean {
    const anchored = receipt.events.filter(
      (event) =>
        BigInt(event.from_address) === BigInt(this.address) &&
        event.keys[0] !== undefined &&
        BigInt(event.keys[0]) === PAYMENT_ANCHORED,
    );
    const [only] = anchored;
    return (
      anchored.length === 1 &&
      only?.keys[1] !== undefined &&
      BigInt(only.keys[1]) === BigInt(commitment)
    );
  }

  /** The call that anchors a commitment on the direct rail, for use in a multicall. */
  anchorPaymentCall(commitment: string): Call {
    return this.contract.populate("anchor_payment", [commitment]);
  }
}
