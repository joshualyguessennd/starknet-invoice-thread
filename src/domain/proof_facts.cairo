//! Proof facts: what Starknet passes a contract about the proof a transaction carries.
//! Starknet checks the proof itself before the transaction runs; these checks bind it to
//! one contract and one claim. Mirrors `validate_proof` in starknet-privacy
//! `packages/privacy/src/privacy.cairo` (tag PRIVACY-0.14.4-RC.2), as run on Sepolia by
//! `spikes/proven-claim`.
use core::poseidon::poseidon_hash_span;
use starknet::ContractAddress;
use super::errors;

pub const VIRTUAL_SNOS: felt252 = 'VIRTUAL_SNOS';
pub const VIRTUAL_SNOS0: felt252 = 'VIRTUAL_SNOS0';

/// Same layout as `ProofFacts` in starknet-privacy `packages/privacy/src/utils.cairo`.
#[derive(Drop, Serde, Copy)]
pub struct ProofFacts {
    pub proof_version: felt252,
    pub program_variant: felt252,
    pub virtual_program_hash: felt252,
    pub starknet_os_output_version: felt252,
    pub base_block_number: u64,
    pub base_block_hash: felt252,
    pub starknet_os_config_hash: felt252,
    pub message_to_l1_hashes: Span<felt252>,
}

/// Hash of the L2→L1 message `[class_hash, claim]` sent to address 0 from `from`:
/// poseidon(from, to, payload length, payload...), as the virtual OS reports it.
pub fn claim_message_hash(from: ContractAddress, class_hash: felt252, claim: felt252) -> felt252 {
    poseidon_hash_span([from.into(), 0, 2, class_hash, claim].span())
}

/// Checks that `proof_facts` prove exactly one message, `expected_message_hash`, from a run
/// at most `validity_blocks` old. Returns the run's base block number.
pub fn check(
    mut proof_facts: Span<felt252>,
    current_block_number: u64,
    validity_blocks: u64,
    expected_message_hash: felt252,
) -> u64 {
    assert(!proof_facts.is_empty(), errors::EMPTY_PROOF_FACTS);
    let facts: ProofFacts = Serde::deserialize(ref proof_facts)
        .expect(errors::PROOF_FACTS_DESERIALIZE);
    assert(proof_facts.is_empty(), errors::INVALID_PROOF_FACTS);
    assert(facts.program_variant == VIRTUAL_SNOS, errors::INVALID_PROGRAM_VARIANT);
    assert(facts.starknet_os_output_version == VIRTUAL_SNOS0, errors::INVALID_OS_OUTPUT_VERSION);

    let base = facts.base_block_number;
    assert(base < current_block_number, errors::INVALID_BASE_BLOCK);
    assert(current_block_number <= base + validity_blocks, errors::PROOF_EXPIRED);
    assert(facts.message_to_l1_hashes == [expected_message_hash].span(), errors::INVALID_PROOF_MSG);
    base
}
