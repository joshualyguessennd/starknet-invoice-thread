import { stark, type AccountInterface, type TypedData } from "starknet";
import type { TypedDataSigner } from "../application/ports.js";

/** Signs typed data with a starknet.js account (a local key or a connected wallet). */
export class AccountSigner implements TypedDataSigner {
  constructor(private readonly account: AccountInterface) {}

  get address(): string {
    return this.account.address;
  }

  async sign(data: TypedData): Promise<string[]> {
    return stark.formatSignature(await this.account.signMessage(data));
  }
}
