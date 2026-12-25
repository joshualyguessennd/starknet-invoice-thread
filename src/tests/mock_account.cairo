//! A minimal single-key account for tests: accepts a Stark-curve signature `[r, s]` made by
//! the key it was deployed with.

#[starknet::contract]
pub mod MockAccount {
    use core::ecdsa::check_ecdsa_signature;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use crate::infrastructure::external::account::{ISRC6, VALID};

    #[storage]
    struct Storage {
        public_key: felt252,
    }

    #[constructor]
    fn constructor(ref self: ContractState, public_key: felt252) {
        self.public_key.write(public_key);
    }

    #[abi(embed_v0)]
    impl SRC6Impl of ISRC6<ContractState> {
        fn is_valid_signature(
            self: @ContractState, hash: felt252, signature: Array<felt252>,
        ) -> felt252 {
            if signature.len() == 2
                && check_ecdsa_signature(
                    message_hash: hash,
                    public_key: self.public_key.read(),
                    signature_r: *signature.at(0),
                    signature_s: *signature.at(1),
                ) {
                VALID
            } else {
                0
            }
        }
    }
}
