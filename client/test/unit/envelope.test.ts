import { describe, expect, it } from "vitest";
import {
  MAX_MESSAGE_BYTES,
  generateDeviceKey,
  open,
  seal,
  type Envelope,
} from "../../src/domain/envelope.js";

const ALICE = "0xa11ce";
const BOB = "0xb0b";
const text = (value: string) => new TextEncoder().encode(value);
const read = (value: Uint8Array | null) => (value ? new TextDecoder().decode(value) : null);

describe("sealed envelopes", () => {
  it("round-trips a message to the recipient's device", async () => {
    const device = generateDeviceKey("0x1");

    const envelope = await seal(text("hello"), { address: BOB, devices: [device] });

    expect(read(await open(envelope, BOB, device))).toBe("hello");
  });

  it("lets every listed device open it, and no other", async () => {
    const laptop = generateDeviceKey("0x1");
    const phone = generateDeviceKey("0x2");
    const stranger = generateDeviceKey("0x3");

    const envelope = await seal(text("hello"), { address: BOB, devices: [laptop, phone] });

    expect(read(await open(envelope, BOB, laptop))).toBe("hello");
    expect(read(await open(envelope, BOB, phone))).toBe("hello");
    expect(await open(envelope, BOB, stranger)).toBeNull();
  });

  it("cannot be opened with a different key under the same device id", async () => {
    const real = generateDeviceKey("0x1");
    const impostor = generateDeviceKey("0x1");

    const envelope = await seal(text("hello"), { address: BOB, devices: [real] });

    expect(await open(envelope, BOB, impostor)).toBeNull();
  });

  it("is bound to the recipient's address", async () => {
    const device = generateDeviceKey("0x1");

    const envelope = await seal(text("hello"), { address: BOB, devices: [device] });

    expect(await open(envelope, ALICE, device)).toBeNull();
  });

  it("rejects a modified ciphertext", async () => {
    const device = generateDeviceKey("0x1");
    const envelope = await seal(text("hello"), { address: BOB, devices: [device] });
    const flipped = envelope.ciphertext.startsWith("A") ? "B" : "A";
    const tampered: Envelope = { ...envelope, ciphertext: flipped + envelope.ciphertext.slice(1) };

    expect(await open(tampered, BOB, device)).toBeNull();
  });

  it("rejects garbage instead of throwing", async () => {
    const device = generateDeviceKey("0x1");
    expect(await open({ nonsense: true }, BOB, device)).toBeNull();
    expect(await open("not an envelope", BOB, device)).toBeNull();
  });

  it("pads to fixed sizes so length does not reveal the content", async () => {
    const device = generateDeviceKey("0x1");
    const recipient = { address: BOB, devices: [device] };

    const short = await seal(text("a"), recipient);
    const longer = await seal(text("a".repeat(900)), recipient);
    const big = await seal(text("a".repeat(1500)), recipient);

    expect(short.ciphertext.length).toBe(longer.ciphertext.length);
    expect(big.ciphertext.length).toBeGreaterThan(short.ciphertext.length);
  });

  it("produces a different envelope each time", async () => {
    const device = generateDeviceKey("0x1");
    const recipient = { address: BOB, devices: [device] };

    const first = await seal(text("hello"), recipient);
    const second = await seal(text("hello"), recipient);

    expect(first.epk).not.toBe(second.epk);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it("refuses a recipient with no devices and an oversized message", async () => {
    const device = generateDeviceKey("0x1");
    await expect(seal(text("x"), { address: BOB, devices: [] })).rejects.toThrow("no active device");
    await expect(
      seal(new Uint8Array(MAX_MESSAGE_BYTES + 1), { address: BOB, devices: [device] }),
    ).rejects.toThrow("larger than");
  });
});
