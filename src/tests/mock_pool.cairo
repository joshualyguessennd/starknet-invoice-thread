//! A stand-in for the STRK20 pool's views: tests write the keys, channels, markers and notes
//! it returns, encrypted the way the pool encrypts them.
use starknet::ContractAddress;
use crate::domain::pool_crypto::EncChannelInfo;

#[starknet::interface]
pub trait IMockPool<TContractState> {
    fn create_note(ref self: TContractState, note_id: felt252, packed_value: felt252);
    fn set_public_key(ref self: TContractState, user_addr: ContractAddress, public_key: felt252);
    /// Appends a channel to `recipient_addr`'s incoming channels and marks it as opened.
    /// Returns its index.
    fn add_channel(
        ref self: TContractState,
        recipient_addr: ContractAddress,
        info: EncChannelInfo,
        channel_marker: felt252,
    ) -> u64;
}

#[starknet::contract]
pub mod MockPool {
    use starknet::ContractAddress;
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use crate::domain::pool_crypto::EncChannelInfo;
    use crate::infrastructure::external::privacy_pool::{IPrivacyPoolViews, PoolNote};

    #[storage]
    struct Storage {
        notes: Map<felt252, felt252>,
        public_keys: Map<ContractAddress, felt252>,
        num_of_channels: Map<ContractAddress, u64>,
        channels: Map<(ContractAddress, u64), (felt252, felt252, felt252)>,
        channel_markers: Map<felt252, bool>,
    }

    #[abi(embed_v0)]
    impl MockPoolImpl of super::IMockPool<ContractState> {
        fn create_note(ref self: ContractState, note_id: felt252, packed_value: felt252) {
            self.notes.write(note_id, packed_value);
        }

        fn set_public_key(
            ref self: ContractState, user_addr: ContractAddress, public_key: felt252,
        ) {
            self.public_keys.write(user_addr, public_key);
        }

        fn add_channel(
            ref self: ContractState,
            recipient_addr: ContractAddress,
            info: EncChannelInfo,
            channel_marker: felt252,
        ) -> u64 {
            let index = self.num_of_channels.read(recipient_addr);
            self
                .channels
                .write(
                    (recipient_addr, index),
                    (info.ephemeral_pubkey, info.enc_channel_key, info.enc_sender_addr),
                );
            self.num_of_channels.write(recipient_addr, index + 1);
            self.channel_markers.write(channel_marker, true);
            index
        }
    }

    #[abi(embed_v0)]
    impl ViewsImpl of IPrivacyPoolViews<ContractState> {
        fn get_note(self: @ContractState, note_id: felt252) -> PoolNote {
            PoolNote { packed_value: self.notes.read(note_id), token: 0.try_into().unwrap() }
        }

        fn get_public_key(self: @ContractState, user_addr: ContractAddress) -> felt252 {
            self.public_keys.read(user_addr)
        }

        fn get_channel_info(
            self: @ContractState, recipient_addr: ContractAddress, channel_index: u64,
        ) -> EncChannelInfo {
            assert(
                channel_index < self.num_of_channels.read(recipient_addr), 'Index out of bounds',
            );
            let (ephemeral_pubkey, enc_channel_key, enc_sender_addr) = self
                .channels
                .read((recipient_addr, channel_index));
            EncChannelInfo { ephemeral_pubkey, enc_channel_key, enc_sender_addr }
        }

        fn channel_exists(self: @ContractState, channel_marker: felt252) -> bool {
            self.channel_markers.read(channel_marker)
        }
    }
}
