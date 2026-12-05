import { hash, num, type ProviderInterface } from "starknet";
import type { PoolFlow } from "../domain/linkage.js";

// `Deposit { #[key] user_addr, #[key] token, amount }` and
// `Withdrawal { enc_user_addr, #[key] to_addr, #[key] token, amount }` in the pool's
// events.cairo. In both, keys are [selector, account, token] and the amount is the last
// data element.
const DEPOSIT = num.toHex(hash.starknetKeccak("Deposit"));
const WITHDRAWAL = num.toHex(hash.starknetKeccak("Withdrawal"));

/**
 * Reads every deposit into and withdrawal from a privacy pool, oldest first. This is
 * exactly what an outsider can see of the pool's edges: it uses no key and no private
 * state.
 */
export async function readPoolFlows(
  provider: ProviderInterface,
  pool: string,
  fromBlock = 0,
): Promise<PoolFlow[]> {
  const flows: PoolFlow[] = [];
  let continuation: string | undefined;
  do {
    const page = await provider.getEvents({
      address: pool,
      from_block: { block_number: fromBlock },
      to_block: "latest",
      keys: [[DEPOSIT, WITHDRAWAL]],
      chunk_size: 100,
      ...(continuation ? { continuation_token: continuation } : {}),
    });
    for (const event of page.events) {
      const [selector, account, token] = event.keys;
      const amount = event.data.at(-1);
      if (!selector || !account || !token || !amount || event.block_number === undefined) {
        continue;
      }
      flows.push({
        kind: BigInt(selector) === BigInt(DEPOSIT) ? "deposit" : "withdrawal",
        account,
        token,
        amount: BigInt(amount),
        block: event.block_number,
        txHash: event.transaction_hash,
      });
    }
    continuation = page.continuation_token;
  } while (continuation);
  return flows.sort((a, b) => a.block - b.block);
}
