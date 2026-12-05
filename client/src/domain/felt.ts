import { z } from "zod";

/** The Stark field prime. Every felt is in [0, PRIME). */
const PRIME = 2n ** 251n + 17n * 2n ** 192n + 1n;
const U64_MAX = 2n ** 64n - 1n;
const U128_MAX = 2n ** 128n - 1n;

function toBigInt(value: string | bigint | number): bigint | null {
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

/** A field element, normalised to lowercase hex without leading zeros. */
export const Felt = z
  .union([z.string(), z.bigint(), z.number().int()])
  .transform((value, ctx) => {
    const n = toBigInt(value);
    if (n === null || n < 0n || n >= PRIME) {
      ctx.addIssue({ code: "custom", message: "not a field element" });
      return z.NEVER;
    }
    return `0x${n.toString(16)}`;
  });
export type Felt = z.infer<typeof Felt>;

export const NonZeroFelt = Felt.refine((v) => BigInt(v) !== 0n, "must not be zero");

/** A contract address: a non-zero felt. */
export const Address = NonZeroFelt;
export type Address = z.infer<typeof Address>;

export const U128 = z
  .union([z.string(), z.bigint(), z.number().int()])
  .transform((value, ctx) => {
    const n = toBigInt(value);
    if (n === null || n < 0n || n > U128_MAX) {
      ctx.addIssue({ code: "custom", message: "not a u128" });
      return z.NEVER;
    }
    return n;
  });

/** Unix time in seconds. */
export const Timestamp = z
  .number()
  .int()
  .nonnegative()
  .refine((v) => BigInt(v) <= U64_MAX, "not a u64");

export const Signature = z.array(Felt).min(1);
export type Signature = z.infer<typeof Signature>;

export function sameFelt(a: string, b: string): boolean {
  return BigInt(a) === BigInt(b);
}
