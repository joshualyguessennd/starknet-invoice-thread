//! The invoice: an off-chain document the payee signs. It never goes on-chain in clear;
//! only a blinded commitment to its hash does, when it is paid.

use core::hash::HashStateTrait;
use core::num::traits::Zero;
use core::poseidon::PoseidonTrait;
use starknet::ContractAddress;
use super::snip12;

const INVOICE_TYPE_HASH: felt252 = selector!(
    "\"Invoice\"(\"payee\":\"ContractAddress\",\"payer\":\"ContractAddress\",\"token\":\"ContractAddress\",\"amount\":\"u128\",\"invoice_id\":\"felt\",\"issued_at\":\"timestamp\",\"due_at\":\"timestamp\",\"terms_hash\":\"felt\")",
);

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct Invoice {
    /// Account that issues the invoice, signs it and is paid.
    pub payee: ContractAddress,
    /// Account expected to pay.
    pub payer: ContractAddress,
    /// ERC-20 the invoice is denominated in.
    pub token: ContractAddress,
    /// Amount due, in the token's smallest unit.
    pub amount: u128,
    /// Payee-chosen unique id, so two otherwise identical invoices hash differently.
    pub invoice_id: felt252,
    /// Unix time the invoice was issued.
    pub issued_at: u64,
    /// Unix time payment is due.
    pub due_at: u64,
    /// Hash of the off-chain terms (line items, references, notes).
    pub terms_hash: felt252,
}

#[generate_trait]
pub impl InvoiceImpl of InvoiceTrait {
    /// True when the invoice is well formed. Says nothing about who signed it.
    fn is_valid(self: @Invoice) -> bool {
        self.payee.is_non_zero()
            && self.payer.is_non_zero()
            && self.token.is_non_zero()
            && *self.payee != *self.payer
            && self.amount.is_non_zero()
            && self.invoice_id.is_non_zero()
            && *self.due_at >= *self.issued_at
    }

    /// SNIP-12 struct hash.
    fn struct_hash(self: @Invoice) -> felt252 {
        let payee: felt252 = (*self.payee).into();
        let payer: felt252 = (*self.payer).into();
        let token: felt252 = (*self.token).into();
        let amount: felt252 = (*self.amount).into();
        let issued_at: felt252 = (*self.issued_at).into();
        let due_at: felt252 = (*self.due_at).into();
        PoseidonTrait::new()
            .update(INVOICE_TYPE_HASH)
            .update(payee)
            .update(payer)
            .update(token)
            .update(amount)
            .update(*self.invoice_id)
            .update(issued_at)
            .update(due_at)
            .update(*self.terms_hash)
            .finalize()
    }

    /// The hash the payee signs. Also the invoice's identity everywhere else.
    fn message_hash(self: @Invoice, chain_id: felt252) -> felt252 {
        snip12::message_hash(chain_id, *self.payee, self.struct_hash())
    }
}

#[cfg(test)]
mod tests {
    use super::{Invoice, InvoiceTrait};

    fn sample() -> Invoice {
        Invoice {
            payee: 0xA.try_into().unwrap(),
            payer: 0xB.try_into().unwrap(),
            token: 0xC.try_into().unwrap(),
            amount: 1_000,
            invoice_id: 1,
            issued_at: 100,
            due_at: 200,
            terms_hash: 0x1234,
        }
    }

    #[test]
    fn sample_is_valid() {
        assert!(sample().is_valid());
    }

    #[test]
    fn rejects_zero_amount() {
        let mut invoice = sample();
        invoice.amount = 0;
        assert!(!invoice.is_valid());
    }

    #[test]
    fn rejects_self_invoice() {
        let mut invoice = sample();
        invoice.payer = invoice.payee;
        assert!(!invoice.is_valid());
    }

    #[test]
    fn rejects_due_before_issue() {
        let mut invoice = sample();
        invoice.due_at = 50;
        assert!(!invoice.is_valid());
    }

    #[test]
    fn hash_changes_with_any_field() {
        let base = sample().message_hash('SN_MAIN');

        let mut other = sample();
        other.amount = 1_001;
        assert_ne!(base, other.message_hash('SN_MAIN'));

        let mut other = sample();
        other.invoice_id = 2;
        assert_ne!(base, other.message_hash('SN_MAIN'));

        let mut other = sample();
        other.terms_hash = 0x9999;
        assert_ne!(base, other.message_hash('SN_MAIN'));

        assert_ne!(base, sample().message_hash('SN_SEPOLIA'));
    }
}
