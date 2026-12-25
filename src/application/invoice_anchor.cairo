use starknet::ContractAddress;
use crate::domain::anchor::AnchorRecord;
use crate::domain::invoice::Invoice;
use crate::domain::receipt::Receipt;

/// Records that an invoice was paid, as a blinded commitment, and lets a third party check
/// the off-chain documents against it.
///
/// Anchoring through the STRK20 pool goes through `IPrivacyInvokable`, not this interface.
#[starknet::interface]
pub trait IInvoiceAnchor<TContractState> {
    /// Anchors a commitment for the caller, on the direct rail. Meant to be called in the
    /// same multicall as the payment. The record is bound to the caller, so nobody else can
    /// anchor on a payer's behalf or block them by anchoring first.
    fn anchor_payment(ref self: TContractState, commitment: felt252);

    /// The record of a commitment anchored through the STRK20 pool, if any.
    fn get_pool_anchor(self: @TContractState, commitment: felt252) -> Option<AnchorRecord>;

    /// The commitment a pool note is bound to, or zero if it is not bound.
    fn get_note_binding(self: @TContractState, note_id: felt252) -> felt252;

    /// The record of a commitment `payer` anchored on the direct rail, if any.
    fn get_direct_anchor(
        self: @TContractState, payer: ContractAddress, commitment: felt252,
    ) -> Option<AnchorRecord>;

    /// True when the invoice is well formed and its payee's account signed it.
    fn verify_invoice(self: @TContractState, invoice: Invoice, signature: Array<felt252>) -> bool;

    /// True when the receipt is well formed and `payee`'s account signed it.
    fn verify_receipt(
        self: @TContractState, receipt: Receipt, payee: ContractAddress, signature: Array<felt252>,
    ) -> bool;

    /// Opens a commitment: returns the anchor record for this invoice, blinding and attempt,
    /// if one exists. The pool rail is checked first, then the direct rail for the invoice's
    /// payer.
    fn verify_opening(
        self: @TContractState, invoice: Invoice, blinding: felt252, attempt: u32,
    ) -> Option<AnchorRecord>;

    /// The invoice's message hash on this chain, as the payee signs it.
    fn invoice_hash(self: @TContractState, invoice: Invoice) -> felt252;

    /// The STRK20 pool this contract accepts `privacy_invoke` calls from.
    fn pool(self: @TContractState) -> ContractAddress;
}
