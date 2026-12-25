//! The STRK20 pool's key, channel and note formulas, as a pool user recomputes them with
//! their viewing key. Mirrors starkware-libs/starknet-privacy at tag PRIVACY-0.14.4-RC.2:
//! `packages/privacy/src/hashes.cairo` and `utils.cairo`. Every hash and tag must match the
//! pool's exactly, or nothing decrypts.
use core::ec::stark_curve::{GEN_X, GEN_Y};
use core::ec::{EcPoint, EcPointTrait};
use core::num::traits::WrappingSub;
use core::poseidon::poseidon_hash_span;
use starknet::ContractAddress;
use super::errors;

const CHANNEL_MARKER_TAG: felt252 = 'CHANNEL_MARKER_TAG:V1';
const CHANNEL_KEY_TAG: felt252 = 'CHANNEL_KEY_TAG:V1';
const ENC_CHANNEL_KEY_TAG: felt252 = 'ENC_CHANNEL_KEY_TAG:V1';
const ENC_SENDER_ADDR_TAG: felt252 = 'ENC_SENDER_ADDR_TAG:V1';
const NOTE_ID_TAG: felt252 = 'NOTE_ID_TAG:V1';
const ENC_AMOUNT_TAG: felt252 = 'ENC_AMOUNT_TAG:V1';

/// The salt that marks an open note, whose amount is stored in clear.
const OPEN_NOTE_SALT: u128 = 1;

/// An incoming channel as the pool stores it for its recipient. Mirrors
/// `privacy::objects::EncChannelInfo`; the layout must match.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct EncChannelInfo {
    /// x of the sender's ephemeral point `rG`.
    pub ephemeral_pubkey: felt252,
    /// `h(ENC_CHANNEL_KEY_TAG, rK.x) + channel_key`.
    pub enc_channel_key: felt252,
    /// `h(ENC_SENDER_ADDR_TAG, rK.x) + sender_addr`.
    pub enc_sender_addr: felt252,
}

fn generator() -> EcPoint {
    EcPointTrait::new(x: GEN_X, y: GEN_Y).unwrap()
}

/// `(kG).x`: the public key the pool stores for a viewing key `k`.
pub fn derive_public_key(private_key: felt252) -> felt252 {
    generator().mul(scalar: private_key).try_into().expect(errors::INVALID_VIEWING_KEY).x()
}

/// Opens an incoming channel with the recipient's viewing key. ECDH: the sender used
/// `r·K`, the recipient computes `k·(rG)`, which has the same x. Returns
/// `(channel_key, sender_addr)`; the caller checks them against the channel marker.
pub fn decrypt_channel(
    info: EncChannelInfo, recipient_private_key: felt252,
) -> (felt252, ContractAddress) {
    let ephemeral = EcPointTrait::new_from_x(x: info.ephemeral_pubkey)
        .expect(errors::INVALID_CHANNEL);
    let shared_x = ephemeral
        .mul(scalar: recipient_private_key)
        .try_into()
        .expect(errors::INVALID_CHANNEL)
        .x();
    let channel_key = info.enc_channel_key
        - poseidon_hash_span([ENC_CHANNEL_KEY_TAG, shared_x].span());
    let sender = info.enc_sender_addr - poseidon_hash_span([ENC_SENDER_ADDR_TAG, shared_x].span());
    (channel_key, sender.try_into().expect(errors::INVALID_CHANNEL))
}

/// `h(CHANNEL_KEY_TAG, sender, sender_private_key, recipient, recipient_public_key)`: the
/// one channel key from a sender to a recipient. Lets a sender list what it sent.
pub fn channel_key(
    sender: ContractAddress,
    sender_private_key: felt252,
    recipient: ContractAddress,
    recipient_public_key: felt252,
) -> felt252 {
    poseidon_hash_span(
        [CHANNEL_KEY_TAG, sender.into(), sender_private_key, recipient.into(), recipient_public_key]
            .span(),
    )
}

/// `h(CHANNEL_MARKER_TAG, channel_key, sender, recipient, recipient_public_key)`: set in
/// the pool only for channels it opened.
pub fn channel_marker(
    channel_key: felt252,
    sender: ContractAddress,
    recipient: ContractAddress,
    recipient_public_key: felt252,
) -> felt252 {
    poseidon_hash_span(
        [CHANNEL_MARKER_TAG, channel_key, sender.into(), recipient.into(), recipient_public_key]
            .span(),
    )
}

/// `h(NOTE_ID_TAG, channel_key, token, index, 0)`. Indexes are sequential per channel and
/// token: the pool only creates note `i` once note `i - 1` exists.
pub fn note_id(channel_key: felt252, token: ContractAddress, index: u32) -> felt252 {
    poseidon_hash_span([NOTE_ID_TAG, channel_key, token.into(), index.into(), 0].span())
}

/// The amount of a note from its stored `packed_value = salt · 2^128 + amount`, where the
/// amount of an encrypted note is `(h(ENC_AMOUNT_TAG, channel_key, token, index, 0, salt) +
/// amount) mod 2^128` and an open note's is in clear.
pub fn note_amount(
    packed_value: felt252, channel_key: felt252, token: ContractAddress, index: u32,
) -> u128 {
    let u256 { high: salt, low: stored } = packed_value.into();
    assert(salt != 0, errors::NOTE_NOT_FOUND);
    if salt == OPEN_NOTE_SALT {
        return stored;
    }
    let mask: u256 = poseidon_hash_span(
        [ENC_AMOUNT_TAG, channel_key, token.into(), index.into(), 0, salt.into()].span(),
    )
        .into();
    stored.wrapping_sub(mask.low)
}
