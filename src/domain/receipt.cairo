//! The receipt: an off-chain statement the payee signs once it has found the payment.

use core::hash::HashStateTrait;
use core::num::traits::Zero;
use core::poseidon::PoseidonTrait;
use starknet::ContractAddress;
use super::snip12;

const RECEIPT_TYPE_HASH: felt252 = selector!(
    "\"Receipt\"(\"invoice_hash\":\"felt\",\"commitment\":\"felt\",\"tx_hash\":\"felt\",\"paid_at\":\"timestamp\")",
);

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct Receipt {
    /// Message hash of the invoice being acknowledged.
    pub invoice_hash: felt252,
    /// The commitment the payer anchored on-chain for this payment.
    pub commitment: felt252,
    /// Hash of the transaction that carried the payment.
    pub tx_hash: felt252,
    /// Unix time the payee recorded the payment.
    pub paid_at: u64,
}

#[generate_trait]
pub impl ReceiptImpl of ReceiptTrait {
    fn is_valid(self: @Receipt) -> bool {
        self.invoice_hash.is_non_zero()
            && self.commitment.is_non_zero()
            && self.tx_hash.is_non_zero()
    }

    /// SNIP-12 struct hash.
    fn struct_hash(self: @Receipt) -> felt252 {
        let paid_at: felt252 = (*self.paid_at).into();
        PoseidonTrait::new()
            .update(RECEIPT_TYPE_HASH)
            .update(*self.invoice_hash)
            .update(*self.commitment)
            .update(*self.tx_hash)
            .update(paid_at)
            .finalize()
    }

    /// The hash the payee signs.
    fn message_hash(self: @Receipt, chain_id: felt252, payee: ContractAddress) -> felt252 {
        snip12::message_hash(chain_id, payee, self.struct_hash())
    }
}
