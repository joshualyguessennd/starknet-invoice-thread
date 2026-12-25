//! The part of the standard account interface (SNIP-6) we rely on.

/// Value a SNIP-6 account returns from `is_valid_signature` for a valid signature.
pub const VALID: felt252 = 'VALID';

#[starknet::interface]
pub trait ISRC6<TContractState> {
    fn is_valid_signature(
        self: @TContractState, hash: felt252, signature: Array<felt252>,
    ) -> felt252;
}
