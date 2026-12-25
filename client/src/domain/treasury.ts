/**
 * How money should cross the edge of a privacy pool so that the crossing says as little as
 * possible about any one invoice.
 *
 * Deposits and withdrawals are public. Two things about them give payments away: an amount
 * that equals an invoice, and a moment that sits next to a payment. So money only ever
 * moves in a few standard sizes, and at times picked at random, unrelated to invoices.
 *
 * This does not hide totals: over time, what an account moved in and out still shows.
 */

/** One public movement to make: a standard size, and how long to wait before making it. */
export type Movement = { amount: bigint; afterSeconds: number };

/** Returns a number in [0, 1). Injected so that plans can be tested. */
export type Random = () => number;

const secureRandom: Random = () => {
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return value! / 2 ** 32;
};

function checkSizes(sizes: readonly bigint[]): bigint[] {
  const sorted = [...new Set(sizes)].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  if (sorted.length === 0 || sorted.some((size) => size <= 0n)) {
    throw new Error("standard sizes must be positive, and there must be at least one");
  }
  return sorted;
}

/**
 * The standard sizes to deposit so that the pool balance grows by at least `needed`. The
 * excess stays in the pool as a float for later invoices.
 *
 * Pass a round float here, not an invoice amount: the sizes hide the exact figure, but
 * their sum still tracks `needed`, and sums can be compared across the pool's two edges.
 */
export function depositSizes(needed: bigint, sizes: readonly bigint[]): bigint[] {
  const sorted = checkSizes(sizes);
  const smallest = sorted.at(-1)!;
  const chunks: bigint[] = [];
  let left = needed;
  for (const size of sorted) {
    while (left >= size) {
      chunks.push(size);
      left -= size;
    }
  }
  if (left > 0n) {
    // Every larger size has been used as often as it fits, so the smallest covers the rest.
    chunks.push(smallest);
  }
  return chunks;
}

/**
 * The standard sizes that can be withdrawn from `available`. Whatever does not fill a
 * standard size stays in the pool.
 */
export function withdrawalSizes(available: bigint, sizes: readonly bigint[]): bigint[] {
  const chunks: bigint[] = [];
  let left = available;
  for (const size of checkSizes(sizes)) {
    while (left >= size) {
      chunks.push(size);
      left -= size;
    }
  }
  return chunks;
}

/**
 * Spreads movements over a window: each gets a random moment in it, and they come back in
 * the order they should be made. The window should be long compared with how often
 * payments happen, so that a movement cannot be tied to the payment nearest to it.
 */
export function spread(
  amounts: readonly bigint[],
  windowSeconds: number,
  random: Random = secureRandom,
): Movement[] {
  if (!(windowSeconds >= 0)) {
    throw new Error("the window cannot be negative");
  }
  return amounts
    .map((amount) => ({ amount, afterSeconds: Math.floor(random() * windowSeconds) }))
    .sort((a, b) => a.afterSeconds - b.afterSeconds);
}
