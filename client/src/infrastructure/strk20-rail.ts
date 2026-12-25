import {
  Contract,
  hash,
  num,
  type AccountInterface,
  type Call,
  type ProviderInterface,
  type SignerInterface,
} from "starknet";
import {
  SetupRequirement,
  type CallAndProof,
  type PrivateTransfersInterface,
  type ProofProviderInterface,
} from "../../.strk20-sdk/interfaces.js";
import { PrivacyPoolABI } from "../../.strk20-sdk/internal/abi.js";
import { ContractDiscoveryProvider } from "../../.strk20-sdk/internal/contract-discovery.js";
import {
  PrivateTransfers,
  type PrivacyPoolContract,
} from "../../.strk20-sdk/internal/private-transfers.js";
import { ProofInvocationFactory } from "../../.strk20-sdk/internal/proof-invocation-factory.js";
import type { PaymentRail } from "../application/ports.js";
import { sameFelt } from "../domain/felt.js";
import type { Invoice } from "../domain/invoice.js";
import type { PayTo } from "../domain/terms.js";
import type { StarknetInvoiceAnchor } from "./starknet-invoice-anchor.js";

type Strk20PayTo = Extract<PayTo, { rail: "strk20" }>;

/** `EncNoteCreated { #[key] note_id, packed_value }`: keys are [selector, note id]. */
const ENC_NOTE_CREATED = BigInt(hash.getSelectorFromName("EncNoteCreated"));

const SUBMIT_ATTEMPTS = 3;

/** Always rediscover from the chain: no local note state to drift or to store. */
const STATELESS = { notes: "refresh", channels: "refresh" } as const;

/**
 * Pays with a private transfer inside a STRK20 privacy pool. In the same transaction the
 * pool calls the InvoiceAnchor contract, which records the commitment.
 *
 * What an observer sees: the account that submitted the transaction, that the pool was
 * used, and the commitment. What is hidden: payer, payee, amount, and which invoice.
 * Three earlier steps are public and are kept away from the payment for that reason:
 * registering a viewing key, depositing (the depositor and amount show), and opening a
 * channel to a payee (the payee's address shows, the payer's does not).
 */
export class Strk20Rail implements PaymentRail {
  private readonly transfers: PrivateTransfersInterface;
  private readonly pool: PrivacyPoolContract;

  constructor(
    private readonly opts: {
      provider: ProviderInterface;
      anchor: StarknetInvoiceAnchor;
      /** Address of the privacy pool contract. */
      pool: string;
      /** This party's Starknet account. It signs what gets proven. */
      account: AccountInterface;
      /**
       * Signs the pool actions on the account's behalf. Defaults to the account's own
       * signer, which signs a transaction hash. A connected wallet cannot do that and
       * needs a `CallSetSigner`.
       */
      authorizer?: SignerInterface;
      /** This party's viewing key for the pool, separate from its account key. */
      viewingKey: string;
      /** Produces the validity proof. A proving service, or a local stand-in on devnet. */
      prover: ProofProviderInterface;
      /**
       * The account that sends proven transactions to the network, in place of a paymaster.
       * Defaults to this party's own account, which shows that account using the pool.
       */
      submitter?: AccountInterface;
      /**
       * Resolves once the chain state a proof will read is old enough to be proven
       * against (about 10 blocks). Called before each proof.
       */
      settle?: () => Promise<void>;
    },
  ) {
    this.pool = new Contract({
      abi: PrivacyPoolABI,
      address: opts.pool,
      providerOrAccount: opts.provider,
    }).typedv2(PrivacyPoolABI) as PrivacyPoolContract;

    this.transfers = new PrivateTransfers({
      account: {
        address: opts.account.address,
        signer: opts.authorizer ?? opts.account.signer,
      },
      viewingKeyProvider: { getViewingKey: async () => BigInt(opts.viewingKey) },
      provingProvider: opts.prover,
      discoveryProvider: new ContractDiscoveryProvider(this.pool),
      proofInvocationFactory: new ProofInvocationFactory(),
      poolContractAddress: opts.pool,
    });
  }

  /** What a payee puts in its invoice terms to be paid on this rail. */
  payTo(): Strk20PayTo {
    return { rail: "strk20", pool: this.opts.pool };
  }

  /** True once an account's viewing key is published in the pool. Defaults to this party. */
  async isRegistered(address: string = this.opts.account.address): Promise<boolean> {
    return BigInt(await this.pool.get_public_key(address)) !== 0n;
  }

  /** Publishes this party's viewing key in the pool. Needed once, to pay or to be paid. */
  async register(): Promise<string> {
    await this.opts.settle?.();
    return this.submit((await this.transfers.build().register().execute()).callAndProof);
  }

  /** Moves tokens from this party's account into the pool. Public: the amount is visible. */
  async deposit(token: string, amount: bigint): Promise<string> {
    const { transaction_hash } = await this.opts.account.execute({
      contractAddress: token,
      entrypoint: "approve",
      // Hex strings, not bigints: a browser wallet receives the call as JSON.
      calldata: [this.opts.pool, num.toHex(amount), "0x0"],
    });
    await this.succeeded(transaction_hash);

    await this.opts.settle?.();
    const { callAndProof } = await this.transfers
      .build({ autoSetup: true, autoDiscover: STATELESS })
      .with(token)
      .deposit({ amount })
      .surplusTo(this.opts.account.address)
      .execute();
    return this.submit(callAndProof);
  }

  /**
   * Moves tokens out of the pool to a public address, by default this party's own account.
   * Public: the receiving address and the amount are visible, the withdrawing party is not.
   */
  async withdraw(
    token: string,
    amount: bigint,
    recipient: string = this.opts.account.address,
  ): Promise<string> {
    await this.opts.settle?.();
    // What is left of a note comes back to this party, which needs a channel to itself.
    // A party that has only ever been paid has none yet, so let the pool open it here.
    const { callAndProof } = await this.transfers
      .build({ autoSetup: true, autoSelectNotes: "naive", autoDiscover: STATELESS })
      .with(token)
      .withdraw({ recipient, amount })
      .surplusTo(this.opts.account.address)
      .execute();
    return this.submit(callAndProof);
  }

  /**
   * Opens this party's channel to a payee for a token. The payee's address is public in
   * this transaction, so do it when the contact is added rather than when paying: opening
   * it at payment time would put the payee's address next to the payment.
   */
  async openChannel(recipient: string, token: string): Promise<string> {
    await this.opts.settle?.();
    const { callAndProof } = await this.transfers
      .build({ autoDiscover: STATELESS })
      .setup(recipient)
      .with(token)
      .setup(recipient)
      .execute();
    return this.submit(callAndProof);
  }

  /** True when a payment to this recipient would not need to open a channel first. */
  async hasChannel(recipient: string, token: string): Promise<boolean> {
    if (!(await this.isRegistered()) || !(await this.isRegistered(recipient))) {
      return false;
    }
    return (await this.transfers.discoverRequirement(recipient, token)) === SetupRequirement.Ready;
  }

  /** This party's unspent balance of a token inside the pool. */
  async balance(token: string): Promise<bigint> {
    const { notes } = await this.transfers.discoverNotes({ tokens: [BigInt(token)] });
    return (notes.get(BigInt(token)) ?? []).reduce((sum, note) => sum + note.amount, 0n);
  }

  async pay(invoice: Invoice, payTo: PayTo, commitment: string): Promise<string> {
    if (payTo.rail !== "strk20") {
      throw new Error(`this invoice asks to be paid on the ${payTo.rail} rail`);
    }
    if (!sameFelt(payTo.pool, this.opts.pool)) {
      throw new Error("this invoice asks to be paid in a different pool");
    }
    if (!sameFelt(this.opts.account.address, invoice.payer)) {
      throw new Error("the paying account is not the invoice's payer");
    }
    if (!(await this.hasChannel(invoice.payee, invoice.token))) {
      throw new Error("no channel to the payee yet; open one before paying");
    }

    await this.opts.settle?.();
    const { callAndProof } = await this.transfers
      .build({ autoSelectNotes: "naive", autoDiscover: STATELESS })
      .with(invoice.token)
      .transfer({ recipient: invoice.payee, amount: invoice.amount })
      .surplusTo(this.opts.account.address)
      .done()
      .invoke(({ encNotes }) => {
        // The anchor binds the commitment to the note that pays the payee, so the note
        // cannot be claimed as the payment of another invoice.
        const toPayee = encNotes.filter(
          (note) =>
            sameFelt(num.toHex(note.recipient), invoice.payee) &&
            sameFelt(num.toHex(note.token), invoice.token) &&
            note.amount === invoice.amount,
        );
        if (toPayee.length !== 1) {
          throw new Error(`expected one note to the payee, the transfer creates ${toPayee.length}`);
        }
        return {
          contractAddress: this.opts.anchor.address,
          calldata: [commitment, num.toHex(toPayee[0]!.noteId)],
        };
      })
      .execute();
    return this.submit(callAndProof);
  }

  /**
   * Checks that the transaction created a note this party can decrypt, for the invoiced
   * amount and token, sent by the invoice's payer, and that the same transaction anchored
   * the commitment. The pool allows one external call per transaction, so one payment
   * cannot carry two commitments.
   *
   * Only unspent notes are found, so confirm before spending what was received.
   */
  async confirmReceived(invoice: Invoice, txHash: string, commitment: string): Promise<boolean> {
    const receipt = await this.opts.provider.getTransactionReceipt(txHash);
    if (!receipt.isSuccess() || !this.opts.anchor.anchoredAloneIn(receipt.value, commitment)) {
      return false;
    }
    const created = new Set(
      receipt.value.events
        .filter(
          (event) =>
            sameFelt(event.from_address, this.opts.pool) &&
            event.keys[0] !== undefined &&
            BigInt(event.keys[0]) === ENC_NOTE_CREATED &&
            event.keys[1] !== undefined,
        )
        .map((event) => BigInt(event.keys[1]!)),
    );

    const { notes } = await this.transfers.discoverNotes({ tokens: [BigInt(invoice.token)] });
    return (notes.get(BigInt(invoice.token)) ?? []).some(
      (note) =>
        created.has(BigInt(note.id)) &&
        note.amount === invoice.amount &&
        sameFelt(`0x${BigInt(note.sender).toString(16)}`, invoice.payer),
    );
  }

  private async submit({ call, proof }: CallAndProof): Promise<string> {
    const sender = this.opts.submitter ?? this.opts.account;
    // A shared submitter can be used by another party at the same moment, and the two
    // transactions then pick the same nonce. The proof does not depend on the submitter's
    // nonce, so sending again is safe.
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { transaction_hash } = await sender.execute(call as Call, {
          proofFacts: proof.proofFacts,
          ...(proof.data === undefined ? {} : { proof: proof.data }),
        });
        await this.succeeded(transaction_hash);
        return transaction_hash;
      } catch (cause) {
        if (attempt === SUBMIT_ATTEMPTS || !/nonce/i.test(String(cause))) {
          throw cause;
        }
      }
    }
  }

  private async succeeded(txHash: string): Promise<void> {
    const receipt = await this.opts.provider.waitForTransaction(txHash);
    if (!receipt.isSuccess()) {
      const reason = receipt.isReverted() ? receipt.value.revert_reason : "not accepted";
      throw new Error(`transaction ${txHash} did not succeed: ${reason}`);
    }
  }
}
