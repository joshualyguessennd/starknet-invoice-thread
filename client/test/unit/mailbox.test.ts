import { beforeEach, describe, expect, it } from "vitest";
import { Mailbox, type KeyDirectory, type Relay } from "../../src/application/mailbox.js";
import {
  advance,
  chainTopic,
  initialChains,
  newConversationSecret,
  openOnChain,
  sealOnChain,
} from "../../src/domain/conversation.js";
import { generateDeviceKey, type DeviceKeyPair } from "../../src/domain/envelope.js";
import { inboxTopic, type ThreadMessage } from "../../src/domain/message.js";

const ALICE = "0xa11ce";
const BOB = "0xb0b";
const text = (value: string) => new TextEncoder().encode(value);

/** A relay that keeps everything in memory and records what it was shown. */
class MemoryRelay implements Relay {
  readonly posts: { topic: string; envelope: unknown }[] = [];

  async post(topic: string, envelope: unknown): Promise<void> {
    this.posts.push({ topic, envelope: structuredClone(envelope) });
  }

  async fetch(topic: string, after?: string) {
    return this.posts
      .map((post, index) => ({ cursor: String(index + 1), ...post }))
      .filter((post) => post.topic === topic && Number(post.cursor) > Number(after ?? 0))
      .map(({ cursor, envelope }) => ({ cursor, envelope }));
  }

  topics(): string[] {
    return this.posts.map((p) => p.topic);
  }
}

/** A key directory backed by a map, with versions that change when devices do. */
class MemoryDirectory implements KeyDirectory {
  private readonly devices = new Map<string, DeviceKeyPair[]>();
  private readonly versions = new Map<string, number>();

  set(account: string, devices: DeviceKeyPair[]): void {
    this.devices.set(account, devices);
    this.versions.set(account, (this.versions.get(account) ?? 0) + 1);
  }

  async getActiveDevices(account: string) {
    return this.devices.get(account) ?? [];
  }

  async getVersion(account: string) {
    return this.versions.get(account) ?? 0;
  }
}

const notice = (n: number): ThreadMessage => ({
  kind: "payment-notice",
  notice: { invoiceHash: `0x${n}`, blinding: "0x2", attempt: 0, txHash: "0x3" },
});
const hashes = (messages: { message: ThreadMessage }[]) =>
  messages.map((m) => (m.message.kind === "payment-notice" ? m.message.notice.invoiceHash : "?"));

describe("conversation key chain", () => {
  it("lets the peer open what was sealed, at the same position only", async () => {
    const secret = newConversationSecret();
    const alice = await initialChains(secret, ALICE, BOB);
    const bob = await initialChains(secret, BOB, ALICE);

    const { envelope } = await sealOnChain(alice.send, text("hello"));

    expect(new TextDecoder().decode((await openOnChain(bob.receive, envelope))!)).toBe("hello");
    expect(await openOnChain(await advance(bob.receive), envelope)).toBeNull();
    expect(await openOnChain(bob.send, envelope)).toBeNull();
  });

  it("uses a different topic for every message and each direction", async () => {
    const { send, receive } = await initialChains(newConversationSecret(), ALICE, BOB);
    const topics = [
      await chainTopic(send),
      await chainTopic(await advance(send)),
      await chainTopic(receive),
      await inboxTopic(ALICE),
      await inboxTopic(BOB),
    ];

    expect(new Set(topics).size).toBe(topics.length);
  });

  it("cannot be opened by someone with a different secret", async () => {
    const real = await initialChains(newConversationSecret(), ALICE, BOB);
    const other = await initialChains(newConversationSecret(), BOB, ALICE);

    const { envelope } = await sealOnChain(real.send, text("hello"));

    expect(await openOnChain(other.receive, envelope)).toBeNull();
  });

  it("gives forward secrecy: a later key cannot open an earlier message", async () => {
    const secret = newConversationSecret();
    const alice = await initialChains(secret, ALICE, BOB);
    const bob = await initialChains(secret, BOB, ALICE);
    const { envelope } = await sealOnChain(alice.send, text("old message"));

    // Bob has moved on and discarded the old key; this is all a thief would find.
    const stolen = await advance(await advance(bob.receive));

    expect(await openOnChain(stolen, envelope)).toBeNull();
  });
});

describe("mailbox", () => {
  let relay: MemoryRelay;
  let directory: MemoryDirectory;
  let aliceDevice: DeviceKeyPair;
  let bobDevice: DeviceKeyPair;
  let alice: Mailbox;
  let bob: Mailbox;

  const mailbox = (address: string, device: DeviceKeyPair) =>
    new Mailbox({ directory, relay, address, device });

  beforeEach(() => {
    relay = new MemoryRelay();
    directory = new MemoryDirectory();
    aliceDevice = generateDeviceKey("0x1");
    bobDevice = generateDeviceKey("0x1");
    directory.set(ALICE, [aliceDevice]);
    directory.set(BOB, [bobDevice]);
    alice = mailbox(ALICE, aliceDevice);
    bob = mailbox(BOB, bobDevice);
  });

  it("delivers messages in both directions, in order", async () => {
    await alice.send(BOB, notice(1));
    await alice.send(BOB, notice(2));
    const atBob = await bob.receive();
    await bob.send(ALICE, notice(3));
    const atAlice = await alice.receive();

    expect(atBob.map((m) => m.from)).toEqual([ALICE, ALICE]);
    expect(hashes(atBob)).toEqual(["0x1", "0x2"]);
    expect(hashes(atAlice)).toEqual(["0x3"]);
  });

  it("delivers each message once", async () => {
    await alice.send(BOB, notice(1));

    expect(await bob.receive()).toHaveLength(1);
    expect(await bob.receive()).toEqual([]);
  });

  it("uses the public inbox only for the first contact", async () => {
    await alice.send(BOB, notice(1));
    await alice.send(BOB, notice(2));
    await bob.receive();
    await bob.send(ALICE, notice(3));

    const inboxes = [await inboxTopic(ALICE), await inboxTopic(BOB)];
    const toInboxes = relay.topics().filter((t) => inboxes.includes(t));

    expect(relay.posts).toHaveLength(4);
    expect(toInboxes).toEqual([await inboxTopic(BOB)]);
    expect(new Set(relay.topics()).size).toBe(4);
  });

  it("puts nothing that identifies a device or account in conversation envelopes", async () => {
    await alice.send(BOB, notice(1));
    const [, conversationPost] = relay.posts;

    expect(Object.keys(conversationPost!.envelope as object).sort()).toEqual([
      "ciphertext",
      "nonce",
      "v",
    ]);
  });

  it("ignores junk and unreadable envelopes on the inbox", async () => {
    await relay.post(await inboxTopic(BOB), { v: 1, junk: true });
    await relay.post(await inboxTopic(BOB), "not even an object");
    await alice.send(BOB, notice(1));

    expect(hashes(await bob.receive())).toEqual(["0x1"]);
  });

  it("skips a message the relay dropped without stalling the conversation", async () => {
    await alice.send(BOB, notice(1));
    await alice.send(BOB, notice(2));
    await alice.send(BOB, notice(3));
    // The relay loses the second conversation message (posts: hello, 1, 2, 3).
    relay.posts.splice(2, 1);

    expect(hashes(await bob.receive())).toEqual(["0x1", "0x3"]);
  });

  it("keeps working when both sides open a conversation at the same moment", async () => {
    await alice.send(BOB, notice(1));
    await bob.send(ALICE, notice(2));

    expect(hashes(await bob.receive())).toEqual(["0x1"]);
    expect(hashes(await alice.receive())).toEqual(["0x2"]);

    await alice.send(BOB, notice(3));
    await bob.send(ALICE, notice(4));
    expect(hashes(await bob.receive())).toEqual(["0x3"]);
    expect(hashes(await alice.receive())).toEqual(["0x4"]);
  });

  it("re-keys when the peer's devices change, so a revoked device is cut off", async () => {
    const lostDevice = generateDeviceKey("0x2");
    directory.set(BOB, [bobDevice, lostDevice]);
    const lost = mailbox(BOB, lostDevice);
    await alice.send(BOB, notice(1));
    expect(hashes(await lost.receive())).toEqual(["0x1"]);

    directory.set(BOB, [bobDevice]);
    await alice.send(BOB, notice(2));

    expect(hashes(await lost.receive())).toEqual([]);
    expect(hashes(await bob.receive())).toEqual(["0x1", "0x2"]);
  });

  it("resumes from exported state", async () => {
    await alice.send(BOB, notice(1));
    await bob.receive();
    const saved = JSON.parse(JSON.stringify(bob.exportState()));
    await alice.send(BOB, notice(2));

    const restored = new Mailbox({
      directory,
      relay,
      address: BOB,
      device: bobDevice,
      state: saved,
    });

    expect(hashes(await restored.receive())).toEqual(["0x2"]);
  });

  it("refuses to open a conversation with an account that has no devices", async () => {
    await expect(alice.send("0xdead", notice(1))).rejects.toThrow("no active device");
  });
});
