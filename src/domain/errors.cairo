//! Error messages. Short strings, at most 31 characters.

// Device keys.
pub const ZERO_DEVICE_ID: felt252 = 'Device id is zero';
pub const ZERO_ENC_PUBKEY: felt252 = 'Encryption key is zero';
pub const DEVICE_EXISTS: felt252 = 'Device already registered';
pub const DEVICE_NOT_FOUND: felt252 = 'Device not found';
pub const DEVICE_REVOKED: felt252 = 'Device already revoked';
pub const TOO_MANY_DEVICES: felt252 = 'Too many devices';

// Commitments and anchors.
pub const ZERO_COMMITMENT: felt252 = 'Commitment is zero';
pub const ZERO_BLINDING: felt252 = 'Blinding is zero';
pub const ALREADY_ANCHORED: felt252 = 'Commitment already anchored';
pub const CALLER_NOT_POOL: felt252 = 'Caller is not the pool';
pub const ZERO_POOL: felt252 = 'Pool address is zero';
