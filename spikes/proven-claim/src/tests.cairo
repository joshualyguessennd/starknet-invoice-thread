use core::poseidon::poseidon_hash_span;
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, MessageToL1,
    MessageToL1SpyAssertionsTrait, MessageToL1SpyTrait, cheat_proof_facts, declare, spy_events,
    spy_messages_to_l1, start_cheat_block_number,
};
use starknet::ContractAddress;
use crate::proven_claim::{
    IProvenClaimDispatcher, IProvenClaimDispatcherTrait, IProvenClaimSafeDispatcher,
    IProvenClaimSafeDispatcherTrait, ProofFacts, ProvenClaim, VIRTUAL_SNOS, VIRTUAL_SNOS0,
    claim_message_hash, errors,
};

const VALIDITY_BLOCKS: u64 = 100;
const BASE_BLOCK: u64 = 1_000;
const CLAIM: felt252 = 'income>=X';

fn deploy() -> (ContractAddress, felt252) {
    let class = declare("ProvenClaim").unwrap().contract_class();
    let (address, _) = class.deploy(@array![VALIDITY_BLOCKS.into()]).unwrap();
    (address, (*class.class_hash).into())
}

fn valid_facts(address: ContractAddress, class_hash: felt252, claim: felt252) -> ProofFacts {
    ProofFacts {
        proof_version: 0,
        program_variant: VIRTUAL_SNOS,
        virtual_program_hash: 0,
        starknet_os_output_version: VIRTUAL_SNOS0,
        base_block_number: BASE_BLOCK,
        base_block_hash: 0,
        starknet_os_config_hash: 0,
        message_to_l1_hashes: array![claim_message_hash(address, class_hash, claim)].span(),
    }
}

fn cheat_facts(address: ContractAddress, facts: ProofFacts) {
    let mut serialized = array![];
    facts.serialize(ref serialized);
    cheat_proof_facts(address, serialized.span(), CheatSpan::TargetCalls(1));
}

#[feature("safe_dispatcher")]
fn record(address: ContractAddress, claim: felt252) -> Result<(), Array<felt252>> {
    IProvenClaimSafeDispatcher { contract_address: address }.record_claim(claim)
}

fn assert_refused(result: Result<(), Array<felt252>>, expected: felt252) {
    match result {
        Ok(_) => panic!("expected {expected} but the claim was recorded"),
        Err(data) => assert_eq!(*data.at(0), expected),
    }
}

#[test]
fn emit_claim_sends_class_hash_and_claim_to_address_zero() {
    let (address, class_hash) = deploy();
    let mut spy = spy_messages_to_l1();

    IProvenClaimDispatcher { contract_address: address }.emit_claim(CLAIM);

    spy
        .assert_sent(
            @array![
                (
                    address,
                    MessageToL1 {
                        to_address: 0.try_into().unwrap(), payload: array![class_hash, CLAIM]
                    },
                ),
            ],
        );
}

// Recomputes the hash from the message emit_claim actually sent, with the generic
// poseidon(from, to, len, payload...) layout, so record_claim cannot drift from emit_claim.
#[test]
fn claim_message_hash_matches_the_emitted_message() {
    let (address, _) = deploy();
    let mut spy = spy_messages_to_l1();
    IProvenClaimDispatcher { contract_address: address }.emit_claim(CLAIM);
    let (from, message) = spy.get_messages().messages.at(0).clone();
    let to: felt252 = message.to_address.into();
    let mut hash_input = array![from.into(), to, message.payload.len().into()];
    hash_input.append_span(message.payload.span());

    let class_hash = *message.payload.at(0);

    assert_eq!(
        poseidon_hash_span(hash_input.span()), claim_message_hash(address, class_hash, CLAIM)
    );
}

#[test]
fn records_a_claim_the_proof_covers() {
    let (address, class_hash) = deploy();
    let mut events = spy_events();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    record(address, CLAIM).unwrap();

    assert_eq!(IProvenClaimDispatcher { contract_address: address }.get_claim(CLAIM), BASE_BLOCK);
    events
        .assert_emitted(
            @array![
                (
                    address,
                    ProvenClaim::Event::ClaimRecorded(
                        ProvenClaim::ClaimRecorded { claim: CLAIM, base_block_number: BASE_BLOCK },
                    ),
                ),
            ],
        );
}

#[test]
fn refuses_a_transaction_without_proof_facts() {
    let (address, _) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);

    assert_refused(record(address, CLAIM), errors::EMPTY_PROOF_FACTS);
}

#[test]
fn refuses_proof_facts_with_trailing_data() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    let mut serialized = array![];
    valid_facts(address, class_hash, CLAIM).serialize(ref serialized);
    serialized.append(1);
    cheat_proof_facts(address, serialized.span(), CheatSpan::TargetCalls(1));

    assert_refused(record(address, CLAIM), errors::INVALID_PROOF_FACTS);
}

#[test]
fn refuses_a_proof_of_another_program() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    let mut facts = valid_facts(address, class_hash, CLAIM);
    facts.program_variant = 'SNOS';
    cheat_facts(address, facts);

    assert_refused(record(address, CLAIM), errors::INVALID_PROGRAM_VARIANT);
}

#[test]
fn refuses_another_os_output_version() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    let mut facts = valid_facts(address, class_hash, CLAIM);
    facts.starknet_os_output_version = 'VIRTUAL_SNOS1';
    cheat_facts(address, facts);

    assert_refused(record(address, CLAIM), errors::INVALID_OS_OUTPUT_VERSION);
}

#[test]
fn refuses_a_base_block_that_is_not_in_the_past() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    assert_refused(record(address, CLAIM), errors::INVALID_BASE_BLOCK_NUMBER);
}

#[test]
fn accepts_a_proof_on_its_last_valid_block() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + VALIDITY_BLOCKS);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    record(address, CLAIM).unwrap();
}

#[test]
fn refuses_an_expired_proof() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + VALIDITY_BLOCKS + 1);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    assert_refused(record(address, CLAIM), errors::PROOF_EXPIRED);
}

#[test]
fn refuses_a_claim_the_proof_does_not_cover() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    assert_refused(record(address, 'other claim'), errors::INVALID_PROOF_MSG);
}

#[test]
fn refuses_a_proof_made_for_another_deployment() {
    let (address, class_hash) = deploy();
    let class = declare("ProvenClaim").unwrap().contract_class();
    let (other, _) = class.deploy(@array![VALIDITY_BLOCKS.into()]).unwrap();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    cheat_facts(address, valid_facts(other, class_hash, CLAIM));

    assert_refused(record(address, CLAIM), errors::INVALID_PROOF_MSG);
}

#[test]
fn refuses_a_proof_carrying_extra_messages() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    let mut facts = valid_facts(address, class_hash, CLAIM);
    let expected = claim_message_hash(address, class_hash, CLAIM);
    facts.message_to_l1_hashes = array![expected, expected].span();
    cheat_facts(address, facts);

    assert_refused(record(address, CLAIM), errors::INVALID_PROOF_MSG);
}

#[test]
fn refuses_to_record_the_same_claim_twice() {
    let (address, class_hash) = deploy();
    start_cheat_block_number(address, BASE_BLOCK + 1);
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));
    record(address, CLAIM).unwrap();
    cheat_facts(address, valid_facts(address, class_hash, CLAIM));

    assert_refused(record(address, CLAIM), errors::CLAIM_ALREADY_RECORDED);
}

#[test]
fn refuses_a_zero_claim() {
    let (address, _) = deploy();

    assert_refused(record(address, 0), errors::ZERO_CLAIM);
}
