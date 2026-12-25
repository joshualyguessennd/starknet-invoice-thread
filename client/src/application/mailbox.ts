import { z } from "zod";
import {
  ChainState,
  ConversationSecret,
  advance,
  chainTopic,
  conversationId,
  initialChains,
  newConversationSecret,
  openOnChain,
  sealOnChain,
} from "../domain/conversation.js";
import { open, seal, type DeviceKeyPair, type DevicePublicKey } from "../domain/envelope.js";
import { Address, sameFelt } from "../domain/felt.js";
import {
  decodeHello,
  decodeLetter,
  encodeHello,
  encodeLetter,
  inboxTopic,
  type ThreadMessage,
} from "../domain/message.js";
import type { Clock } from "./ports.js";
import { systemClock } from "./ports.js";

/** Looks up the device keys an account has registered on-chain. */
export interface KeyDirectory {
  getActiveDevices(account: string): Promise<DevicePublicKey[]>;
  /** Changes whenever the account adds or revokes a device. */
  getVersion(account: string): Promise<number>;
}

/** A store-and-forward relay. It sees topics and opaque envelopes, never their contents. */
export interface Relay {
  post(topic: string, envelope: unknown): Promise<void>;
  /** Envelopes on a topic with a cursor greater than `after`, oldest first. */
  fetch(topic: string, after?: string): Promise<{ cursor: string; envelope: unknown }[]>;
}

/**
 * How many positions ahead of the expected one to look for the next message. Covers a
 * message that expired on the relay before it was fetched, without stalling the chain.
 */
const LOOKAHEAD = 4;

/** One conversation's keys, as held by one party. Secret: treat like a private key. */
const Conversation = z.object({
  id: z.string(),
  peer: Address,
  /** The peer's device-set version when the conversation started. */
  peerVersion: z.number().int().nonnegative(),
  send: ChainState,
  receive: ChainState,
});
type Conversation = z.infer<typeof Conversation>;

/** Everything a mailbox must persist to resume later. Contains secret key material. */
export const MailboxState = z.object({
  inboxCursor: z.string().optional(),
  conversations: z.array(Conversation),
});
export type MailboxState = z.infer<typeof MailboxState>;

export type ReceivedMessage = {
  /** The peer of the conversation the message arrived in. */
  from: string;
  sentAt: number;
  message: ThreadMessage;
};

/**
 * One party's mailbox.
 *
 * The first message to a new peer opens a conversation: an invitation sealed to the peer's
 * registered devices and posted to their public inbox. Every message after that travels on
 * the conversation's own single-use topics, which the relay cannot attribute to anyone.
 */
export class Mailbox {
  private inboxCursor: string | undefined;
  private conversations: Conversation[];

  constructor(
    private readonly deps: {
      directory: KeyDirectory;
      relay: Relay;
      /** This party's account address. */
      address: string;
      /** The key of the device this mailbox runs on. Must be registered for `address`. */
      device: DeviceKeyPair;
      clock?: Clock;
      /** State saved by an earlier `exportState()`. */
      state?: MailboxState;
    },
  ) {
    const state = deps.state ? MailboxState.parse(deps.state) : { conversations: [] };
    this.inboxCursor = state.inboxCursor;
    this.conversations = state.conversations;
  }

  /** A snapshot to persist. Contains the conversation keys: store it encrypted. */
  exportState(): MailboxState {
    return {
      ...(this.inboxCursor === undefined ? {} : { inboxCursor: this.inboxCursor }),
      conversations: structuredClone(this.conversations),
    };
  }

  /** Sends a message to `to`, opening a conversation first if there is none to use. */
  async send(to: string, message: ThreadMessage): Promise<void> {
    const conversation = await this.conversationFor(to);
    const letter = encodeLetter({ v: 1, sentAt: this.now(), message });
    const { topic, envelope } = await sealOnChain(conversation.send, letter);
    await this.deps.relay.post(topic, envelope);
    // Step only after the relay accepted it, and drop the used key.
    conversation.send = await advance(conversation.send);
  }

  /** Fetches and decrypts everything that has arrived since the last call. */
  async receive(): Promise<ReceivedMessage[]> {
    await this.acceptInvitations();
    const messages: ReceivedMessage[] = [];
    for (const conversation of this.conversations) {
      messages.push(...(await this.drain(conversation)));
    }
    return messages.sort((a, b) => a.sentAt - b.sentAt);
  }

  private now(): number {
    return (this.deps.clock ?? systemClock)();
  }

  /**
   * The conversation to send on. A new one is opened when none exists, or when the peer's
   * device set has changed since the last one began: a revoked device must not keep
   * reading, and a new device must be able to join.
   */
  private async conversationFor(peer: string): Promise<Conversation> {
    const version = await this.deps.directory.getVersion(peer);
    const usable = this.conversations
      .filter((c) => sameFelt(c.peer, peer) && c.peerVersion === version)
      // If both sides opened one at the same moment, both pick the same one to send on.
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return usable[0] ?? this.open(peer, version);
  }

  private async open(peer: string, peerVersion: number): Promise<Conversation> {
    const devices = await this.deps.directory.getActiveDevices(peer);
    const secret = newConversationSecret();
    const hello = encodeHello({
      v: 1,
      kind: "hello",
      from: Address.parse(this.deps.address),
      sentAt: this.now(),
      secret,
    });
    const envelope = await seal(hello, { address: peer, devices });
    await this.deps.relay.post(await inboxTopic(peer), envelope);
    return this.remember(secret, peer, peerVersion);
  }

  private async remember(secret: string, peer: string, peerVersion: number): Promise<Conversation> {
    const conversation: Conversation = {
      id: await conversationId(secret),
      peer: Address.parse(peer),
      peerVersion,
      ...(await initialChains(ConversationSecret.parse(secret), this.deps.address, peer)),
    };
    this.conversations.push(conversation);
    return conversation;
  }

  /** Reads the public inbox. Only invitations are accepted there; anything else is ignored. */
  private async acceptInvitations(): Promise<void> {
    const topic = await inboxTopic(this.deps.address);
    for (const { cursor, envelope } of await this.deps.relay.fetch(topic, this.inboxCursor)) {
      this.inboxCursor = cursor;
      const plaintext = await open(envelope, this.deps.address, this.deps.device);
      const hello = plaintext && decodeHello(plaintext);
      if (!hello || sameFelt(hello.from, this.deps.address)) {
        continue;
      }
      const id = await conversationId(hello.secret);
      if (this.conversations.some((c) => c.id === id)) {
        continue;
      }
      // Tied to the peer's device set as it is now, so a later change re-keys.
      const version = await this.deps.directory.getVersion(hello.from);
      await this.remember(hello.secret, hello.from, version);
    }
  }

  /** Reads a conversation's incoming chain until no further message is waiting. */
  private async drain(conversation: Conversation): Promise<ReceivedMessage[]> {
    const messages: ReceivedMessage[] = [];
    for (;;) {
      const found = await this.next(conversation.receive);
      if (!found) {
        return messages;
      }
      conversation.receive = found.after;
      if (found.letter) {
        messages.push({ from: conversation.peer, ...found.letter });
      }
    }
  }

  /** Looks for the next message at the expected chain position or shortly after it. */
  private async next(start: ChainState): Promise<{
    after: ChainState;
    letter: { sentAt: number; message: ThreadMessage } | null;
  } | null> {
    let chain = start;
    for (let step = 0; step < LOOKAHEAD; step += 1) {
      for (const { envelope } of await this.deps.relay.fetch(await chainTopic(chain))) {
        const plaintext = await openOnChain(chain, envelope);
        if (plaintext) {
          const letter = decodeLetter(plaintext);
          return {
            after: await advance(chain),
            letter: letter && { sentAt: letter.sentAt, message: letter.message },
          };
        }
      }
      chain = await advance(chain);
    }
    return null;
  }
}
