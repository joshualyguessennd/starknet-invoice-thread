import { auditPayment, type AuditResult } from "@client/application/audit-payment";
import { issueInvoice } from "@client/application/issue-invoice";
import { issueReceipt } from "@client/application/issue-receipt";
import { Mailbox, MailboxState, type Relay } from "@client/application/mailbox";
import { payInvoice } from "@client/application/pay-invoice";
import { generateDeviceKey, type DeviceKeyPair } from "@client/domain/envelope";
import { SignedInvoice, invoiceHash } from "@client/domain/invoice";
import { inboxTopic } from "@client/domain/message";
import { PaymentNotice } from "@client/domain/payment";
import { SignedReceipt } from "@client/domain/receipt";
import { AccountSigner } from "@client/infrastructure/account-signer";
import { HttpRelay } from "@client/infrastructure/http-relay";
import { StarknetInvoiceAnchor } from "@client/infrastructure/starknet-invoice-anchor";
import { StarknetKeyRegistry } from "@client/infrastructure/starknet-key-registry";
import { Strk20LocalProver } from "@client/infrastructure/strk20-local-prover";
import { Strk20Rail } from "@client/infrastructure/strk20-rail";
import { CallSetSigner } from "@client/infrastructure/call-set-signer";
import {
  Account,
  RpcProvider,
  ec,
  encode,
  num,
  type Abi,
  type AccountInterface,
  type constants,
} from "starknet";
import { z } from "zod";
import deployment from "./generated/local.json";
import { connectWallet, listWallets, type Connection, type DevnetAccount } from "./wallet";

/** Which side of one invoice an account is on. */
export type Role = "supplier" | "buyer";

const STRK_UNIT = 10n ** 18n;
const RPC_URL = `${location.origin}/rpc`;
const RELAY_URL = `${location.origin}/relay`;

const randomHex = () => encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));
/** A pool viewing key must be at most half the curve order; 124 random bits is well inside. */
const randomViewingKey = () => randomHex().slice(0, 33);
export const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
export const formatStrk = (amount: bigint) => {
  const whole = amount / STRK_UNIT;
  const milli = ((amount % STRK_UNIT) / 10n ** 15n).toString().padStart(3, "0");
  return `${whole}${milli === "000" ? "" : `.${milli.replace(/0+$/, "")}`} STRK`;
};

/** One invoice as one party sees it. */
const ThreadItem = z.object({
  hash: z.string(),
  invoice: SignedInvoice,
  notice: PaymentNotice.optional(),
  receipt: SignedReceipt.optional(),
});
export type ThreadItem = z.infer<typeof ThreadItem> & { audit?: AuditResult };

/** What a party keeps between page loads. Demo only: a real app must encrypt this. */
const Saved = z.object({
  device: z.object({ deviceId: z.string(), privateKey: z.string(), encPubkey: z.string() }),
  viewingKey: z.string(),
  mailbox: MailboxState.optional(),
  items: z.array(ThreadItem).default([]),
});
type Saved = z.infer<typeof Saved>;

/** Something an outside observer could see, with what it does and does not reveal. */
export type Observation = {
  at: number;
  where: "relay" | "chain";
  title: string;
  visible: string[];
  hidden: string[];
};

type Observe = (observation: Omit<Observation, "at">) => void;

/** Where an account stands on the public steps that have to happen before any payment. */
export type Status = {
  /** This browser's device key is registered, so it can exchange messages. */
  device: boolean;
  /** This account has joined the pool. */
  joined: boolean;
  /** Unspent balance inside the pool, in STRK's smallest unit. */
  balance: bigint;
  /** STRK in the account itself, outside the pool. */
  wallet: bigint;
  /** For each payee of an unpaid invoice: what is left before it can be paid privately. */
  payees: Record<string, "ready" | "needs-channel" | "not-in-pool">;
};

const listeners = new Set<(observation: Observation) => void>();
const observe: Observe = (observation) => {
  const stamped = { ...observation, at: Date.now() };
  listeners.forEach((listener) => listener(stamped));
};

/** Subscribes to what an outsider could see of this browser's actions. Returns unsubscribe. */
export function onObservation(listener: (observation: Observation) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const felt = (value: string) => num.toHex(BigInt(value));
const same = (a: string, b: string) => BigInt(a) === BigInt(b);

// starknet-devnet's predeployed accounts. Their keys are public test keys.
const DEVNET_ACCOUNTS: DevnetAccount[] = [
  { ...deployment.parties.supplier, name: "Devnet account 1" },
  { ...deployment.parties.buyer, name: "Devnet account 2" },
];
const PAYMASTER = deployment.parties.paymaster;

const provider = new RpcProvider({ nodeUrl: RPC_URL, transactionRetryIntervalFallback: 400 });
const anchor = new StarknetInvoiceAnchor(provider, deployment.anchor, deployment.anchorAbi as Abi);
const registry = new StarknetKeyRegistry(
  provider,
  deployment.registry,
  deployment.registryAbi as Abi,
);
const prover = new Strk20LocalProver(provider, deployment.chainId as constants.StarknetChainId);
const paymaster = new Account({
  provider,
  address: PAYMASTER.address,
  signer: PAYMASTER.privateKey,
});

/**
 * Mines 10 empty blocks. Devnet-only. A pool proof reads the chain as it was about 10
 * blocks ago, so what a party just did has to age that much before its next proof. On a
 * real network this is a wait of about a minute.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    const response = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_createBlock" }),
    });
    if (!response.ok) {
      throw new Error(`devnet_createBlock failed: ${response.status}`);
    }
  }
}

/** The paymaster account is shared, so pool transactions go out one at a time. */
let poolQueue: Promise<unknown> = Promise.resolve();
function inPoolQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = poolQueue.then(task, task);
  poolQueue = run.catch(() => undefined);
  return run;
}

/** Which of these values appear anywhere in a transaction or its receipt. */
async function findInTransaction<K extends string>(
  txHash: string,
  values: Record<K, bigint>,
): Promise<Record<K, boolean>> {
  const data = JSON.stringify([
    await provider.getTransactionByHash(txHash),
    await provider.getTransactionReceipt(txHash),
  ]).toLowerCase();
  // Felts appear as hex strings, possibly zero-padded; compare their numeric value.
  const felts = new Set((data.match(/0x[0-9a-f]+/g) ?? []).map((felt) => BigInt(felt)));
  const found = {} as Record<K, boolean>;
  for (const label of Object.keys(values) as K[]) {
    found[label] = felts.has(values[label]) || data.includes(`"${values[label].toString()}"`);
  }
  return found;
}

/** Gives an account STRK from devnet's faucet. Devnet-only. */
async function faucet(address: string, strk: number): Promise<void> {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "devnet_mint",
      params: { address, amount: strk * 1e18, unit: "FRI" },
    }),
  });
  const body = (await response.json()) as { error?: { message: string } };
  if (!response.ok || body.error) {
    throw new Error(`devnet faucet failed: ${body.error?.message ?? response.status}`);
  }
}

async function strkBalance(address: string): Promise<bigint> {
  const [low = "0x0", high = "0x0"] = await provider.callContract({
    contractAddress: deployment.strk,
    entrypoint: "balance_of",
    calldata: [address],
  });
  return BigInt(low) + (BigInt(high) << 128n);
}

/** Inbox topics this browser knows the owner of, to describe what the relay can tell. */
const inboxOwners = new Map<string, string>();
async function noteInbox(address: string): Promise<void> {
  inboxOwners.set(await inboxTopic(address), short(felt(address)));
}

/** Wraps the relay to record exactly what the relay itself gets to see. */
class ObservedRelay implements Relay {
  private readonly inner = new HttpRelay(RELAY_URL);

  async post(topic: string, envelope: unknown): Promise<void> {
    await this.inner.post(topic, envelope);
    const owner = inboxOwners.get(topic);
    const size = `${(JSON.stringify(envelope).length / 1024).toFixed(1)} KB of ciphertext`;
    observe(
      owner
        ? {
            where: "relay",
            title: `Invitation posted to the inbox of ${owner}`,
            visible: [`recipient account: ${owner}`, size, "time and sender's IP address"],
            hidden: ["who sent it", "what it says"],
          }
        : {
            where: "relay",
            title: `Envelope on topic ${topic.slice(0, 10)}…`,
            visible: [size, "time and sender's IP address"],
            hidden: ["who it is for", "who sent it", "what it says", "which other envelopes it relates to"],
          },
    );
  }

  fetch(topic: string, after?: string) {
    return this.inner.fetch(topic, after);
  }
}

/** One connected account: it can send invoices, and pay the ones it receives. */
export class Party {
  readonly address: string;
  readonly me: string;
  items: ThreadItem[];

  private readonly storageKey: string;
  private readonly device: DeviceKeyPair;
  private readonly viewingKey: string;
  private readonly mailbox: Mailbox;
  private readonly rail: Strk20Rail;
  /** Mailbox operations change key state, so they run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly account: AccountInterface,
    relay: Relay,
  ) {
    this.address = felt(account.address);
    this.me = short(this.address);
    this.storageKey = `invoice-thread:${deployment.deploymentId}:${this.address}`;
    void noteInbox(this.address);

    const saved = this.load();
    this.device = saved?.device ?? generateDeviceKey(randomHex());
    this.viewingKey = saved?.viewingKey ?? randomViewingKey();
    this.items = saved?.items ?? [];
    this.mailbox = new Mailbox({
      directory: registry,
      relay,
      address: this.address,
      device: this.device,
      ...(saved?.mailbox ? { state: saved.mailbox } : {}),
    });
    this.rail = new Strk20Rail({
      provider,
      anchor,
      pool: deployment.pool,
      account,
      // Typed-data authorization works for a connected wallet and for a local key alike.
      authorizer: new CallSetSigner(account),
      viewingKey: this.viewingKey,
      prover,
      submitter: paymaster,
      settle,
    });
    this.save();
  }

  private load(): Saved | null {
    try {
      const raw = localStorage.getItem(this.storageKey);
      return raw ? Saved.parse(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  }

  private save(): void {
    const saved = {
      device: this.device,
      viewingKey: this.viewingKey,
      mailbox: this.mailbox.exportState(),
      items: this.items.map(({ audit: _audit, ...item }) => item),
    };
    localStorage.setItem(
      this.storageKey,
      JSON.stringify(saved, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    );
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private upsert(hash: string, patch: Partial<ThreadItem>): void {
    const existing = this.items.find((item) => BigInt(item.hash) === BigInt(hash));
    if (existing) {
      Object.assign(existing, patch);
    } else if (patch.invoice) {
      this.items = [{ hash, invoice: patch.invoice, ...patch }, ...this.items];
    }
    this.items = [...this.items];
    this.save();
  }

  /** Which side of an invoice this account is on. */
  roleIn(item: ThreadItem): Role {
    return same(item.invoice.invoice.payee, this.address) ? "supplier" : "buyer";
  }

  private async hasDevice(): Promise<boolean> {
    const devices = await registry.getActiveDevices(this.address);
    return devices.some((d) => BigInt(d.deviceId) === BigInt(this.device.deviceId));
  }

  /** Reads from the chain how far this account is with the public steps. */
  async status(): Promise<Status> {
    const [device, joined, wallet] = await Promise.all([
      this.hasDevice(),
      this.rail.isRegistered(),
      strkBalance(this.address),
    ]);
    const unpaid = this.items.filter((item) => this.roleIn(item) === "buyer" && !item.notice);
    const payees: Status["payees"] = {};
    for (const payee of new Set(unpaid.map((item) => felt(item.invoice.invoice.payee)))) {
      payees[payee] = !(await this.rail.isRegistered(payee))
        ? "not-in-pool"
        : joined && (await this.rail.hasChannel(payee, deployment.strk))
          ? "ready"
          : "needs-channel";
    }
    const balance = joined ? await this.rail.balance(deployment.strk) : 0n;
    return { device, joined, balance, wallet, payees };
  }

  /**
   * The public steps every account takes once: get fee money from the devnet faucet if it
   * has none, register this browser's device key, and join the pool.
   */
  async setUp(): Promise<void> {
    if ((await strkBalance(this.address)) < 10n * STRK_UNIT) {
      await faucet(this.address, 1000);
    }
    if (!(await this.hasDevice())) {
      await registry.registerDevice(this.account, this.device);
      observe({
        where: "chain",
        title: `${this.me} registered a device key`,
        visible: [`account: ${this.me}`, "the device's public encryption key"],
        hidden: ["nothing: this step is public by design"],
      });
    }
    if (!(await this.rail.isRegistered())) {
      await inPoolQueue(() => this.rail.register());
      observe({
        where: "chain",
        title: `${this.me} joined the pool`,
        visible: [`account: ${this.me}`, "its public viewing key"],
        hidden: ["nothing: this step is public by design"],
      });
    }
  }

  /** Moves STRK into the pool. Public: the depositor and the amount are visible. */
  async deposit(amount: bigint): Promise<void> {
    if ((await strkBalance(this.address)) < amount + 10n * STRK_UNIT) {
      await faucet(this.address, 1000);
    }
    await inPoolQueue(() => this.rail.deposit(deployment.strk, amount));
    observe({
      where: "chain",
      title: `${this.me} deposited into the pool`,
      visible: [`account: ${this.me}`, `amount: ${formatStrk(amount)}`],
      hidden: ["what the balance will be spent on", "who it will be paid to"],
    });
  }

  /**
   * Opens a channel to a payee, once. Done as its own step, ahead of the payment, because
   * it shows the payee's address on-chain. The payee must have joined the pool.
   */
  async openChannel(payee: string): Promise<void> {
    if (await this.rail.hasChannel(payee, deployment.strk)) {
      return;
    }
    const txHash = await inPoolQueue(() => this.rail.openChannel(payee, deployment.strk));
    const found = await findInTransaction(txHash, {
      payee: BigInt(payee),
      opener: BigInt(this.address),
    });
    const them = short(felt(payee));
    observe({
      where: "chain",
      title: `A channel to ${them} was opened`,
      visible: [
        "submitting account: Paymaster",
        ...(found.payee ? [`recipient account: ${them}`] : []),
        ...(found.opener ? [`opened by: ${this.me}`] : []),
      ],
      hidden: [
        ...(found.opener ? [] : [`who opened it (${this.me}): searched, not present`]),
        ...(found.payee ? [] : [`the recipient (${them}): searched, not present`]),
        "whether any payment will follow",
      ],
    });
  }

  /** Signs an invoice and sends it to the account that should pay it. */
  createInvoice(to: string, description: string, amount: bigint): Promise<void> {
    return this.serial(async () => {
      if (same(to, this.address)) {
        throw new Error("An invoice has to be billed to another account.");
      }
      if ((await registry.getActiveDevices(to)).length === 0) {
        throw new Error("That account has not set up yet, so there is no key to encrypt the invoice to.");
      }
      await noteInbox(to);
      const now = Math.floor(Date.now() / 1000);
      const invoice = await issueInvoice(
        { anchor, payee: new AccountSigner(this.account) },
        {
          payee: this.address,
          payer: felt(to),
          token: deployment.strk,
          amount,
          invoiceId: randomHex(),
          issuedAt: now,
          dueAt: now + 30 * 86_400,
        },
        { description, lineItems: [], payTo: this.rail.payTo() },
      );
      await this.mailbox.send(felt(to), { kind: "invoice", invoice });
      this.upsert(invoiceHash(invoice.invoice, await anchor.chainId()), { invoice });
    });
  }

  /** Pays a received invoice confidentially and tells its issuer. */
  pay(item: ThreadItem): Promise<void> {
    return this.serial(async () => {
      const notice = await inPoolQueue(() =>
        payInvoice({ anchor, rail: this.rail }, item.invoice),
      );
      this.upsert(item.hash, { notice });
      await this.describePayment(item, notice.txHash);
      await this.mailbox.send(item.invoice.invoice.payee, { kind: "payment-notice", notice });
    });
  }

  /** Checks the payment of a sent invoice against the chain and sends a signed receipt. */
  confirm(item: ThreadItem): Promise<void> {
    return this.serial(async () => {
      if (!item.notice) {
        throw new Error("no payment notice for this invoice yet");
      }
      const receipt = await issueReceipt(
        { anchor, rail: this.rail, payee: new AccountSigner(this.account) },
        item.invoice,
        item.notice,
      );
      await this.mailbox.send(item.invoice.invoice.payer, { kind: "receipt", receipt });
      this.upsert(item.hash, { receipt });
    });
  }

  /** Either party: verifies the whole bundle against the chain, as an auditor would. */
  async audit(item: ThreadItem): Promise<AuditResult> {
    const audit = await auditPayment(
      { anchor },
      { invoice: item.invoice, notice: item.notice, receipt: item.receipt },
    );
    this.upsert(item.hash, { audit });
    return audit;
  }

  /** Fetches new messages and files them. Returns true when something arrived. */
  poll(): Promise<boolean> {
    return this.serial(async () => {
      const chainId = await anchor.chainId();
      const messages = await this.mailbox.receive();
      for (const { message } of messages) {
        if (message.kind === "invoice") {
          this.upsert(invoiceHash(message.invoice.invoice, chainId), { invoice: message.invoice });
        } else if (message.kind === "payment-notice") {
          this.upsert(message.notice.invoiceHash, { notice: message.notice });
        } else {
          this.upsert(message.receipt.receipt.invoiceHash, { receipt: message.receipt });
        }
      }
      this.save();
      return messages.length > 0;
    });
  }

  /** Looks at the payment the way a stranger would, and reports what is in it. */
  private async describePayment(item: ThreadItem, txHash: string): Promise<void> {
    const { payer, payee, amount } = item.invoice.invoice;
    const found = await findInTransaction(txHash, {
      payer: BigInt(payer),
      payee: BigInt(payee),
      amount,
    });
    const secrets: [keyof typeof found, string][] = [
      ["payer", `the payer (${this.me})`],
      ["payee", `the payee (${short(felt(payee))})`],
      ["amount", `the amount (${formatStrk(amount)})`],
    ];
    observe({
      where: "chain",
      title: `Pool transaction ${short(txHash)}`,
      visible: [
        "submitting account: Paymaster",
        "the privacy pool was used",
        "a blinded commitment was anchored",
        ...secrets.filter(([key]) => found[key]).map(([, label]) => `WARNING: ${label} appears`),
      ],
      hidden: [
        ...secrets
          .filter(([key]) => !found[key])
          .map(([, label]) => `${label}: searched, not present`),
        "which invoice it pays",
        "the invoice's contents",
      ],
    });
  }
}

const relay = new ObservedRelay();
const parties = new Map<string, Party>();

/**
 * The party for a connected account. One instance per address, because a party owns its
 * saved message keys and two copies would overwrite each other.
 */
export function openParty(account: AccountInterface): Party {
  const key = felt(account.address);
  const party = parties.get(key) ?? new Party(account, relay);
  parties.set(key, party);
  return party;
}

export const wallets = () => listWallets(DEVNET_ACCOUNTS);

export function connect(key: string, silent = false): Promise<Connection> {
  return connectWallet(key, {
    provider,
    chainId: deployment.chainId,
    devnet: DEVNET_ACCOUNTS,
    silent,
  });
}

export type { Connection };
export const STRK = STRK_UNIT;
