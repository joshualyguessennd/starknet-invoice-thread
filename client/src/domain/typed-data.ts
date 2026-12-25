import type { TypedData } from "starknet";

/**
 * The SNIP-12 signing domain. Must match `domain::snip12` in the Cairo contracts, or
 * signatures made here will be rejected on-chain.
 */
export const DOMAIN_NAME = "InvoiceThread";
export const DOMAIN_VERSION = "1";
const REVISION = "1";

const STARKNET_DOMAIN_TYPE = [
  { name: "name", type: "shortstring" },
  { name: "version", type: "shortstring" },
  { name: "chainId", type: "shortstring" },
  { name: "revision", type: "shortstring" },
];

type FieldType = { name: string; type: string };

/** Builds the typed data a wallet shows the user and the account signs. */
export function buildTypedData(args: {
  chainId: string;
  primaryType: string;
  fields: FieldType[];
  message: Record<string, unknown>;
}): TypedData {
  return {
    types: {
      StarknetDomain: STARKNET_DOMAIN_TYPE,
      [args.primaryType]: args.fields,
    },
    primaryType: args.primaryType,
    domain: {
      name: DOMAIN_NAME,
      version: DOMAIN_VERSION,
      chainId: args.chainId,
      revision: REVISION,
    },
    message: args.message,
  };
}
