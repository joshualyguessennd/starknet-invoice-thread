use core::ec::stark_curve::{GEN_X, GEN_Y};
use core::ec::{EcPoint, EcPointTrait};
use core::num::traits::WrappingAdd;
use core::poseidon::poseidon_hash_span;
use snforge_std::signature::KeyPairTrait;
use snforge_std::signature::stark_curve::StarkCurveKeyPairImpl;
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, MessageToL1,
    MessageToL1SpyAssertionsTrait, cheat_proof_facts, declare, spy_events, spy_messages_to_l1,
    start_cheat_block_number, start_cheat_block_timestamp_global, start_cheat_caller_address,
    start_cheat_chain_id_global, stop_cheat_caller_address,
};
use starknet::ContractAddress;
use crate::application::income_attestor::{
    IIncomeAttestorDispatcher, IIncomeAttestorDispatcherTrait, IIncomeAttestorSafeDispatcher,
    IIncomeAttestorSafeDispatcherTrait,
};
use crate::application::privacy_invokable::{
    IPrivacyInvokableDispatcher, IPrivacyInvokableDispatcherTrait,
};
use crate::domain::income::{IncomeClaim, IncomeClaimTrait, PaidInvoice};
use crate::domain::invoice::{Invoice, InvoiceTrait};
use crate::domain::pool_crypto::EncChannelInfo;
use crate::domain::proof_facts::{ProofFacts, VIRTUAL_SNOS, VIRTUAL_SNOS0, claim_message_hash};
use crate::domain::{commitment, pool_crypto};
use crate::infrastructure::income_attestor::IncomeAttestor;
use super::mock_pool::{IMockPoolDispatcher, IMockPoolDispatcherTrait};

const CHAIN_ID: felt252 = 'SN_TEST';
const VALIDITY_BLOCKS: u64 = 100;
const BASE_BLOCK: u64 = 1_000;
const START: u64 = 1_700_000_000;
const END: u64 = 1_700_086_400;
const BLINDING: felt252 = 0x5EC12E7;
const SALT: felt252 = 0x5A17;

// Viewing keys, well below half the curve order as the pool requires.
const PAYEE_KEY: felt252 = 0x1A2B3C4D;
const PAYER_KEY: felt252 = 0x2B3C4D5E;
const OTHER_PAYER_KEY: felt252 = 0x3C4D5E6F;

// Copied from starknet-privacy `packages/privacy/src/hashes.cairo` (PRIVACY-0.14.4-RC.2), so
// the encryption below is the pool's and not ours.
const ENC_CHANNEL_KEY_TAG: felt252 = 'ENC_CHANNEL_KEY_TAG:V1';
const ENC_SENDER_ADDR_TAG: felt252 = 'ENC_SENDER_ADDR_TAG:V1';
const ENC_AMOUNT_TAG: felt252 = 'ENC_AMOUNT_TAG:V1';

fn payee() -> ContractAddress {
    0xA11CE.try_into().unwrap()
}

fn payer() -> ContractAddress {
    0xB0B.try_into().unwrap()
}

fn other_payer() -> ContractAddress {
    0xCA401.try_into().unwrap()
}

fn token() -> ContractAddress {
    0x70CE.try_into().unwrap()
}

/// The public key the pool stores for a viewing key, from snforge's own key pair.
fn public_key(private_key: felt252) -> felt252 {
    KeyPairTrait::<felt252, felt252>::from_secret_key(private_key).public_key
}

#[derive(Drop, Copy)]
struct Setup {
    attestor: IIncomeAttestorDispatcher,
    attestor_class_hash: felt252,
    anchor: ContractAddress,
    pool: IMockPoolDispatcher,
}

fn setup() -> Setup {
    start_cheat_chain_id_global(CHAIN_ID);
    let (pool, _) = declare("MockPool").unwrap().contract_class().deploy(@array![]).unwrap();
    let (anchor, _) = declare("InvoiceAnchor")
        .unwrap()
        .contract_class()
        .deploy(@array![pool.into()])
        .unwrap();
    let class = declare("IncomeAttestor").unwrap().contract_class();
    let (attestor, _) = class
        .deploy(@array![pool.into(), anchor.into(), VALIDITY_BLOCKS.into()])
        .unwrap();
    let mock = IMockPoolDispatcher { contract_address: pool };
    mock.set_public_key(payee(), public_key(PAYEE_KEY));
    mock.set_public_key(payer(), public_key(PAYER_KEY));
    mock.set_public_key(other_payer(), public_key(OTHER_PAYER_KEY));
    Setup {
        attestor: IIncomeAttestorDispatcher { contract_address: attestor },
        attestor_class_hash: (*class.class_hash).into(),
        anchor,
        pool: mock,
    }
}

fn generator() -> EcPoint {
    EcPointTrait::new(x: GEN_X, y: GEN_Y).unwrap()
}

/// starknet-privacy `encrypt_channel_info`, with `ephemeral_secret` fixed by the test.
fn encrypt_channel_info(
    ephemeral_secret: felt252,
    recipient_public_key: felt252,
    channel_key: felt252,
    sender_addr: ContractAddress,
) -> EncChannelInfo {
    let ephemeral_pubkey = generator().mul(ephemeral_secret).try_into().unwrap().x();
    let shared_x = EcPointTrait::new_from_x(recipient_public_key)
        .unwrap()
        .mul(ephemeral_secret)
        .try_into()
        .unwrap()
        .x();
    EncChannelInfo {
        ephemeral_pubkey,
        enc_channel_key: poseidon_hash_span([ENC_CHANNEL_KEY_TAG, shared_x].span()) + channel_key,
        enc_sender_addr: poseidon_hash_span([ENC_SENDER_ADDR_TAG, shared_x].span())
            + sender_addr.into(),
    }
}

/// starknet-privacy `enc_note_packed_value`.
fn encrypted_note(channel_key: felt252, index: u32, salt: u128, amount: u128) -> felt252 {
    let mask: u256 = poseidon_hash_span(
        [ENC_AMOUNT_TAG, channel_key, token().into(), index.into(), 0, salt.into()].span(),
    )
        .into();
    u256 { high: salt, low: mask.low.wrapping_add(amount) }.try_into().unwrap()
}

/// Opens a channel from `sender` to `recipient` in the mock pool, as the pool would.
/// Returns its index among the recipient's channels and its key.
fn open_channel(
    s: @Setup,
    sender: ContractAddress,
    sender_key: felt252,
    recipient: ContractAddress,
    recipient_key: felt252,
) -> (u64, felt252) {
    let recipient_public_key = public_key(recipient_key);
    let channel_key = pool_crypto::channel_key(sender, sender_key, recipient, recipient_public_key);
    let info = encrypt_channel_info(0x7E57 + sender_key, recipient_public_key, channel_key, sender);
    let marker = pool_crypto::channel_marker(channel_key, sender, recipient, recipient_public_key);
    ((*s.pool).add_channel(recipient, info, marker), channel_key)
}

/// Creates encrypted note `index` of `amount` in a channel. Returns its id.
fn create_note(s: @Setup, channel_key: felt252, index: u32, amount: u128) -> felt252 {
    let note_id = pool_crypto::note_id(channel_key, token(), index);
    (*s.pool)
        .create_note(note_id, encrypted_note(channel_key, index, 0x5A1700 + index.into(), amount));
    note_id
}

fn invoice(payer: ContractAddress, amount: u128, invoice_id: felt252) -> Invoice {
    Invoice {
        payee: payee(),
        payer,
        token: token(),
        amount,
        invoice_id,
        issued_at: START,
        due_at: END,
        terms_hash: 0x7E2A5,
    }
}

/// Anchors `invoice` through the pool at time `at`, bound to `note_id`.
fn anchor_payment(s: @Setup, invoice: Invoice, note_id: felt252, at: u64) {
    start_cheat_block_timestamp_global(at);
    start_cheat_caller_address(*s.anchor, (*s.pool).contract_address);
    IPrivacyInvokableDispatcher { contract_address: *s.anchor }
        .privacy_invoke(commitment::compute(invoice.message_hash(CHAIN_ID), BLINDING, 0), note_id);
    stop_cheat_caller_address(*s.anchor);
}

fn paid(invoice: Invoice, channel_index: u64, note_index: u32) -> PaidInvoice {
    PaidInvoice { invoice, blinding: BLINDING, attempt: 0, channel_index, note_index }
}

/// One invoice of `amount` from `payer()`, paid by note 0 of a new channel at `START + 60`.
fn one_paid_invoice(s: @Setup, amount: u128) -> PaidInvoice {
    let (channel_index, channel_key) = open_channel(s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let invoice = invoice(payer(), amount, 0x1001);
    anchor_payment(s, invoice, create_note(s, channel_key, 0, amount), START + 60);
    paid(invoice, channel_index, 0)
}

fn claim(threshold: u128, payer_count: u32, max_payer_share_bps: u32) -> IncomeClaim {
    IncomeClaim {
        payee: payee(),
        token: token(),
        period_start: START,
        period_end: END,
        threshold,
        payer_count,
        max_payer_share_bps,
        salt: SALT,
    }
}

fn attest(s: @Setup, invoices: Array<PaidInvoice>, claim: IncomeClaim) {
    start_cheat_caller_address(*s.attestor.contract_address, payee());
    (*s.attestor).attest(PAYEE_KEY, invoices, claim);
}

#[test]
fn attests_a_paid_invoice_and_emits_the_claim_hash() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    let mut spy = spy_messages_to_l1();

    attest(@s, array![paid], claim(500, 1, 10_000));

    spy
        .assert_sent(
            @array![
                (
                    s.attestor.contract_address,
                    MessageToL1 {
                        to_address: 0.try_into().unwrap(),
                        payload: array![s.attestor_class_hash, claim(500, 1, 10_000).hash()],
                    },
                ),
            ],
        );
}

#[test]
fn counts_payers_and_the_largest_share() {
    let s = setup();
    let first = one_paid_invoice(@s, 600);
    let (other_index, other_key) = open_channel(
        @s, other_payer(), OTHER_PAYER_KEY, payee(), PAYEE_KEY,
    );
    let other = invoice(other_payer(), 400, 0x2001);
    anchor_payment(@s, other, create_note(@s, other_key, 0, 400), START + 120);

    // 600 of 1000 is 6000 bps.
    attest(@s, array![first, paid(other, other_index, 0)], claim(1000, 2, 6_000));
}

#[test]
fn counts_the_note_amount_when_it_exceeds_the_invoice() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let invoice = invoice(payer(), 500, 0x1001);
    anchor_payment(@s, invoice, create_note(@s, channel_key, 0, 700), START + 60);

    attest(@s, array![paid(invoice, channel_index, 0)], claim(700, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Wrong viewing key')]
fn refuses_another_viewing_key() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    start_cheat_caller_address(s.attestor.contract_address, payee());
    s.attestor.attest(PAYER_KEY, array![paid], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Caller is not the claim payee')]
fn refuses_a_caller_other_than_the_claim_payee() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    start_cheat_caller_address(s.attestor.contract_address, payer());
    s.attestor.attest(PAYEE_KEY, array![paid], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Invoice is not to the payee')]
fn refuses_an_invoice_to_another_payee() {
    let s = setup();
    let mut paid = one_paid_invoice(@s, 500);
    paid.invoice.payee = other_payer();
    attest(@s, array![paid], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Note sender is not the payer')]
fn refuses_a_note_from_someone_other_than_the_invoice_payer() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    // The invoice names another payer, but the note came over `payer()`'s channel.
    let invoice = invoice(other_payer(), 500, 0x1001);
    anchor_payment(@s, invoice, create_note(@s, channel_key, 0, 500), START + 60);
    attest(@s, array![paid(invoice, channel_index, 0)], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Channel not found')]
fn refuses_a_channel_the_pool_did_not_open() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    // A channel entry with no marker: its key and sender are not ones the pool used.
    let channel_key = pool_crypto::channel_key(payer(), PAYER_KEY, payee(), public_key(PAYEE_KEY));
    let info = encrypt_channel_info(0x99, public_key(PAYEE_KEY), channel_key + 1, payer());
    let index = s.pool.add_channel(payee(), info, 0xDEAD);
    attest(@s, array![PaidInvoice { channel_index: index, ..paid }], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Payment outside the period')]
fn refuses_a_payment_outside_the_period() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let invoice = invoice(payer(), 500, 0x1001);
    anchor_payment(@s, invoice, create_note(@s, channel_key, 0, 500), END + 1);
    attest(@s, array![paid(invoice, channel_index, 0)], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Payment not anchored in pool')]
fn refuses_an_invoice_that_was_not_anchored() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    create_note(@s, channel_key, 0, 500);
    attest(
        @s, array![paid(invoice(payer(), 500, 0x1001), channel_index, 0)], claim(500, 1, 10_000),
    );
}

#[test]
#[should_panic(expected: 'Note not bound to the payment')]
fn refuses_a_note_bound_to_another_payment() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let first = invoice(payer(), 500, 0x1001);
    let second = invoice(payer(), 500, 0x1002);
    anchor_payment(@s, first, create_note(@s, channel_key, 0, 500), START + 60);
    anchor_payment(@s, second, create_note(@s, channel_key, 1, 500), START + 120);
    // The second invoice claimed with the first invoice's note.
    attest(@s, array![paid(second, channel_index, 0)], claim(500, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Note short of the invoice')]
fn refuses_a_note_short_of_the_invoice() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let invoice = invoice(payer(), 500, 0x1001);
    anchor_payment(@s, invoice, create_note(@s, channel_key, 0, 499), START + 60);
    attest(@s, array![paid(invoice, channel_index, 0)], claim(499, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Note counted twice')]
fn refuses_the_same_payment_twice() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    attest(@s, array![paid, paid], claim(1000, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Note bound out of order')]
fn refuses_an_old_note_bound_to_a_later_invoice() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    // Note 0 is a plain transfer, note 1 pays an invoice at START + 60.
    let old_note = create_note(@s, channel_key, 0, 500);
    anchor_payment(
        @s, invoice(payer(), 500, 0x1001), create_note(@s, channel_key, 1, 500), START + 60,
    );
    // Later, note 0 is bound to a new invoice to count it in this period.
    let late = invoice(payer(), 500, 0x1002);
    anchor_payment(@s, late, old_note, START + 3_600);
    attest(@s, array![paid(late, channel_index, 0)], claim(500, 1, 10_000));
}

#[test]
fn accepts_notes_bound_in_order() {
    let s = setup();
    let (channel_index, channel_key) = open_channel(@s, payer(), PAYER_KEY, payee(), PAYEE_KEY);
    let first = invoice(payer(), 500, 0x1001);
    let second = invoice(payer(), 300, 0x1002);
    anchor_payment(@s, first, create_note(@s, channel_key, 0, 500), START + 60);
    // An unbound plain transfer between the two is skipped.
    create_note(@s, channel_key, 1, 50);
    anchor_payment(@s, second, create_note(@s, channel_key, 2, 300), START + 120);

    attest(
        @s,
        array![paid(first, channel_index, 0), paid(second, channel_index, 2)],
        claim(800, 1, 10_000),
    );
}

#[test]
fn nets_out_what_the_payee_sent_back_to_the_payer() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    let (_, back_key) = open_channel(@s, payee(), PAYEE_KEY, payer(), PAYER_KEY);
    create_note(@s, back_key, 0, 150);
    create_note(@s, back_key, 1, 50);

    attest(@s, array![paid], claim(300, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Income below the threshold')]
fn refuses_a_threshold_above_the_net_income() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    // 150 and 50 back, over two notes: the walk has to reach the second one.
    let (_, back_key) = open_channel(@s, payee(), PAYEE_KEY, payer(), PAYER_KEY);
    create_note(@s, back_key, 0, 150);
    create_note(@s, back_key, 1, 50);

    attest(@s, array![paid], claim(301, 1, 10_000));
}

#[test]
#[should_panic(expected: 'Income below the threshold')]
fn a_payer_paid_back_in_full_counts_for_nothing() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    let (_, back_key) = open_channel(@s, payee(), PAYEE_KEY, payer(), PAYER_KEY);
    create_note(@s, back_key, 0, 500);

    attest(@s, array![paid], claim(1, 0, 0));
}

#[test]
#[should_panic(expected: 'Claim payers do not match')]
fn refuses_a_claim_with_the_wrong_payer_count() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    attest(@s, array![paid], claim(500, 2, 10_000));
}

#[test]
#[should_panic(expected: 'Claim payers do not match')]
fn refuses_a_claim_with_the_wrong_largest_share() {
    let s = setup();
    let paid = one_paid_invoice(@s, 500);
    attest(@s, array![paid], claim(500, 1, 5_000));
}

#[test]
#[should_panic(expected: 'No invoices')]
fn refuses_an_empty_claim() {
    let s = setup();
    attest(@s, array![], claim(500, 1, 10_000));
}

#[test]
fn refuses_an_anchor_for_another_pool() {
    let s = setup();
    let other_pool: felt252 = 0x9001;
    let reason = declare("IncomeAttestor")
        .unwrap()
        .contract_class()
        .deploy(@array![other_pool, s.anchor.into(), VALIDITY_BLOCKS.into()])
        .unwrap_err();
    assert_eq!(*reason.at(0), 'Anchor uses another pool');
}

fn valid_facts(s: @Setup, claim_hash: felt252) -> ProofFacts {
    ProofFacts {
        proof_version: 0,
        program_variant: VIRTUAL_SNOS,
        virtual_program_hash: 0,
        starknet_os_output_version: VIRTUAL_SNOS0,
        base_block_number: BASE_BLOCK,
        base_block_hash: 0,
        starknet_os_config_hash: 0,
        message_to_l1_hashes: array![
            claim_message_hash(*s.attestor.contract_address, *s.attestor_class_hash, claim_hash),
        ]
            .span(),
    }
}

fn record_with(s: @Setup, facts: ProofFacts, claim_hash: felt252, block: u64) {
    let mut serialized = array![];
    facts.serialize(ref serialized);
    cheat_proof_facts(*s.attestor.contract_address, serialized.span(), CheatSpan::TargetCalls(1));
    start_cheat_block_number(*s.attestor.contract_address, block);
    (*s.attestor).record_claim(claim_hash);
}

#[test]
fn records_a_claim_its_proof_covers() {
    let s = setup();
    let claim_hash = claim(500, 1, 10_000).hash();
    let mut spy = spy_events();

    record_with(@s, valid_facts(@s, claim_hash), claim_hash, BASE_BLOCK + 10);

    assert_eq!(s.attestor.get_claim(claim_hash), BASE_BLOCK);
    spy
        .assert_emitted(
            @array![
                (
                    s.attestor.contract_address,
                    IncomeAttestor::Event::ClaimRecorded(
                        IncomeAttestor::ClaimRecorded { claim_hash, base_block_number: BASE_BLOCK },
                    ),
                ),
            ],
        );
}

#[test]
#[feature("safe_dispatcher")]
fn refuses_to_record_without_a_matching_fresh_proof() {
    let s = setup();
    let claim_hash = claim(500, 1, 10_000).hash();
    let safe = IIncomeAttestorSafeDispatcher { contract_address: s.attestor.contract_address };
    let cheat = |facts: ProofFacts, block: u64| {
        let mut serialized = array![];
        facts.serialize(ref serialized);
        cheat_proof_facts(
            s.attestor.contract_address, serialized.span(), CheatSpan::TargetCalls(1),
        );
        start_cheat_block_number(s.attestor.contract_address, block);
    };

    // A proof of another claim.
    cheat(valid_facts(@s, claim(501, 1, 10_000).hash()), BASE_BLOCK + 10);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Proof is for another claim');

    // No proof at all.
    start_cheat_block_number(s.attestor.contract_address, BASE_BLOCK + 10);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Proof facts are empty');

    // A proof older than the validity window.
    cheat(valid_facts(@s, claim_hash), BASE_BLOCK + VALIDITY_BLOCKS + 1);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Proof expired');

    // A proof whose base block is not in the past.
    cheat(valid_facts(@s, claim_hash), BASE_BLOCK);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Proof base block not in past');

    // Facts from another program, another OS output version, or with trailing data.
    let mut facts = valid_facts(@s, claim_hash);
    facts.program_variant = 'OTHER';
    cheat(facts, BASE_BLOCK + 10);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Wrong proof program variant');
    let mut facts = valid_facts(@s, claim_hash);
    facts.starknet_os_output_version = 'OTHER';
    cheat(facts, BASE_BLOCK + 10);
    assert_eq!(*safe.record_claim(claim_hash).unwrap_err().at(0), 'Wrong proof OS output version');
    let mut serialized = array![];
    valid_facts(@s, claim_hash).serialize(ref serialized);
    serialized.append(0);
    cheat_proof_facts(s.attestor.contract_address, serialized.span(), CheatSpan::TargetCalls(1));
    assert_eq!(
        *safe.record_claim(claim_hash).unwrap_err().at(0), 'Proof facts have trailing data',
    );

    assert_eq!(s.attestor.get_claim(claim_hash), 0);
}

#[test]
#[should_panic(expected: 'Claim already recorded')]
fn refuses_to_record_a_claim_twice() {
    let s = setup();
    let claim_hash = claim(500, 1, 10_000).hash();
    record_with(@s, valid_facts(@s, claim_hash), claim_hash, BASE_BLOCK + 10);
    record_with(@s, valid_facts(@s, claim_hash), claim_hash, BASE_BLOCK + 11);
}
