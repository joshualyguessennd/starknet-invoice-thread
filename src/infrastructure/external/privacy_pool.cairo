use starknet::ContractAddress;
use crate::domain::pool_crypto::EncChannelInfo;

/// A note as the STRK20 pool stores it. Mirrors `privacy::objects::Note` from
/// starkware-libs/starknet-privacy (tag PRIVACY-0.14.4-RC.2); the layout must match, since
/// we deserialise the pool's return data into it.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct PoolNote {
    /// `(salt, amount)` packed, the amount encrypted for encrypted notes. Zero when the
    /// note does not exist.
    pub packed_value: felt252,
    /// The token of an open note, zero for an encrypted note.
    pub token: ContractAddress,
}

/// The part of the pool's views the anchor reads.
#[starknet::interface]
pub trait IPrivacyPoolNotes<TContractState> {
    /// The note, or a zero struct if it does not exist.
    fn get_note(self: @TContractState, note_id: felt252) -> PoolNote;
}

/// The part of the pool's views a payee reads to find what it was paid.
#[starknet::interface]
pub trait IPrivacyPoolViews<TContractState> {
    /// The note, or a zero struct if it does not exist.
    fn get_note(self: @TContractState, note_id: felt252) -> PoolNote;
    /// The public viewing key of a user, or zero if none is set. Set once.
    fn get_public_key(self: @TContractState, user_addr: ContractAddress) -> felt252;
    /// The `channel_index`-th channel opened to `recipient_addr`. Reverts past the end.
    fn get_channel_info(
        self: @TContractState, recipient_addr: ContractAddress, channel_index: u64,
    ) -> EncChannelInfo;
    /// True for a channel the pool opened.
    fn channel_exists(self: @TContractState, channel_marker: felt252) -> bool;
}
