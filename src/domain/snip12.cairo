//! SNIP-12 (revision 1) typed-data hashing, so wallets can show an invoice or receipt in
//! clear before the account signs it.

use core::hash::HashStateTrait;
use core::poseidon::PoseidonTrait;
use starknet::ContractAddress;

pub const DOMAIN_NAME: felt252 = 'InvoiceThread';
/// The number 1, not the short string '1'. Wallets and starknet.js encode a numeric string
/// such as "1" as the number, so the short string would produce a different hash and every
/// wallet signature would be rejected. Checked against starknet.js 10.8.0.
pub const DOMAIN_VERSION: felt252 = 1;

const REVISION: felt252 = 1;
const MESSAGE_PREFIX: felt252 = 'StarkNet Message';
const STARKNET_DOMAIN_TYPE_HASH: felt252 = selector!(
    "\"StarknetDomain\"(\"name\":\"shortstring\",\"version\":\"shortstring\",\"chainId\":\"shortstring\",\"revision\":\"shortstring\")",
);

/// Hash of the signing domain. Binding the chain id stops a signature made for one network
/// from being replayed on another.
pub fn domain_separator(chain_id: felt252) -> felt252 {
    PoseidonTrait::new()
        .update(STARKNET_DOMAIN_TYPE_HASH)
        .update(DOMAIN_NAME)
        .update(DOMAIN_VERSION)
        .update(chain_id)
        .update(REVISION)
        .finalize()
}

/// The hash an account signs: prefix, domain, signer and the struct being signed.
pub fn message_hash(chain_id: felt252, signer: ContractAddress, struct_hash: felt252) -> felt252 {
    PoseidonTrait::new()
        .update(MESSAGE_PREFIX)
        .update(domain_separator(chain_id))
        .update(signer.into())
        .update(struct_hash)
        .finalize()
}

#[cfg(test)]
mod tests {
    use super::{domain_separator, message_hash};

    #[test]
    fn domain_separator_depends_on_chain() {
        assert_ne!(domain_separator('SN_MAIN'), domain_separator('SN_SEPOLIA'));
    }

    #[test]
    fn message_hash_depends_on_signer() {
        let a = message_hash('SN_MAIN', 0x1.try_into().unwrap(), 42);
        let b = message_hash('SN_MAIN', 0x2.try_into().unwrap(), 42);
        assert_ne!(a, b);
    }
}
