import { ec, encode } from "starknet";
import { z } from "zod";
import { Felt, NonZeroFelt, sameFelt } from "./felt.js";

/**
 * Sealed envelopes: how a message is encrypted to the device keys an account has registered.
 *
 * Scheme (version 1):
 * - One random 256-bit content key encrypts the padded message with AES-256-GCM.
 * - The sender makes one ephemeral Stark-curve key per envelope. For each recipient device,
 *   ECDH(ephemeral, device key) -> HKDF-SHA256 -> a key that wraps the content key.
 * - The recipient's address and the ephemeral key are authenticated as associated data, so
 *   an envelope cannot be replayed to a different recipient.
 *
 * Known limits, by design for version 1:
 * - No forward secrecy: a device key that leaks later opens every envelope ever sent to it.
 * - Not post-quantum: the key agreement is elliptic-curve only.
 * - The envelope does not prove who sent it. Authenticity comes from the signed documents
 *   inside (invoice, receipt) or from the chain (payment notice).
 */
const SCHEME = "InvoiceThread.envelope.v1";

/** Padded sizes, so the relay cannot tell an invoice from a receipt by length. */
const BUCKETS = [1024, 4096, 16_384, 65_536] as const;
export const MAX_MESSAGE_BYTES = BUCKETS[BUCKETS.length - 1]! - 4;

const curve = ec.starkCurve;
const utf8 = new TextEncoder();

export type Bytes = Uint8Array<ArrayBuffer>;

export const Base64Url = z.string().regex(/^[A-Za-z0-9_-]+$/);

export const Envelope = z.object({
  v: z.literal(1),
  /** x-coordinate of the sender's ephemeral public key. */
  epk: NonZeroFelt,
  nonce: Base64Url,
  ciphertext: Base64Url,
  /** The content key, wrapped once per recipient device. */
  keys: z
    .array(z.object({ deviceId: NonZeroFelt, nonce: Base64Url, wrapped: Base64Url }))
    .min(1)
    .max(32),
});
export type Envelope = z.infer<typeof Envelope>;

/** The public half of a device key, as the key registry stores it. */
export type DevicePublicKey = { deviceId: string; encPubkey: string };
export type DeviceKeyPair = DevicePublicKey & { privateKey: string };

export function generateDeviceKey(deviceId: string): DeviceKeyPair {
  const privateKey = curve.utils.randomPrivateKey();
  return {
    deviceId: Felt.parse(deviceId),
    privateKey: encode.addHexPrefix(encode.buf2hex(privateKey)),
    encPubkey: bytesToFelt(curve.getPublicKey(privateKey, true).slice(1)),
  };
}

// ---------- encoding helpers ----------

export function bytes(length: number): Bytes {
  return new Uint8Array(new ArrayBuffer(length));
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(bytes(length));
}

function feltToBytes(felt: string): Bytes {
  const hex = BigInt(felt).toString(16).padStart(64, "0");
  const out = bytes(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToFelt(value: Uint8Array): string {
  return `0x${BigInt(`0x${encode.buf2hex(value)}`).toString(16)}`;
}

export function toBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function fromBase64Url(value: string): Bytes {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  const out = bytes(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = bytes(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function pad(message: Uint8Array): Bytes {
  const framed = 4 + message.length;
  const size = BUCKETS.find((bucket) => bucket >= framed);
  if (size === undefined) {
    throw new Error(`message is larger than ${MAX_MESSAGE_BYTES} bytes`);
  }
  const out = bytes(size);
  new DataView(out.buffer).setUint32(0, message.length);
  out.set(message, 4);
  return out;
}

export function unpad(padded: Uint8Array): Bytes {
  const length = new DataView(padded.buffer, padded.byteOffset).getUint32(0);
  if (length > padded.length - 4) {
    throw new Error("corrupt padding");
  }
  return padded.slice(4, 4 + length) as Bytes;
}

// ---------- key agreement ----------

/**
 * The x-coordinate of ECDH(private, public). The registry stores only the x-coordinate of
 * a public key; either of the two points with that x gives the same shared x.
 */
function sharedSecret(privateKey: string, publicX: string): Bytes {
  const compressed = concat(Uint8Array.of(2), feltToBytes(publicX));
  const scalar = feltToBytes(privateKey);
  return curve.getSharedSecret(scalar, compressed).slice(1) as Bytes;
}

function context(recipient: string, epk: string): Bytes {
  return utf8.encode(`${SCHEME}|${Felt.parse(recipient)}|${Felt.parse(epk)}`) as Bytes;
}

async function wrappingKey(
  secret: Bytes,
  recipient: string,
  epk: string,
  device: DevicePublicKey,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const info = utf8.encode(
    `${SCHEME}|${Felt.parse(recipient)}|${Felt.parse(device.deviceId)}|${Felt.parse(device.encPubkey)}`,
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: feltToBytes(epk), info },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// ---------- seal and open ----------

/** Encrypts a message to every listed device of the recipient. */
export async function seal(
  message: Uint8Array,
  recipient: { address: string; devices: DevicePublicKey[] },
): Promise<Envelope> {
  if (recipient.devices.length === 0) {
    throw new Error("the recipient has no active device keys");
  }
  const ephemeral = curve.utils.randomPrivateKey();
  const ephemeralHex = encode.addHexPrefix(encode.buf2hex(ephemeral));
  const epk = bytesToFelt(curve.getPublicKey(ephemeral, true).slice(1));
  const aad = context(recipient.address, epk);

  const contentKeyBytes = randomBytes(32);
  const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, [
    "encrypt",
  ]);
  const nonce = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad },
    contentKey,
    pad(message),
  );

  const keys = await Promise.all(
    recipient.devices.map(async (device) => {
      const kek = await wrappingKey(
        sharedSecret(ephemeralHex, device.encPubkey),
        recipient.address,
        epk,
        device,
      );
      const wrapNonce = randomBytes(12);
      const wrapped = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: wrapNonce, additionalData: aad },
        kek,
        contentKeyBytes,
      );
      return {
        deviceId: Felt.parse(device.deviceId),
        nonce: toBase64Url(wrapNonce),
        wrapped: toBase64Url(new Uint8Array(wrapped)),
      };
    }),
  );

  return {
    v: 1,
    epk,
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    keys,
  };
}

/**
 * Decrypts an envelope with one of the recipient's device keys. Returns null when the
 * envelope was not sealed to this device or this recipient, or has been tampered with.
 */
export async function open(
  input: unknown,
  recipientAddress: string,
  device: DeviceKeyPair,
): Promise<Uint8Array | null> {
  const parsed = Envelope.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  const envelope = parsed.data;
  const entry = envelope.keys.find((key) => sameFelt(key.deviceId, device.deviceId));
  if (!entry) {
    return null;
  }
  const aad = context(recipientAddress, envelope.epk);
  try {
    const kek = await wrappingKey(
      sharedSecret(device.privateKey, envelope.epk),
      recipientAddress,
      envelope.epk,
      device,
    );
    const contentKeyBytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64Url(entry.nonce), additionalData: aad },
      kek,
      fromBase64Url(entry.wrapped),
    );
    const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, [
      "decrypt",
    ]);
    const padded = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64Url(envelope.nonce), additionalData: aad },
      contentKey,
      fromBase64Url(envelope.ciphertext),
    );
    return unpad(new Uint8Array(padded));
  } catch {
    // Wrong key, wrong recipient or modified ciphertext: AES-GCM authentication failed.
    return null;
  }
}
