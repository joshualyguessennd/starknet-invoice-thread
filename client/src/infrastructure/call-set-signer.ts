import {
  CallData,
  SignerInterface,
  hash,
  type AccountInterface,
  type Call,
  type InvocationsSignerDetails,
  type Signature,
  type TypedData,
} from "starknet";

// Must match `snip12.cairo` in the pool repository: domain `CallSet`, version 1, and the
// `CallSet` and `Call` types.
const CALL_SET_TYPES = {
  StarknetDomain: [
    { name: "name", type: "shortstring" },
    { name: "version", type: "shortstring" },
    { name: "chainId", type: "shortstring" },
    { name: "revision", type: "shortstring" },
  ],
  CallSet: [
    { name: "Calls", type: "Call*" },
    { name: "AdditionalData", type: "felt*" },
  ],
  Call: [
    { name: "To", type: "ContractAddress" },
    { name: "Selector", type: "selector" },
    { name: "Calldata", type: "felt*" },
  ],
};

/** The message an account signs to authorize a set of calls to a privacy pool. */
export function callSetTypedData(chainId: string, calls: Call[]): TypedData {
  return {
    types: CALL_SET_TYPES,
    primaryType: "CallSet",
    domain: { name: "CallSet", version: "1", chainId, revision: "1" },
    message: {
      Calls: calls.map((call) => ({
        To: call.contractAddress,
        Selector: hash.getSelectorFromName(call.entrypoint),
        Calldata: CallData.compile(call.calldata ?? []),
      })),
      AdditionalData: [],
    },
  };
}

/**
 * Authorizes privacy pool actions by signing typed data with an account, instead of
 * signing a transaction hash. A pool accepts either. Browser wallets can only do this one:
 * they sign typed data on request, but will not sign a transaction they do not send.
 *
 * The signed calldata contains the account's pool viewing key, so a wallet shows it in its
 * signing prompt.
 */
export class CallSetSigner extends SignerInterface {
  constructor(private readonly account: AccountInterface) {
    super();
  }

  signTransaction(calls: Call[], details: InvocationsSignerDetails): Promise<Signature> {
    return this.account.signMessage(callSetTypedData(details.chainId, calls));
  }

  signMessage(typedData: TypedData): Promise<Signature> {
    return this.account.signMessage(typedData);
  }

  getPubKey(): Promise<string> {
    return Promise.reject(new Error("a typed-data signer has no key of its own"));
  }

  signDeployAccountTransaction(): Promise<Signature> {
    return Promise.reject(new Error("a typed-data signer only authorizes pool actions"));
  }

  signDeclareTransaction(): Promise<Signature> {
    return Promise.reject(new Error("a typed-data signer only authorizes pool actions"));
  }
}
