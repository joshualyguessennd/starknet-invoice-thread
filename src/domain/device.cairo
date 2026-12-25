//! A device key: the encryption key of one device an account has authorised to read its
//! messages. The account key only authorises device keys; it never encrypts.

use core::num::traits::Zero;
use super::errors;

/// Upper bound on devices ever registered by one account, revoked ones included. Keeps
/// listing an account's devices bounded.
pub const MAX_DEVICES: u64 = 32;

#[derive(Copy, Drop, Serde, PartialEq, Debug, starknet::Store)]
pub struct DeviceKey {
    /// Identifier chosen by the account, unique within it.
    pub device_id: felt252,
    /// Stark-curve public key (x coordinate) messages are encrypted to.
    pub enc_pubkey: felt252,
    /// Hash of the device's post-quantum public key, which is held off-chain. Zero if none.
    pub pq_key_hash: felt252,
    /// Block timestamp when the device was registered.
    pub added_at: u64,
    pub revoked: bool,
    /// Block timestamp when the device was revoked. Zero while active.
    pub revoked_at: u64,
}

#[generate_trait]
pub impl DeviceKeyImpl of DeviceKeyTrait {
    fn new(device_id: felt252, enc_pubkey: felt252, pq_key_hash: felt252, now: u64) -> DeviceKey {
        assert(device_id.is_non_zero(), errors::ZERO_DEVICE_ID);
        assert(enc_pubkey.is_non_zero(), errors::ZERO_ENC_PUBKEY);
        DeviceKey {
            device_id, enc_pubkey, pq_key_hash, added_at: now, revoked: false, revoked_at: 0,
        }
    }

    /// False for the zeroed value storage returns for a device that was never registered.
    fn exists(self: @DeviceKey) -> bool {
        self.enc_pubkey.is_non_zero()
    }

    fn is_active(self: @DeviceKey) -> bool {
        self.exists() && !*self.revoked
    }

    /// Returns the revoked version of this device. Revocation is permanent: a revoked id
    /// can never be registered again, so an old key cannot be silently reinstated.
    fn revoke(self: DeviceKey, now: u64) -> DeviceKey {
        assert(self.exists(), errors::DEVICE_NOT_FOUND);
        assert(!self.revoked, errors::DEVICE_REVOKED);
        DeviceKey { revoked: true, revoked_at: now, ..self }
    }
}

#[cfg(test)]
mod tests {
    use super::DeviceKeyTrait;

    #[test]
    fn new_device_is_active() {
        let device = DeviceKeyTrait::new(1, 0xABC, 0, 100);
        assert!(device.exists());
        assert!(device.is_active());
        assert_eq!(device.added_at, 100);
    }

    #[test]
    fn revoked_device_is_not_active() {
        let device = DeviceKeyTrait::new(1, 0xABC, 0, 100).revoke(200);
        assert!(device.exists());
        assert!(!device.is_active());
        assert_eq!(device.revoked_at, 200);
    }

    #[test]
    #[should_panic(expected: 'Device already revoked')]
    fn cannot_revoke_twice() {
        DeviceKeyTrait::new(1, 0xABC, 0, 100).revoke(200).revoke(300);
    }

    #[test]
    #[should_panic(expected: 'Device id is zero')]
    fn rejects_zero_id() {
        DeviceKeyTrait::new(0, 0xABC, 0, 100);
    }

    #[test]
    #[should_panic(expected: 'Encryption key is zero')]
    fn rejects_zero_key() {
        DeviceKeyTrait::new(1, 0, 0, 100);
    }
}
