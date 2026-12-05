import { sameFelt } from "./felt.js";

/**
 * Measuring what the edges of a privacy pool give away.
 *
 * A pool hides transfers, but not the money going in and out. This module plays an
 * outsider who sees only those public movements and tries to work out who paid whom. Its
 * success rate, compared with guessing blindly, is the measure of how much a pattern of
 * deposits and withdrawals leaks.
 */

/** A public movement into or out of a pool, as anyone can read it from the chain. */
export type PoolFlow = {
  kind: "deposit" | "withdrawal";
  /** The depositing account, or the address a withdrawal was paid out to. */
  account: string;
  token: string;
  amount: bigint;
  block: number;
  txHash: string;
};

/** A payment that really happened. Known to the simulator, never shown to the attacker. */
export type TruePayment = { payer: string; payee: string; token: string };

/** The attacker's claim that the money in a withdrawal came from a depositor. */
export type LinkGuess = {
  payer: string;
  payee: string;
  deposit: PoolFlow;
  withdrawal: PoolFlow;
  /** What the guess rests on. */
  reason: "same-amount" | "closest-total" | "latest-deposit";
};

export type LinkScore = {
  /** Accounts that withdrew, each of which the attacker had to name a payer for. */
  payees: number;
  /** How many it attributed to an account that really paid them. */
  linked: number;
  /** linked / payees. */
  accuracy: number;
  /** The accuracy expected from picking a candidate depositor at random. */
  chance: number;
};

/** Deposits that could have funded a withdrawal: same token, earlier, another account. */
function candidates(flows: PoolFlow[], withdrawal: PoolFlow): PoolFlow[] {
  return flows.filter(
    (flow) =>
      flow.kind === "deposit" &&
      sameFelt(flow.token, withdrawal.token) &&
      flow.block <= withdrawal.block &&
      !sameFelt(flow.account, withdrawal.account),
  );
}

/**
 * The latest deposit of the one depositor whose total is closest to the total withdrawn by
 * this withdrawal's account. Undefined when two depositors are equally close: a tie tells
 * the attacker nothing.
 */
function closestTotal(
  flows: PoolFlow[],
  possible: PoolFlow[],
  withdrawal: PoolFlow,
): PoolFlow | undefined {
  const withdrawn = flows
    .filter(
      (flow) =>
        flow.kind === "withdrawal" &&
        sameFelt(flow.account, withdrawal.account) &&
        sameFelt(flow.token, withdrawal.token),
    )
    .reduce((sum, flow) => sum + flow.amount, 0n);

  const totals = new Map<bigint, bigint>();
  for (const deposit of possible) {
    const account = BigInt(deposit.account);
    totals.set(account, (totals.get(account) ?? 0n) + deposit.amount);
  }
  const distance = (total: bigint) => (total > withdrawn ? total - withdrawn : withdrawn - total);
  const ranked = [...totals].sort(([, a], [, b]) => (distance(a) < distance(b) ? -1 : 1));
  const [best, next] = ranked;
  if (!best || (next && distance(next[1]) === distance(best[1]))) {
    return undefined;
  }
  return possible.filter((deposit) => BigInt(deposit.account) === best[0]).at(-1);
}

/**
 * The attacker. For each withdrawal it names one depositor as the payer:
 *
 * 1. A deposit of exactly the same amount, the latest one not yet matched to another
 *    withdrawal. Equal amounts in and out are the strongest signal there is.
 * 2. Otherwise the one depositor whose total deposits are closest to everything the
 *    withdrawing account took out. Splitting an amount into pieces does not hide its sum.
 * 3. Otherwise the latest deposit before it, on the idea that money moves through quickly.
 *
 * These are the things an analyst tries first. Beating them is necessary, not
 * sufficient: a better analyst may still do better.
 */
export function guessLinks(flows: PoolFlow[]): LinkGuess[] {
  const ordered = [...flows].sort((a, b) => a.block - b.block);
  const matched = new Set<PoolFlow>();
  const guesses: LinkGuess[] = [];

  for (const withdrawal of ordered.filter((flow) => flow.kind === "withdrawal")) {
    const possible = candidates(ordered, withdrawal);
    const sameAmount = possible.filter(
      (deposit) => deposit.amount === withdrawal.amount && !matched.has(deposit),
    );
    const exact = sameAmount.at(-1);
    const byTotal = exact ? undefined : closestTotal(ordered, possible, withdrawal);
    const deposit = exact ?? byTotal ?? possible.at(-1);
    if (!deposit) {
      continue;
    }
    if (exact) {
      matched.add(exact);
    }
    guesses.push({
      payer: deposit.account,
      payee: withdrawal.account,
      deposit,
      withdrawal,
      reason: exact ? "same-amount" : byTotal ? "closest-total" : "latest-deposit",
    });
  }
  return guesses;
}

/**
 * Compares the attacker's guesses with what really happened, one verdict per account that
 * withdrew. Where its guesses for an account disagree, the payer it named most often counts.
 */
export function scoreLinks(flows: PoolFlow[], guesses: LinkGuess[], truth: TruePayment[]): LinkScore {
  const paid = (payer: bigint, payee: bigint, token: string) =>
    truth.some(
      (payment) =>
        BigInt(payment.payer) === payer &&
        BigInt(payment.payee) === payee &&
        sameFelt(payment.token, token),
    );

  const withdrawals = flows.filter((flow) => flow.kind === "withdrawal");
  const payees = [...new Set(withdrawals.map((flow) => BigInt(flow.account)))];
  let linked = 0;
  let chance = 0;
  for (const payee of payees) {
    const own = withdrawals.filter((flow) => BigInt(flow.account) === payee);
    const token = own[0]!.token;

    const votes = new Map<bigint, number>();
    for (const guess of guesses.filter((candidate) => own.includes(candidate.withdrawal))) {
      const payer = BigInt(guess.payer);
      votes.set(payer, (votes.get(payer) ?? 0) + 1);
    }
    const [named] = [...votes].sort(([, a], [, b]) => b - a);
    if (named && paid(named[0], payee, token)) {
      linked += 1;
    }

    // Blind guessing: one of the accounts that deposited before the payee's last
    // withdrawal, picked evenly.
    const depositors = [
      ...new Set(candidates(flows, own.at(-1)!).map((deposit) => BigInt(deposit.account))),
    ];
    if (depositors.length > 0) {
      chance += depositors.filter((payer) => paid(payer, payee, token)).length / depositors.length;
    }
  }
  const total = payees.length;
  return {
    payees: total,
    linked,
    accuracy: total === 0 ? 0 : linked / total,
    chance: total === 0 ? 0 : chance / total,
  };
}
