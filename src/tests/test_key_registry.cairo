use snforge_std::{
    ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, declare, spy_events,
    start_cheat_block_timestamp_global, start_cheat_caller_address,
};
use starknet::ContractAddress;
use crate::application::key_registry::{IKeyRegistryDispatcher, IKeyRegistryDispatcherTrait};
use crate::domain::device::MAX_DEVICES;
use crate::infrastructure::key_registry::KeyRegistry;

const NOW: u64 = 1_700_000_000;

fn alice() -> ContractAddress {
    0xA11CE.try_into().unwrap()
}

fn bob() -> ContractAddress {
    0xB0B.try_into().unwrap()
}

fn deploy() -> IKeyRegistryDispatcher {
    let contract = declare("KeyRegistry").unwrap().contract_class();
    let (contract_address, _) = contract.deploy(@array![]).unwrap();
    start_cheat_block_timestamp_global(NOW);
    IKeyRegistryDispatcher { contract_address }
}

#[test]
fn registers_a_device_for_the_caller() {
    let registry = deploy();
    let mut spy = spy_events();
    start_cheat_caller_address(registry.contract_address, alice());

    registry.register_device(device_id: 1, enc_pubkey: 0xABC, pq_key_hash: 0xDEF);

    let device = registry.get_device(alice(), 1).unwrap();
    assert_eq!(device.enc_pubkey, 0xABC);
    assert_eq!(device.pq_key_hash, 0xDEF);
    assert_eq!(device.added_at, NOW);
    assert!(!device.revoked);
    assert_eq!(registry.get_version(alice()), 1);
    spy
        .assert_emitted(
            @array![
                (
                    registry.contract_address,
                    KeyRegistry::Event::DeviceRegistered(
                        KeyRegistry::DeviceRegistered {
                            account: alice(),
                            device_id: 1,
                            enc_pubkey: 0xABC,
                            pq_key_hash: 0xDEF,
                            version: 1,
                        },
                    ),
                ),
            ],
        );
}

#[test]
fn unknown_device_is_none() {
    let registry = deploy();
    assert!(registry.get_device(alice(), 1).is_none());
    assert_eq!(registry.get_active_devices(alice()).len(), 0);
    assert_eq!(registry.get_version(alice()), 0);
}

#[test]
fn accounts_have_separate_device_sets() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);
    start_cheat_caller_address(registry.contract_address, bob());
    registry.register_device(1, 0x123, 0);

    assert_eq!(registry.get_device(alice(), 1).unwrap().enc_pubkey, 0xABC);
    assert_eq!(registry.get_device(bob(), 1).unwrap().enc_pubkey, 0x123);
}

#[test]
#[should_panic(expected: 'Device already registered')]
fn cannot_register_the_same_id_twice() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);
    registry.register_device(1, 0x999, 0);
}

#[test]
#[should_panic(expected: 'Encryption key is zero')]
fn cannot_register_a_zero_key() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0, 0);
}

#[test]
fn revoked_device_leaves_the_active_set() {
    let registry = deploy();
    let mut spy = spy_events();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);
    registry.register_device(2, 0xDEF, 0);

    start_cheat_block_timestamp_global(NOW + 60);
    registry.revoke_device(1);

    let active = registry.get_active_devices(alice());
    assert_eq!(active.len(), 1);
    assert_eq!(*active.at(0).device_id, 2);

    let revoked = registry.get_device(alice(), 1).unwrap();
    assert!(revoked.revoked);
    assert_eq!(revoked.revoked_at, NOW + 60);
    assert_eq!(registry.get_version(alice()), 3);
    spy
        .assert_emitted(
            @array![
                (
                    registry.contract_address,
                    KeyRegistry::Event::DeviceRevoked(
                        KeyRegistry::DeviceRevoked { account: alice(), device_id: 1, version: 3 },
                    ),
                ),
            ],
        );
}

#[test]
#[should_panic(expected: 'Device not found')]
fn cannot_revoke_another_accounts_device() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);

    start_cheat_caller_address(registry.contract_address, bob());
    registry.revoke_device(1);
}

#[test]
#[should_panic(expected: 'Device already revoked')]
fn cannot_revoke_twice() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);
    registry.revoke_device(1);
    registry.revoke_device(1);
}

#[test]
#[should_panic(expected: 'Device already registered')]
fn revoked_id_cannot_be_registered_again() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.register_device(1, 0xABC, 0);
    registry.revoke_device(1);
    registry.register_device(1, 0x999, 0);
}

#[test]
#[should_panic(expected: 'Too many devices')]
fn device_count_is_capped() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    let mut id: felt252 = 1;
    for _ in 0..MAX_DEVICES + 1 {
        registry.register_device(id, 0xABC, 0);
        id += 1;
    }
}

#[test]
fn sets_the_prekey_directory() {
    let registry = deploy();
    start_cheat_caller_address(registry.contract_address, alice());
    registry.set_prekey_directory(0x5151);

    assert_eq!(registry.get_prekey_directory(alice()), 0x5151);
    assert_eq!(registry.get_prekey_directory(bob()), 0);
}
