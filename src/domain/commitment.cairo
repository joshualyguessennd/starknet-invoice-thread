//! The payment commitment: the only trace of an invoice that reaches the chain.
//!
//! `commitment = H(tag, invoice_hash, blinding, attempt)`
//!
//! - `blinding` is a random secret picked by the payer. Without it, anyone who guesses the
//!   invoice could test the guess against the chain.
//! - `attempt` lets the payer pay the same invoice again (after a failed or wrong payment)
//!   without reusing a commitment.
//!
//! Revealing `(invoice, blinding, attempt)` to a third party opens the commitment.

use core::hash::HashStateTrait;
use core::num::traits::Zero;
use core::poseidon::PoseidonTrait;
use super::errors;

const COMMITMENT_TAG: felt252 = 'InvoiceThread.commitment.v1';

pub fn compute(invoice_hash: felt252, blinding: felt252, attempt: u32) -> felt252 {
    assert(blinding.is_non_zero(), errors::ZERO_BLINDING);
    PoseidonTrait::new()
        .update(COMMITMENT_TAG)
        .update(invoice_hash)
        .update(blinding)
        .update(attempt.into())
        .finalize()
}

#[cfg(test)]
mod tests {
    use super::compute;

    #[test]
    fn is_deterministic() {
        assert_eq!(compute(1, 2, 0), compute(1, 2, 0));
    }

    #[test]
    fn changes_with_each_input() {
        let base = compute(1, 2, 0);
        assert_ne!(base, compute(9, 2, 0));
        assert_ne!(base, compute(1, 9, 0));
        assert_ne!(base, compute(1, 2, 1));
    }

    #[test]
    #[should_panic(expected: 'Blinding is zero')]
    fn rejects_zero_blinding() {
        compute(1, 0, 0);
    }
}
