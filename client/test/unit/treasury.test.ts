import { describe, expect, it } from "vitest";
import { depositSizes, spread, withdrawalSizes } from "../../src/domain/treasury.js";

const SIZES = [20n, 100n, 500n];
const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);

describe("moving money across the pool's edge in standard sizes", () => {
  it("deposits at least what is needed, in standard sizes only", () => {
    for (const needed of [1n, 20n, 25n, 99n, 100n, 101n, 640n, 1234n]) {
      const chunks = depositSizes(needed, SIZES);
      expect(chunks.every((chunk) => SIZES.includes(chunk))).toBe(true);
      expect(sum(chunks)).toBeGreaterThanOrEqual(needed);
    }
  });

  it("uses the largest sizes that fit, then one more movement for the rest", () => {
    expect(depositSizes(25n, SIZES)).toEqual([20n, 20n]);
    expect(depositSizes(120n, SIZES)).toEqual([100n, 20n]);
    expect(depositSizes(645n, SIZES)).toEqual([500n, 100n, 20n, 20n, 20n]);
  });

  it("never deposits an invoice amount as is, unless it is a standard size", () => {
    expect(depositSizes(65n, SIZES)).not.toContain(65n);
  });

  it("withdraws standard sizes only and leaves the rest in the pool", () => {
    expect(withdrawalSizes(65n, SIZES)).toEqual([20n, 20n, 20n]);
    expect(withdrawalSizes(730n, SIZES)).toEqual([500n, 100n, 100n, 20n]);
    expect(withdrawalSizes(19n, SIZES)).toEqual([]);
  });

  it("rejects unusable sizes", () => {
    expect(() => depositSizes(10n, [])).toThrow();
    expect(() => withdrawalSizes(10n, [0n, 20n])).toThrow();
  });

  it("spreads movements over the window, in the order to make them", () => {
    const rolls = [0.9, 0.1, 0.5];
    const plan = spread([100n, 20n, 500n], 3600, () => rolls.shift()!);

    expect(plan).toEqual([
      { amount: 20n, afterSeconds: 360 },
      { amount: 500n, afterSeconds: 1800 },
      { amount: 100n, afterSeconds: 3240 },
    ]);
  });

  it("keeps every movement inside the window with real randomness", () => {
    const plan = spread(Array(50).fill(100n), 600);

    expect(plan).toHaveLength(50);
    expect(plan.every((move) => move.afterSeconds >= 0 && move.afterSeconds < 600)).toBe(true);
  });
});
