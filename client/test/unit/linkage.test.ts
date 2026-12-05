import { describe, expect, it } from "vitest";
import {
  guessLinks,
  scoreLinks,
  type PoolFlow,
  type TruePayment,
} from "../../src/domain/linkage.js";

const TOKEN = "0x51";
const [BUYER_A, BUYER_B, BUYER_C] = ["0xa1", "0xa2", "0xa3"];
const [SUPPLIER_X, SUPPLIER_Y, SUPPLIER_Z] = ["0xb1", "0xb2", "0xb3"];

let nextTx = 0;
function flow(kind: PoolFlow["kind"], account: string, amount: bigint, block: number): PoolFlow {
  nextTx += 1;
  return { kind, account, token: TOKEN, amount, block, txHash: `0x${nextTx.toString(16)}` };
}
const paid = (payer: string, payee: string): TruePayment => ({ payer, payee, token: TOKEN });

describe("linking deposits to withdrawals", () => {
  it("links every payment when each amount goes in and comes out unchanged", () => {
    const flows = [
      flow("deposit", BUYER_A, 25n, 1),
      flow("deposit", BUYER_B, 40n, 2),
      flow("deposit", BUYER_C, 65n, 3),
      // Withdrawn in a different order than deposited: timing alone would mislead.
      flow("withdrawal", SUPPLIER_Y, 40n, 10),
      flow("withdrawal", SUPPLIER_Z, 65n, 11),
      flow("withdrawal", SUPPLIER_X, 25n, 12),
    ];
    const truth = [
      paid(BUYER_A, SUPPLIER_X),
      paid(BUYER_B, SUPPLIER_Y),
      paid(BUYER_C, SUPPLIER_Z),
    ];

    const guesses = guessLinks(flows);
    const score = scoreLinks(flows, guesses, truth);

    expect(guesses.every((guess) => guess.reason === "same-amount")).toBe(true);
    expect(score).toMatchObject({ payees: 3, linked: 3, accuracy: 1 });
    expect(score.chance).toBeCloseTo(1 / 3);
  });

  it("matches one deposit to one withdrawal when amounts repeat", () => {
    const flows = [
      flow("deposit", BUYER_A, 50n, 1),
      flow("deposit", BUYER_B, 50n, 2),
      flow("withdrawal", SUPPLIER_X, 50n, 5),
      flow("withdrawal", SUPPLIER_Y, 50n, 6),
    ];

    const payers = guessLinks(flows).map((guess) => guess.payer);

    expect(payers).toEqual([BUYER_B, BUYER_A]);
  });

  it("does no better than chance when everyone moves the same amount", () => {
    // Three buyers deposit 100 each; the suppliers withdraw 100 each, later, in an order
    // unrelated to who paid them.
    const flows = [
      flow("deposit", BUYER_A, 100n, 1),
      flow("deposit", BUYER_B, 100n, 2),
      flow("deposit", BUYER_C, 100n, 3),
      flow("withdrawal", SUPPLIER_X, 100n, 20),
      flow("withdrawal", SUPPLIER_Y, 100n, 21),
      flow("withdrawal", SUPPLIER_Z, 100n, 22),
    ];
    const truth = [
      paid(BUYER_A, SUPPLIER_X),
      paid(BUYER_B, SUPPLIER_Y),
      paid(BUYER_C, SUPPLIER_Z),
    ];

    const score = scoreLinks(flows, guessLinks(flows), truth);

    expect(score.accuracy).toBeLessThanOrEqual(score.chance + 1e-9);
  });

  it("sees through an amount split into pieces, by comparing totals", () => {
    const flows = [
      flow("deposit", BUYER_A, 60n, 1),
      flow("deposit", BUYER_B, 200n, 2),
      flow("withdrawal", SUPPLIER_X, 20n, 5),
      flow("withdrawal", SUPPLIER_X, 20n, 6),
      flow("withdrawal", SUPPLIER_X, 20n, 7),
    ];

    const guesses = guessLinks(flows);
    const score = scoreLinks(flows, guesses, [paid(BUYER_A, SUPPLIER_X)]);

    expect(guesses.map((guess) => guess.reason)).toEqual(Array(3).fill("closest-total"));
    expect(score).toMatchObject({ payees: 1, linked: 1, accuracy: 1, chance: 0.5 });
  });

  it("falls back to the latest deposit when amounts and totals say nothing", () => {
    const flows = [
      flow("deposit", BUYER_A, 100n, 1),
      flow("deposit", BUYER_B, 100n, 4),
      flow("withdrawal", SUPPLIER_X, 20n, 5),
    ];

    const [guess] = guessLinks(flows);

    expect(guess).toMatchObject({ payer: BUYER_B, payee: SUPPLIER_X, reason: "latest-deposit" });
  });

  it("ignores deposits that came later, in another token, or from the withdrawing account", () => {
    const flows = [
      flow("deposit", SUPPLIER_X, 30n, 1),
      { ...flow("deposit", BUYER_A, 30n, 2), token: "0x52" },
      flow("withdrawal", SUPPLIER_X, 30n, 5),
      flow("deposit", BUYER_B, 30n, 9),
    ];

    expect(guessLinks(flows)).toEqual([]);
    expect(scoreLinks(flows, [], [])).toEqual({ payees: 1, linked: 0, accuracy: 0, chance: 0 });
  });
});
