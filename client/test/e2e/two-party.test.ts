import { readFileSync } from "node:fs";
import { ec, encode, type Account, type RpcProvider } from "starknet";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditPayment } from "../../src/application/audit-payment.js";
import { issueInvoice } from "../../src/application/issue-invoice.js";
import { issueReceipt } from "../../src/application/issue-receipt.js";
import { Mailbox } from "../../src/application/mailbox.js";
import { payInvoice } from "../../src/application/pay-invoice.js";
import { generateDeviceKey, open, type DeviceKeyPair } from "../../src/domain/envelope.js";
import { inboxTopic, type ThreadMessage } from "../../src/domain/message.js";
import { AccountSigner } from "../../src/infrastructure/account-signer.js";
import { loadArtifact } from "../../src/infrastructure/artifacts.js";
import { HttpRelay } from "../../src/infrastructure/http-relay.js";
import { StarknetInvoiceAnchor } from "../../src/infrastructure/starknet-invoice-anchor.js";
import { StarknetKeyRegistry } from "../../src/infrastructure/starknet-key-registry.js";
import { TongoRail } from "../../src/infrastructure/tongo-rail.js";
import {
  DEVNET_URL,
  STRK,
  connect,
  deploy,
  deployTongoLedger,
  devnetAccount,
  mintStrk,
} from "./devnet.js";
import { startRelay } from "./relay-process.js";

const now = () => Math.floor(Date.now() / 1000);
const randomKey = () => encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));
const randomId = () => encode.addHexPrefix(encode.buf2hex(ec.starkCurve.utils.randomPrivateKey()));

const AMOUNT = 25n * 10n ** 18n;
const DESCRIPTION = "Consulting for the Kestrel migration";

/** One side of the conversation: its own account, device key, Tongo key, mailbox and rail. */
type Party = {
  account: Account;
  device: DeviceKeyPair;
  mailbox: Mailbox;
  rail: TongoRail;
};

/** Takes the single message of the expected kind out of a mailbox. */
async function receiveOne<K extends ThreadMessage["kind"]>(
  mailbox: Mailbox,
  kind: K,
): Promise<Extract<ThreadMessage, { kind: K }>> {
  const letters = await mailbox.receive();
  expect(letters.map((l) => l.message.kind)).toEqual([kind]);
  return letters[0]!.message as Extract<ThreadMessage, { kind: K }>;
}

describe("two parties, through the relay, paying with Tongo", () => {
  let provider: RpcProvider;
  let relay: Awaited<ReturnType<typeof startRelay>>;
  let anchor: StarknetInvoiceAnchor;
  let registry: StarknetKeyRegistry;
  let supplier: Party;
  let buyer: Party;

  beforeAll(async () => {
    provider = await connect();
    relay = await startRelay();
    const deployer = devnetAccount(provider, 0);

    const anchorAddress = await deploy(provider, deployer, "InvoiceAnchor", [
      devnetAccount(provider, 2).address,
    ]);
    const registryAddress = await deploy(provider, deployer, "KeyRegistry");
    anchor = new StarknetInvoiceAnchor(provider, anchorAddress, loadArtifact("InvoiceAnchor").abi);
    registry = new StarknetKeyRegistry(provider, registryAddress, loadArtifact("KeyRegistry").abi);
    const ledger = await deployTongoLedger(provider, deployer);

    const makeParty = async (account: Account): Promise<Party> => {
      const device = generateDeviceKey(randomId());
      await registry.registerDevice(account, device);
      return {
        account,
        device,
        mailbox: new Mailbox({
          directory: registry,
          relay: new HttpRelay(relay.url),
          address: account.address,
          device,
        }),
        rail: new TongoRail({
          provider,
          nodeUrl: DEVNET_URL,
          anchor,
          ledger,
          tongoPrivateKey: randomKey(),
          account,
        }),
      };
    };
    supplier = await makeParty(devnetAccount(provider, 0));
    buyer = await makeParty(devnetAccount(provider, 1));
    await mintStrk(buyer.account.address, 500n * 10n ** 18n);
    await buyer.rail.fund(100n * 10n ** 18n);
  });

  afterAll(async () => {
    await relay?.stop();
  });

  it("runs an invoice from issue to audit with every message encrypted in transit", async () => {
    // 1. The supplier issues an invoice and sends it.
    const invoice = await issueInvoice(
      { anchor, payee: new AccountSigner(supplier.account) },
      {
        payee: supplier.account.address,
        payer: buyer.account.address,
        token: STRK,
        amount: AMOUNT,
        invoiceId: randomId(),
        issuedAt: now(),
        dueAt: now() + 30 * 86_400,
      },
      { description: DESCRIPTION, lineItems: [], payTo: supplier.rail.payTo() },
    );
    await supplier.mailbox.send(buyer.account.address, { kind: "invoice", invoice });

    // 2. The buyer receives it, pays confidentially and sends a payment notice.
    const received = await receiveOne(buyer.mailbox, "invoice");
    const notice = await payInvoice({ anchor, rail: buyer.rail }, received.invoice);
    await buyer.mailbox.send(supplier.account.address, { kind: "payment-notice", notice });

    // 3. The supplier checks the payment against the chain and sends a signed receipt.
    const noticed = await receiveOne(supplier.mailbox, "payment-notice");
    const receipt = await issueReceipt(
      { anchor, rail: supplier.rail, payee: new AccountSigner(supplier.account) },
      invoice,
      noticed.notice,
    );
    await supplier.mailbox.send(buyer.account.address, { kind: "receipt", receipt });

    // 4. The buyer now holds everything an auditor needs.
    const receipted = await receiveOne(buyer.mailbox, "receipt");
    const result = await auditPayment(
      { anchor },
      { invoice: received.invoice, notice, receipt: receipted.receipt },
    );
    expect(result).toMatchObject({ ok: true, anchor: { rail: "Direct" } });

    // Nothing has been delivered twice.
    expect(await buyer.mailbox.receive()).toEqual([]);
    expect(await supplier.mailbox.receive()).toEqual([]);
  });

  it("leaves nothing readable in the relay's database", () => {
    const stored = readFileSync(relay.databaseFile).toString("latin1");

    expect(stored).not.toContain(DESCRIPTION);
    expect(stored).not.toContain("payment-notice");
    expect(stored).not.toContain(AMOUNT.toString());
    expect(stored).not.toContain(buyer.account.address.slice(2));
    // The envelopes themselves are there.
    expect(stored).toContain("ciphertext");
  });

  it("gives an eavesdropper who reads the inbox nothing it can open", async () => {
    await supplier.mailbox.send(buyer.account.address, {
      kind: "payment-notice",
      notice: { invoiceHash: "0x1", blinding: "0x2", attempt: 0, txHash: "0x3" },
    });
    const eavesdropper = generateDeviceKey(buyer.device.deviceId);

    const entries = await new HttpRelay(relay.url).fetch(await inboxTopic(buyer.account.address));

    expect(entries.length).toBeGreaterThan(0);
    for (const { envelope } of entries) {
      expect(await open(envelope, buyer.account.address, eavesdropper)).toBeNull();
    }
  });

  it("ignores junk posted to an inbox by a stranger", async () => {
    await buyer.mailbox.receive();
    const relayClient = new HttpRelay(relay.url);
    await relayClient.post(await inboxTopic(buyer.account.address), { v: 1, junk: true });

    expect(await buyer.mailbox.receive()).toEqual([]);
  });

  it("stops encrypting to a device once it is revoked", async () => {
    const lost = generateDeviceKey(randomId());
    await registry.registerDevice(buyer.account, lost);
    await registry.revokeDevice(buyer.account, lost.deviceId);

    await supplier.mailbox.send(buyer.account.address, {
      kind: "payment-notice",
      notice: { invoiceHash: "0x1", blinding: "0x2", attempt: 0, txHash: "0x3" },
    });
    const entries = await new HttpRelay(relay.url).fetch(await inboxTopic(buyer.account.address));
    const latest = entries.at(-1)!.envelope;

    expect(await open(latest, buyer.account.address, lost)).toBeNull();
    expect(await open(latest, buyer.account.address, buyer.device)).not.toBeNull();
  });
});
