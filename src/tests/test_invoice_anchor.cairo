use snforge_std::signature::stark_curve::{StarkCurveKeyPairImpl, StarkCurveSignerImpl};
use snforge_std::signature::{KeyPair, KeyPairTrait, SignerTrait};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, declare, spy_events,
    start_cheat_block_number_global, start_cheat_block_timestamp_global, start_cheat_caller_address,
    start_cheat_chain_id_global,
};
use starknet::ContractAddress;
use crate::application::invoice_anchor::{IInvoiceAnchorDispatcher, IInvoiceAnchorDispatcherTrait};
use crate::application::privacy_invokable::{
    IPrivacyInvokableDispatcher, IPrivacyInvokableDispatcherTrait,
};
use crate::domain::anchor::Rail;
use crate::domain::commitment;
use crate::domain::invoice::{Invoice, InvoiceTrait};
use crate::domain::receipt::{Receipt, ReceiptTrait};
use crate::infrastructure::invoice_anchor::InvoiceAnchor;
use super::mock_pool::{IMockPoolDispatcher, IMockPoolDispatcherTrait};

const CHAIN_ID: felt252 = 'SN_TEST';
const NOW: u64 = 1_700_000_000;
const BLOCK: u64 = 4242;
const BLINDING: felt252 = 0x5EC12E7;

fn token() -> ContractAddress {
    0x70CE.try_into().unwrap()
}

fn stranger() -> ContractAddress {
    0xBAD.try_into().unwrap()
}

/// A note the mock pool holds from the start; tests create more with `note`.
const NOTE: felt252 = 0x407E;

/// A deployed anchor and mock pool, plus two accounts with known keys.
#[derive(Drop)]
struct Setup {
    anchor: IInvoiceAnchorDispatcher,
    pool: ContractAddress,
    payee: ContractAddress,
    payee_key: KeyPair<felt252, felt252>,
    payer: ContractAddress,
    payer_key: KeyPair<felt252, felt252>,
}

fn deploy_account(key: @KeyPair<felt252, felt252>) -> ContractAddress {
    let contract = declare("MockAccount").unwrap().contract_class();
    let (address, _) = contract.deploy(@array![*key.public_key]).unwrap();
    address
}

fn setup() -> Setup {
    start_cheat_chain_id_global(CHAIN_ID);
    start_cheat_block_timestamp_global(NOW);
    start_cheat_block_number_global(BLOCK);

    let (pool, _) = declare("MockPool").unwrap().contract_class().deploy(@array![]).unwrap();
    IMockPoolDispatcher { contract_address: pool }.create_note(NOTE, 0xE7C);

    let contract = declare("InvoiceAnchor").unwrap().contract_class();
    let (contract_address, _) = contract.deploy(@array![pool.into()]).unwrap();

    let payee_key = KeyPairTrait::<felt252, felt252>::generate();
    let payer_key = KeyPairTrait::<felt252, felt252>::generate();
    Setup {
        anchor: IInvoiceAnchorDispatcher { contract_address },
        pool,
        payee: deploy_account(@payee_key),
        payee_key,
        payer: deploy_account(@payer_key),
        payer_key,
    }
}

fn invoice(s: @Setup) -> Invoice {
    Invoice {
        payee: *s.payee,
        payer: *s.payer,
        token: token(),
        amount: 2_500_000_000,
        invoice_id: 0x1001,
        issued_at: NOW,
        due_at: NOW + 30 * 86400,
        terms_hash: 0x7E2A5,
    }
}

fn sign(key: @KeyPair<felt252, felt252>, hash: felt252) -> Array<felt252> {
    let (r, s) = (*key).sign(hash).unwrap();
    array![r, s]
}

fn commitment_for(invoice: @Invoice, attempt: u32) -> felt252 {
    commitment::compute(invoice.message_hash(CHAIN_ID), BLINDING, attempt)
}

fn as_pool(s: @Setup) -> IPrivacyInvokableDispatcher {
    start_cheat_caller_address(*s.anchor.contract_address, *s.pool);
    IPrivacyInvokableDispatcher { contract_address: *s.anchor.contract_address }
}

/// Creates a note in the mock pool and returns its id.
fn note(s: @Setup, note_id: felt252) -> felt252 {
    IMockPoolDispatcher { contract_address: *s.pool }.create_note(note_id, 0xE7C);
    note_id
}

// ---------- Deployment ----------

#[test]
fn stores_the_pool_address() {
    let s = setup();
    assert_eq!(s.anchor.pool(), s.pool);
}

#[test]
fn rejects_a_zero_pool() {
    let contract = declare("InvoiceAnchor").unwrap().contract_class();
    let result = contract.deploy(@array![0]);
    assert!(result.is_err());
}

// ---------- STRK20 rail ----------

#[test]
fn pool_anchors_a_commitment() {
    let s = setup();
    let mut spy = spy_events();

    let deposits = as_pool(@s).privacy_invoke(0xC0FFEE, NOTE);

    assert_eq!(deposits.len(), 0);
    assert_eq!(s.anchor.get_note_binding(NOTE), 0xC0FFEE);
    let record = s.anchor.get_pool_anchor(0xC0FFEE).unwrap();
    assert_eq!(record.rail, Rail::Strk20);
    assert_eq!(record.anchored_at, NOW);
    assert_eq!(record.block_number, BLOCK);
    spy
        .assert_emitted(
            @array![
                (
                    s.anchor.contract_address,
                    InvoiceAnchor::Event::PaymentAnchored(
                        InvoiceAnchor::PaymentAnchored {
                            commitment: 0xC0FFEE, rail: Rail::Strk20, payer: 0.try_into().unwrap(),
                        },
                    ),
                ),
            ],
        );
}

#[test]
#[should_panic(expected: 'Caller is not the pool')]
fn only_the_pool_can_privacy_invoke() {
    let s = setup();
    start_cheat_caller_address(s.anchor.contract_address, stranger());
    IPrivacyInvokableDispatcher { contract_address: s.anchor.contract_address }
        .privacy_invoke(0xC0FFEE, NOTE);
}

#[test]
#[should_panic(expected: 'Commitment already anchored')]
fn pool_cannot_anchor_the_same_commitment_twice() {
    let s = setup();
    let pool = as_pool(@s);
    pool.privacy_invoke(0xC0FFEE, NOTE);
    pool.privacy_invoke(0xC0FFEE, note(@s, 0x407F));
}

#[test]
#[should_panic(expected: 'Commitment is zero')]
fn pool_cannot_anchor_zero() {
    let s = setup();
    as_pool(@s).privacy_invoke(0, NOTE);
}

#[test]
#[should_panic(expected: 'Note id is zero')]
fn pool_cannot_anchor_without_a_note() {
    let s = setup();
    as_pool(@s).privacy_invoke(0xC0FFEE, 0);
}

#[test]
#[should_panic(expected: 'Note not found')]
fn pool_cannot_bind_a_note_it_does_not_hold() {
    let s = setup();
    as_pool(@s).privacy_invoke(0xC0FFEE, 0x404);
}

#[test]
#[should_panic(expected: 'Note already bound')]
fn a_note_pays_only_one_invoice() {
    let s = setup();
    let pool = as_pool(@s);
    pool.privacy_invoke(0xC0FFEE, NOTE);
    pool.privacy_invoke(0xBEEF, NOTE);
}

#[test]
fn an_unbound_note_has_no_binding() {
    let s = setup();
    as_pool(@s).privacy_invoke(0xC0FFEE, NOTE);
    assert_eq!(s.anchor.get_note_binding(note(@s, 0x407F)), 0);
}

// ---------- Direct rail ----------

#[test]
fn payer_anchors_directly() {
    let s = setup();
    let mut spy = spy_events();
    start_cheat_caller_address(s.anchor.contract_address, s.payer);

    s.anchor.anchor_payment(0xC0FFEE);

    let record = s.anchor.get_direct_anchor(s.payer, 0xC0FFEE).unwrap();
    assert_eq!(record.rail, Rail::Direct);
    assert_eq!(record.anchored_at, NOW);
    assert!(s.anchor.get_pool_anchor(0xC0FFEE).is_none());
    spy
        .assert_emitted(
            @array![
                (
                    s.anchor.contract_address,
                    InvoiceAnchor::Event::PaymentAnchored(
                        InvoiceAnchor::PaymentAnchored {
                            commitment: 0xC0FFEE, rail: Rail::Direct, payer: s.payer,
                        },
                    ),
                ),
            ],
        );
}

#[test]
fn a_stranger_cannot_block_the_payer_by_anchoring_first() {
    let s = setup();
    start_cheat_caller_address(s.anchor.contract_address, stranger());
    s.anchor.anchor_payment(0xC0FFEE);

    start_cheat_caller_address(s.anchor.contract_address, s.payer);
    s.anchor.anchor_payment(0xC0FFEE);

    assert!(s.anchor.get_direct_anchor(s.payer, 0xC0FFEE).is_some());
}

#[test]
#[should_panic(expected: 'Commitment already anchored')]
fn payer_cannot_anchor_the_same_commitment_twice() {
    let s = setup();
    start_cheat_caller_address(s.anchor.contract_address, s.payer);
    s.anchor.anchor_payment(0xC0FFEE);
    s.anchor.anchor_payment(0xC0FFEE);
}

// ---------- Invoice and receipt signatures ----------

#[test]
fn accepts_an_invoice_signed_by_the_payee() {
    let s = setup();
    let invoice = invoice(@s);
    let signature = sign(@s.payee_key, invoice.message_hash(CHAIN_ID));

    assert!(s.anchor.verify_invoice(invoice, signature));
}

#[test]
fn contract_and_domain_agree_on_the_invoice_hash() {
    let s = setup();
    let invoice = invoice(@s);
    assert_eq!(s.anchor.invoice_hash(invoice), invoice.message_hash(CHAIN_ID));
}

#[test]
fn rejects_an_invoice_signed_by_someone_else() {
    let s = setup();
    let invoice = invoice(@s);
    let signature = sign(@s.payer_key, invoice.message_hash(CHAIN_ID));

    assert!(!s.anchor.verify_invoice(invoice, signature));
}

#[test]
fn rejects_an_invoice_changed_after_signing() {
    let s = setup();
    let mut invoice = invoice(@s);
    let signature = sign(@s.payee_key, invoice.message_hash(CHAIN_ID));
    invoice.amount += 1;

    assert!(!s.anchor.verify_invoice(invoice, signature));
}

#[test]
fn rejects_a_signature_made_for_another_chain() {
    let s = setup();
    let invoice = invoice(@s);
    let signature = sign(@s.payee_key, invoice.message_hash('SN_OTHER'));

    assert!(!s.anchor.verify_invoice(invoice, signature));
}

#[test]
fn rejects_a_malformed_invoice_even_if_signed() {
    let s = setup();
    let mut invoice = invoice(@s);
    invoice.amount = 0;
    let signature = sign(@s.payee_key, invoice.message_hash(CHAIN_ID));

    assert!(!s.anchor.verify_invoice(invoice, signature));
}

#[test]
fn accepts_a_receipt_signed_by_the_payee() {
    let s = setup();
    let invoice = invoice(@s);
    let receipt = Receipt {
        invoice_hash: invoice.message_hash(CHAIN_ID),
        commitment: commitment_for(@invoice, 0),
        tx_hash: 0x7A,
        paid_at: NOW + 60,
    };
    let signature = sign(@s.payee_key, receipt.message_hash(CHAIN_ID, s.payee));

    assert!(s.anchor.verify_receipt(receipt, s.payee, signature));
}

#[test]
fn rejects_a_receipt_signed_by_the_payer() {
    let s = setup();
    let invoice = invoice(@s);
    let receipt = Receipt {
        invoice_hash: invoice.message_hash(CHAIN_ID),
        commitment: commitment_for(@invoice, 0),
        tx_hash: 0x7A,
        paid_at: NOW + 60,
    };
    let signature = sign(@s.payer_key, receipt.message_hash(CHAIN_ID, s.payee));

    assert!(!s.anchor.verify_receipt(receipt, s.payee, signature));
}

// ---------- Opening a commitment ----------

#[test]
fn opens_a_commitment_anchored_by_the_pool() {
    let s = setup();
    let invoice = invoice(@s);
    as_pool(@s).privacy_invoke(commitment_for(@invoice, 0), NOTE);

    let record = s.anchor.verify_opening(invoice, BLINDING, 0).unwrap();
    assert_eq!(record.rail, Rail::Strk20);
}

#[test]
fn opens_a_commitment_anchored_by_the_payer() {
    let s = setup();
    let invoice = invoice(@s);
    start_cheat_caller_address(s.anchor.contract_address, s.payer);
    s.anchor.anchor_payment(commitment_for(@invoice, 0));

    let record = s.anchor.verify_opening(invoice, BLINDING, 0).unwrap();
    assert_eq!(record.rail, Rail::Direct);
}

#[test]
fn a_direct_anchor_by_someone_else_does_not_open() {
    let s = setup();
    let invoice = invoice(@s);
    start_cheat_caller_address(s.anchor.contract_address, stranger());
    s.anchor.anchor_payment(commitment_for(@invoice, 0));

    assert!(s.anchor.verify_opening(invoice, BLINDING, 0).is_none());
}

#[test]
fn does_not_open_with_the_wrong_blinding_attempt_or_invoice() {
    let s = setup();
    let invoice = invoice(@s);
    as_pool(@s).privacy_invoke(commitment_for(@invoice, 0), NOTE);

    assert!(s.anchor.verify_opening(invoice, BLINDING + 1, 0).is_none());
    assert!(s.anchor.verify_opening(invoice, BLINDING, 1).is_none());

    let mut other = invoice;
    other.amount += 1;
    assert!(s.anchor.verify_opening(other, BLINDING, 0).is_none());
}

#[test]
fn a_second_attempt_gets_its_own_anchor() {
    let s = setup();
    let invoice = invoice(@s);
    let pool = as_pool(@s);
    pool.privacy_invoke(commitment_for(@invoice, 0), NOTE);
    pool.privacy_invoke(commitment_for(@invoice, 1), note(@s, 0x407F));

    assert!(s.anchor.verify_opening(invoice, BLINDING, 0).is_some());
    assert!(s.anchor.verify_opening(invoice, BLINDING, 1).is_some());
}
