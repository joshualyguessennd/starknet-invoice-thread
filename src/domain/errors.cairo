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
pub const ZERO_NOTE_ID: felt252 = 'Note id is zero';
pub const NOTE_NOT_FOUND: felt252 = 'Note not found';
pub const NOTE_ALREADY_BOUND: felt252 = 'Note already bound';

// Proof facts.
pub const EMPTY_PROOF_FACTS: felt252 = 'Proof facts are empty';
pub const PROOF_FACTS_DESERIALIZE: felt252 = 'Proof facts do not parse';
pub const INVALID_PROOF_FACTS: felt252 = 'Proof facts have trailing data';
pub const INVALID_PROGRAM_VARIANT: felt252 = 'Wrong proof program variant';
pub const INVALID_OS_OUTPUT_VERSION: felt252 = 'Wrong proof OS output version';
pub const INVALID_BASE_BLOCK: felt252 = 'Proof base block not in past';
pub const PROOF_EXPIRED: felt252 = 'Proof expired';
pub const INVALID_PROOF_MSG: felt252 = 'Proof is for another claim';

// Income claims.
pub const ZERO_ANCHOR: felt252 = 'Anchor address is zero';
pub const ANCHOR_POOL_MISMATCH: felt252 = 'Anchor uses another pool';
pub const ZERO_CLAIM: felt252 = 'Claim is zero';
pub const CLAIM_ALREADY_RECORDED: felt252 = 'Claim already recorded';
pub const NOT_THE_PAYEE: felt252 = 'Caller is not the claim payee';
pub const ZERO_SALT: felt252 = 'Claim salt is zero';
pub const INVALID_PERIOD: felt252 = 'Period ends before it starts';
pub const ZERO_THRESHOLD: felt252 = 'Threshold is zero';
pub const NO_INVOICES: felt252 = 'No invoices';
pub const INVALID_VIEWING_KEY: felt252 = 'Wrong viewing key';
pub const INVALID_CHANNEL: felt252 = 'Channel does not decrypt';
pub const CHANNEL_NOT_FOUND: felt252 = 'Channel not found';
pub const INVOICE_NOT_TO_PAYEE: felt252 = 'Invoice is not to the payee';
pub const WRONG_TOKEN: felt252 = 'Invoice is in another token';
pub const SENDER_NOT_PAYER: felt252 = 'Note sender is not the payer';
pub const NOT_ANCHORED: felt252 = 'Payment not anchored in pool';
pub const OUTSIDE_PERIOD: felt252 = 'Payment outside the period';
pub const NOTE_NOT_BOUND: felt252 = 'Note not bound to the payment';
pub const NOTE_SHORT: felt252 = 'Note short of the invoice';
pub const NOTE_COUNTED_TWICE: felt252 = 'Note counted twice';
pub const BOUND_OUT_OF_ORDER: felt252 = 'Note bound out of order';
pub const BELOW_THRESHOLD: felt252 = 'Income below the threshold';
pub const CLAIM_MISMATCH: felt252 = 'Claim payers do not match';
