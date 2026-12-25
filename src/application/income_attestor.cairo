use starknet::ContractAddress;
use crate::domain::income::{IncomeClaim, PaidInvoice};

/// Proves income received through the STRK20 pool without showing invoices, payers or
/// amounts.
///
/// The payee runs `attest` in the prover's virtual block, never in a real transaction: its
/// inputs, the viewing key among them, stay on the payee's machine and only the proof is
/// published. `attest` checks every invoice against the pool and the anchor, then emits the
/// claim's hash. A real transaction carrying the proof then calls `record_claim`.
#[starknet::interface]
pub trait IIncomeAttestor<TContractState> {
    /// Checks that the caller was paid each invoice through the pool within the claim's
    /// period, nets out what it sent back to the same payers, and that the result meets
    /// the claim. Emits `[class_hash, claim hash]` as an L2→L1 message.
    fn attest(
        ref self: TContractState,
        viewing_key: felt252,
        invoices: Array<PaidInvoice>,
        claim: IncomeClaim,
    );

    /// Records a claim hash if the transaction's proof facts prove `attest` emitted it.
    fn record_claim(ref self: TContractState, claim_hash: felt252);

    /// The base block number of the proof that recorded the claim hash, or 0.
    fn get_claim(self: @TContractState, claim_hash: felt252) -> u64;

    fn pool(self: @TContractState) -> ContractAddress;
    fn anchor(self: @TContractState) -> ContractAddress;
}
