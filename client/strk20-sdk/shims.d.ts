// Modules the SDK imports for its hosted proving and discovery services (Oblivious HTTP).
// The local rail does not load that code, so the packages are not installed; these
// declarations only let the type checker get past the imports.
declare module "ohttp-ts" {
  export const OHTTPClient: any;
  export type OHTTPClient = any;
  export const KeyConfig: any;
  export type KeyConfig = any;
}
declare module "hpke" {
  export const CipherSuite: any;
  export type CipherSuite = any;
  export const KEM_DHKEM_X25519_HKDF_SHA256: any;
  export const KDF_HKDF_SHA256: any;
  export const AEAD_AES_128_GCM: any;
}
declare module "@starknet-io/starknet-types-0101" {
  export type INVOKE_TXN_V3 = any;
}
