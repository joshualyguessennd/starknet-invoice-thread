#[starknet::contract]
pub mod KeyRegistry {
    use starknet::storage::{
        Map, MutableVecTrait, StorageMapReadAccess, StorageMapWriteAccess, StoragePathEntry,
        StoragePointerReadAccess, Vec, VecTrait,
    };
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address};
    use crate::application::key_registry::IKeyRegistry;
    use crate::domain::device::{DeviceKey, DeviceKeyTrait, MAX_DEVICES};
    use crate::domain::errors;

    #[storage]
    struct Storage {
        /// (account, device id) -> device key.
        devices: Map<(ContractAddress, felt252), DeviceKey>,
        /// account -> every device id it has registered, in order.
        device_ids: Map<ContractAddress, Vec<felt252>>,
        /// account -> number of changes made to its device set.
        versions: Map<ContractAddress, u32>,
        /// account -> hash of the URI of its one-time prekey directory.
        prekey_directories: Map<ContractAddress, felt252>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        DeviceRegistered: DeviceRegistered,
        DeviceRevoked: DeviceRevoked,
        PrekeyDirectorySet: PrekeyDirectorySet,
    }

    #[derive(Drop, PartialEq, starknet::Event)]
    pub struct DeviceRegistered {
        #[key]
        pub account: ContractAddress,
        #[key]
        pub device_id: felt252,
        pub enc_pubkey: felt252,
        pub pq_key_hash: felt252,
        pub version: u32,
    }

    #[derive(Drop, PartialEq, starknet::Event)]
    pub struct DeviceRevoked {
        #[key]
        pub account: ContractAddress,
        #[key]
        pub device_id: felt252,
        pub version: u32,
    }

    #[derive(Drop, PartialEq, starknet::Event)]
    pub struct PrekeyDirectorySet {
        #[key]
        pub account: ContractAddress,
        pub uri_hash: felt252,
    }

    #[abi(embed_v0)]
    impl KeyRegistryImpl of IKeyRegistry<ContractState> {
        fn register_device(
            ref self: ContractState, device_id: felt252, enc_pubkey: felt252, pq_key_hash: felt252,
        ) {
            let account = get_caller_address();
            let device = DeviceKeyTrait::new(
                :device_id, :enc_pubkey, :pq_key_hash, now: get_block_timestamp(),
            );

            assert(!self.devices.read((account, device_id)).exists(), errors::DEVICE_EXISTS);
            let ids = self.device_ids.entry(account);
            assert(ids.len() < MAX_DEVICES, errors::TOO_MANY_DEVICES);

            self.devices.write((account, device_id), device);
            ids.push(device_id);
            let version = self.bump_version(account);

            self.emit(DeviceRegistered { account, device_id, enc_pubkey, pq_key_hash, version });
        }

        fn revoke_device(ref self: ContractState, device_id: felt252) {
            let account = get_caller_address();
            let revoked = self
                .devices
                .read((account, device_id))
                .revoke(now: get_block_timestamp());

            self.devices.write((account, device_id), revoked);
            let version = self.bump_version(account);

            self.emit(DeviceRevoked { account, device_id, version });
        }

        fn set_prekey_directory(ref self: ContractState, uri_hash: felt252) {
            let account = get_caller_address();
            self.prekey_directories.write(account, uri_hash);
            self.emit(PrekeyDirectorySet { account, uri_hash });
        }

        fn get_device(
            self: @ContractState, account: ContractAddress, device_id: felt252,
        ) -> Option<DeviceKey> {
            let device = self.devices.read((account, device_id));
            if device.exists() {
                Some(device)
            } else {
                None
            }
        }

        fn get_active_devices(self: @ContractState, account: ContractAddress) -> Array<DeviceKey> {
            let ids = self.device_ids.entry(account);
            let mut active = array![];
            for i in 0..ids.len() {
                let device = self.devices.read((account, ids.at(i).read()));
                if device.is_active() {
                    active.append(device);
                }
            }
            active
        }

        fn get_version(self: @ContractState, account: ContractAddress) -> u32 {
            self.versions.read(account)
        }

        fn get_prekey_directory(self: @ContractState, account: ContractAddress) -> felt252 {
            self.prekey_directories.read(account)
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn bump_version(ref self: ContractState, account: ContractAddress) -> u32 {
            let version = self.versions.read(account) + 1;
            self.versions.write(account, version);
            version
        }
    }
}
