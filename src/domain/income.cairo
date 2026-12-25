//! A proof of income: what a payee claims about the invoices it was paid through the pool.
use core::hash::HashStateTrait;
use core::poseidon::PoseidonTrait;
use starknet::ContractAddress;
use super::invoice::Invoice;

const INCOME_CLAIM_TAG: felt252 = 'InvoiceThread.income.v1';

/// Basis points in one whole.
pub const BPS: u32 = 10_000;

/// What the payee reveals to whoever checks the claim. Only its hash reaches the chain.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct IncomeClaim {
    /// The account that was paid.
    pub payee: ContractAddress,
    pub token: ContractAddress,
    /// Unix times, inclusive: payments anchored in this range are counted.
    pub period_start: u64,
    pub period_end: u64,
    /// The payee received at least this, net of what it sent back to the same payers.
    pub threshold: u128,
    /// Payers who paid more than they got back.
    pub payer_count: u32,
    /// The largest share of the total from one payer, in basis points, rounded down.
    pub max_payer_share_bps: u32,
    /// Random, so nobody can test a guess of the claim against its hash.
    pub salt: felt252,
}

#[generate_trait]
pub impl IncomeClaimImpl of IncomeClaimTrait {
    fn hash(self: @IncomeClaim) -> felt252 {
        let payee: felt252 = (*self.payee).into();
        let token: felt252 = (*self.token).into();
        PoseidonTrait::new()
            .update(INCOME_CLAIM_TAG)
            .update(payee)
            .update(token)
            .update((*self.period_start).into())
            .update((*self.period_end).into())
            .update((*self.threshold).into())
            .update((*self.payer_count).into())
            .update((*self.max_payer_share_bps).into())
            .update(*self.salt)
            .finalize()
    }
}

/// One invoice the payee counts, with what it needs to find the paying note.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct PaidInvoice {
    pub invoice: Invoice,
    /// Opens the payment's commitment.
    pub blinding: felt252,
    pub attempt: u32,
    /// Index of the payer's channel among the payee's incoming channels in the pool.
    pub channel_index: u64,
    /// Index of the paying note in that channel, for the invoice's token.
    pub note_index: u32,
}
