use starknet::ContractAddress;

/// A deposit into an open note, as the STRK20 pool expects it back from a callback.
///
/// Mirrors `privacy::objects::OpenNoteDeposit` from starkware-libs/starknet-privacy
/// (tag PRIVACY-0.14.4-RC.2). The layout must match, since the pool deserialises our return
/// data into it.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct OpenNoteDeposit {
    pub note_id: felt252,
    pub token: ContractAddress,
    pub amount: u128,
}

/// The callback the STRK20 privacy pool makes on a contract named in a private
/// transaction's `InvokeExternal` action. The pool calls the `privacy_invoke` selector with
/// the caller-supplied calldata and decodes the return value as a list of deposits into
/// open notes.
#[starknet::interface]
pub trait IPrivacyInvokable<TContractState> {
    /// Anchors a commitment on the STRK20 rail and binds it to `note_id`, the encrypted note
    /// the same transaction creates for the payee. Only the pool may call it. A note is
    /// bound once: it cannot be counted as the payment of a second invoice. Returns no
    /// deposits: this contract never holds funds.
    fn privacy_invoke(
        ref self: TContractState, commitment: felt252, note_id: felt252,
    ) -> Span<OpenNoteDeposit>;
}
