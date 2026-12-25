#[starknet::contract]
pub mod InvoiceAnchor {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{
        ContractAddress, get_block_number, get_block_timestamp, get_caller_address, get_tx_info,
    };
    use crate::application::invoice_anchor::IInvoiceAnchor;
    use crate::application::privacy_invokable::{IPrivacyInvokable, OpenNoteDeposit};
    use crate::domain::anchor::{AnchorRecord, Rail};
    use crate::domain::invoice::{Invoice, InvoiceTrait};
    use crate::domain::receipt::{Receipt, ReceiptTrait};
    use crate::domain::{commitment, errors};
    use crate::infrastructure::external::account::{ISRC6Dispatcher, ISRC6DispatcherTrait, VALID};
    use crate::infrastructure::external::privacy_pool::{
        IPrivacyPoolNotesDispatcher, IPrivacyPoolNotesDispatcherTrait,
    };

    #[storage]
    struct Storage {
        /// The STRK20 privacy pool. Set once at deployment.
        pool: ContractAddress,
        /// commitment -> record, for commitments anchored by the pool.
        pool_anchors: Map<felt252, Option<AnchorRecord>>,
        /// (payer, commitment) -> record, for commitments anchored by the payer directly.
        direct_anchors: Map<(ContractAddress, felt252), Option<AnchorRecord>>,
        /// pool note id -> the commitment it paid, for commitments anchored by the pool.
        note_bindings: Map<felt252, felt252>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        PaymentAnchored: PaymentAnchored,
    }

    /// Emitted for both rails. `payer` is zero on the STRK20 rail, where it is hidden.
    #[derive(Drop, PartialEq, starknet::Event)]
    pub struct PaymentAnchored {
        #[key]
        pub commitment: felt252,
        #[key]
        pub rail: Rail,
        pub payer: ContractAddress,
    }

    #[constructor]
    fn constructor(ref self: ContractState, pool: ContractAddress) {
        assert(pool.is_non_zero(), errors::ZERO_POOL);
        self.pool.write(pool);
    }

    #[abi(embed_v0)]
    impl PrivacyInvokableImpl of IPrivacyInvokable<ContractState> {
        fn privacy_invoke(
            ref self: ContractState, commitment: felt252, note_id: felt252,
        ) -> Span<OpenNoteDeposit> {
            let pool = self.pool.read();
            assert(get_caller_address() == pool, errors::CALLER_NOT_POOL);
            assert(commitment.is_non_zero(), errors::ZERO_COMMITMENT);
            assert(self.pool_anchors.read(commitment).is_none(), errors::ALREADY_ANCHORED);
            assert(note_id.is_non_zero(), errors::ZERO_NOTE_ID);
            assert(self.note_bindings.read(note_id).is_zero(), errors::NOTE_ALREADY_BOUND);
            // The pool writes the transaction's notes before it calls us, so the note exists
            // by now if it is part of this payment.
            let note = IPrivacyPoolNotesDispatcher { contract_address: pool }.get_note(note_id);
            assert(note.packed_value.is_non_zero(), errors::NOTE_NOT_FOUND);

            self.note_bindings.write(note_id, commitment);
            self.pool_anchors.write(commitment, Some(new_record(Rail::Strk20)));
            self.emit(PaymentAnchored { commitment, rail: Rail::Strk20, payer: Zero::zero() });

            array![].span()
        }
    }

    #[abi(embed_v0)]
    impl InvoiceAnchorImpl of IInvoiceAnchor<ContractState> {
        fn anchor_payment(ref self: ContractState, commitment: felt252) {
            let payer = get_caller_address();
            assert(commitment.is_non_zero(), errors::ZERO_COMMITMENT);
            assert(
                self.direct_anchors.read((payer, commitment)).is_none(), errors::ALREADY_ANCHORED,
            );

            self.direct_anchors.write((payer, commitment), Some(new_record(Rail::Direct)));
            self.emit(PaymentAnchored { commitment, rail: Rail::Direct, payer });
        }

        fn get_pool_anchor(self: @ContractState, commitment: felt252) -> Option<AnchorRecord> {
            self.pool_anchors.read(commitment)
        }

        fn get_note_binding(self: @ContractState, note_id: felt252) -> felt252 {
            self.note_bindings.read(note_id)
        }

        fn get_direct_anchor(
            self: @ContractState, payer: ContractAddress, commitment: felt252,
        ) -> Option<AnchorRecord> {
            self.direct_anchors.read((payer, commitment))
        }

        fn verify_invoice(
            self: @ContractState, invoice: Invoice, signature: Array<felt252>,
        ) -> bool {
            invoice.is_valid()
                && is_signed_by(
                    account: invoice.payee, hash: invoice.message_hash(chain_id()), :signature,
                )
        }

        fn verify_receipt(
            self: @ContractState,
            receipt: Receipt,
            payee: ContractAddress,
            signature: Array<felt252>,
        ) -> bool {
            receipt.is_valid()
                && payee.is_non_zero()
                && is_signed_by(
                    account: payee, hash: receipt.message_hash(chain_id(), payee), :signature,
                )
        }

        fn verify_opening(
            self: @ContractState, invoice: Invoice, blinding: felt252, attempt: u32,
        ) -> Option<AnchorRecord> {
            let commitment = commitment::compute(
                invoice_hash: invoice.message_hash(chain_id()), :blinding, :attempt,
            );
            let pool_anchor = self.pool_anchors.read(commitment);
            if pool_anchor.is_some() {
                return pool_anchor;
            }
            self.direct_anchors.read((invoice.payer, commitment))
        }

        fn invoice_hash(self: @ContractState, invoice: Invoice) -> felt252 {
            invoice.message_hash(chain_id())
        }

        fn pool(self: @ContractState) -> ContractAddress {
            self.pool.read()
        }
    }

    fn new_record(rail: Rail) -> AnchorRecord {
        AnchorRecord { rail, anchored_at: get_block_timestamp(), block_number: get_block_number() }
    }

    fn chain_id() -> felt252 {
        get_tx_info().unbox().chain_id
    }

    /// Asks the account contract whether it accepts the signature. Works for any account
    /// type (single key, multisig, passkey), since the account applies its own rules.
    fn is_signed_by(account: ContractAddress, hash: felt252, signature: Array<felt252>) -> bool {
        ISRC6Dispatcher { contract_address: account }.is_valid_signature(:hash, :signature) == VALID
    }
}
