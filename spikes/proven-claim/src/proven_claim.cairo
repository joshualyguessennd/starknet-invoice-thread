use starknet::ContractAddress;

/// Proof facts as Starknet hands them to a contract in `tx_info.proof_facts`.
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

pub const VIRTUAL_SNOS: felt252 = 'VIRTUAL_SNOS';
pub const VIRTUAL_SNOS0: felt252 = 'VIRTUAL_SNOS0';

pub mod errors {
    pub const EMPTY_PROOF_FACTS: felt252 = 'EMPTY_PROOF_FACTS';
    pub const PROOF_FACTS_DESERIALIZE_ERROR: felt252 = 'PROOF_FACTS_DESERIALIZE_ERROR';
    pub const INVALID_PROOF_FACTS: felt252 = 'INVALID_PROOF_FACTS';
    pub const INVALID_PROGRAM_VARIANT: felt252 = 'INVALID_PROGRAM_VARIANT';
    pub const INVALID_OS_OUTPUT_VERSION: felt252 = 'INVALID_OS_OUTPUT_VERSION';
    pub const INVALID_BASE_BLOCK_NUMBER: felt252 = 'INVALID_BASE_BLOCK_NUMBER';
    pub const PROOF_EXPIRED: felt252 = 'PROOF_EXPIRED';
    pub const INVALID_PROOF_MSG: felt252 = 'INVALID_PROOF_MSG';
    pub const ZERO_CLAIM: felt252 = 'ZERO_CLAIM';
    pub const CLAIM_ALREADY_RECORDED: felt252 = 'CLAIM_ALREADY_RECORDED';
}

#[starknet::interface]
pub trait IProvenClaim<T> {
    /// Run inside the prover's virtual block: emits the L2→L1 message a proof commits to.
    fn emit_claim(ref self: T, claim: felt252);
    /// Run in a real transaction carrying `proof_facts`: records `claim` if the proof covers it.
    fn record_claim(ref self: T, claim: felt252);
    /// Base block number of the proof that recorded `claim`, or 0 if it was never recorded.
    fn get_claim(self: @T, claim: felt252) -> u64;
}

/// Hash of the single L2→L1 message `emit_claim` sends from `contract_address`, computed as
/// starknet-privacy's `compute_message_hash`: poseidon(from, to = 0, payload) with payload
/// `[class_hash, claim]` serialized as a length-prefixed array.
pub fn claim_message_hash(
    contract_address: ContractAddress, class_hash: felt252, claim: felt252,
) -> felt252 {
    core::poseidon::poseidon_hash_span(
        array![contract_address.into(), 0, 2, class_hash, claim].span(),
    )
}

#[starknet::contract]
pub mod ProvenClaim {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::syscalls::{
        get_class_hash_at_syscall, get_execution_info_v3_syscall, send_message_to_l1_syscall,
    };
    use starknet::{SyscallResultTrait, get_contract_address};
    use super::{IProvenClaim, ProofFacts, VIRTUAL_SNOS, VIRTUAL_SNOS0, claim_message_hash, errors};

    #[storage]
    struct Storage {
        proof_validity_blocks: u64,
        claims: Map<felt252, u64>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        ClaimRecorded: ClaimRecorded,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ClaimRecorded {
        #[key]
        pub claim: felt252,
        pub base_block_number: u64,
    }

    #[constructor]
    fn constructor(ref self: ContractState, proof_validity_blocks: u64) {
        self.proof_validity_blocks.write(proof_validity_blocks);
    }

    #[abi(embed_v0)]
    impl ProvenClaimImpl of IProvenClaim<ContractState> {
        fn emit_claim(ref self: ContractState, claim: felt252) {
            assert(claim.is_non_zero(), errors::ZERO_CLAIM);
            let class_hash = get_class_hash_at_syscall(get_contract_address()).unwrap_syscall();
            send_message_to_l1_syscall(
                to_address: Zero::zero(), payload: array![class_hash.into(), claim].span(),
            )
                .unwrap_syscall();
        }

        fn record_claim(ref self: ContractState, claim: felt252) {
            assert(claim.is_non_zero(), errors::ZERO_CLAIM);
            assert(self.claims.read(claim).is_zero(), errors::CLAIM_ALREADY_RECORDED);
            let base_block_number = self.validate_proof(:claim);
            self.claims.write(claim, base_block_number);
            self.emit(ClaimRecorded { claim, base_block_number });
        }

        fn get_claim(self: @ContractState, claim: felt252) -> u64 {
            self.claims.read(claim)
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        /// Mirrors `validate_proof` in starknet-privacy `packages/privacy/src/privacy.cairo`.
        /// Starknet has already checked the proof itself before this runs; this binds it to
        /// this contract, its code, and `claim`. Returns the proof's base block number.
        fn validate_proof(self: @ContractState, claim: felt252) -> u64 {
            let execution_info = get_execution_info_v3_syscall().unwrap_syscall();
            let contract_address = execution_info.contract_address;
            let mut proof_facts_span = execution_info.tx_info.proof_facts;
            assert(!proof_facts_span.is_empty(), errors::EMPTY_PROOF_FACTS);
            let proof_facts: ProofFacts = Serde::deserialize(ref proof_facts_span)
                .expect(errors::PROOF_FACTS_DESERIALIZE_ERROR);
            assert(proof_facts_span.is_empty(), errors::INVALID_PROOF_FACTS);

            assert(proof_facts.program_variant == VIRTUAL_SNOS, errors::INVALID_PROGRAM_VARIANT);
            assert(
                proof_facts.starknet_os_output_version == VIRTUAL_SNOS0,
                errors::INVALID_OS_OUTPUT_VERSION,
            );

            let current_block_number = execution_info.block_info.block_number;
            let base_block_number = proof_facts.base_block_number;
            assert(base_block_number < current_block_number, errors::INVALID_BASE_BLOCK_NUMBER);
            assert(
                current_block_number <= base_block_number + self.proof_validity_blocks.read(),
                errors::PROOF_EXPIRED,
            );

            let class_hash = get_class_hash_at_syscall(contract_address).unwrap_syscall();
            let expected_hash = claim_message_hash(
                :contract_address, class_hash: class_hash.into(), :claim,
            );
            assert(
                proof_facts.message_to_l1_hashes == [expected_hash].span(),
                errors::INVALID_PROOF_MSG,
            );
            base_block_number
        }
    }
}
