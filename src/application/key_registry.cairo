use starknet::ContractAddress;
use crate::domain::device::DeviceKey;

/// Directory of the device encryption keys each account has authorised.
///
/// Write functions act on the caller's own entry: an account can only add or revoke its
/// own devices.
#[starknet::interface]
pub trait IKeyRegistry<TContractState> {
    /// Authorises a new device for the caller.
    fn register_device(
        ref self: TContractState, device_id: felt252, enc_pubkey: felt252, pq_key_hash: felt252,
    );

    /// Permanently revokes one of the caller's devices.
    fn revoke_device(ref self: TContractState, device_id: felt252);

    /// Sets the hash of the URI where the caller publishes one-time prekeys.
    fn set_prekey_directory(ref self: TContractState, uri_hash: felt252);

    fn get_device(
        self: @TContractState, account: ContractAddress, device_id: felt252,
    ) -> Option<DeviceKey>;

    /// The devices a sender should encrypt to.
    fn get_active_devices(self: @TContractState, account: ContractAddress) -> Array<DeviceKey>;

    /// Increases on every change to the account's device set. Lets a client detect that
    /// its cached copy is stale.
    fn get_version(self: @TContractState, account: ContractAddress) -> u32;

    fn get_prekey_directory(self: @TContractState, account: ContractAddress) -> felt252;
}
