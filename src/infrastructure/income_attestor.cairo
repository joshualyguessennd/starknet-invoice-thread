#[starknet::contract]
pub mod IncomeAttestor {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::syscalls::{
        get_class_hash_at_syscall, get_execution_info_v3_syscall, send_message_to_l1_syscall,
    };
    use starknet::{ContractAddress, SyscallResultTrait, get_caller_address, get_contract_address};
    use crate::application::income_attestor::IIncomeAttestor;
    use crate::application::invoice_anchor::{
        IInvoiceAnchorDispatcher, IInvoiceAnchorDispatcherTrait,
    };
    use crate::domain::anchor::Rail;
    use crate::domain::income::{BPS, IncomeClaim, IncomeClaimTrait, PaidInvoice};
    use crate::domain::{commitment, errors, pool_crypto, proof_facts};
    use crate::infrastructure::external::privacy_pool::{
        IPrivacyPoolViewsDispatcher, IPrivacyPoolViewsDispatcherTrait,
    };

    #[storage]
    struct Storage {
        pool: ContractAddress,
        anchor: ContractAddress,
        /// How many blocks after its base block a proof is still accepted.
        proof_validity_blocks: u64,
        /// claim hash -> base block number of the proof that recorded it.
        claims: Map<felt252, u64>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        ClaimRecorded: ClaimRecorded,
    }

    #[derive(Drop, PartialEq, starknet::Event)]
    pub struct ClaimRecorded {
        #[key]
        pub claim_hash: felt252,
        pub base_block_number: u64,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        pool: ContractAddress,
        anchor: ContractAddress,
        proof_validity_blocks: u64,
    ) {
        assert(pool.is_non_zero(), errors::ZERO_POOL);
        assert(anchor.is_non_zero(), errors::ZERO_ANCHOR);
        assert(
            IInvoiceAnchorDispatcher { contract_address: anchor }.pool() == pool,
            errors::ANCHOR_POOL_MISMATCH,
        );
        self.pool.write(pool);
        self.anchor.write(anchor);
        self.proof_validity_blocks.write(proof_validity_blocks);
    }

    /// What the counted notes from one payer add up to, before netting.
    #[derive(Copy, Drop)]
    struct PayerTotal {
        payer: ContractAddress,
        received: u128,
    }

    #[abi(embed_v0)]
    impl IncomeAttestorImpl of IIncomeAttestor<ContractState> {
        fn attest(
            ref self: ContractState,
            viewing_key: felt252,
            invoices: Array<PaidInvoice>,
            claim: IncomeClaim,
        ) {
            let payee = get_caller_address();
            assert(claim.payee == payee, errors::NOT_THE_PAYEE);
            assert(claim.salt.is_non_zero(), errors::ZERO_SALT);
            assert(claim.period_start <= claim.period_end, errors::INVALID_PERIOD);
            assert(claim.threshold.is_non_zero(), errors::ZERO_THRESHOLD);
            assert(!invoices.is_empty(), errors::NO_INVOICES);

            let pool = IPrivacyPoolViewsDispatcher { contract_address: self.pool.read() };
            let anchor = IInvoiceAnchorDispatcher { contract_address: self.anchor.read() };
            let payee_public_key = pool.get_public_key(payee);
            assert(
                payee_public_key.is_non_zero()
                    && pool_crypto::derive_public_key(viewing_key) == payee_public_key,
                errors::INVALID_VIEWING_KEY,
            );

            let mut counted: Array<felt252> = array![];
            let mut totals: Array<PayerTotal> = array![];
            for paid in invoices {
                let (note_id, amount) = self
                    .check_paid_invoice(
                        pool, anchor, payee, payee_public_key, viewing_key, paid, @claim,
                    );
                assert(!contains(counted.span(), note_id), errors::NOTE_COUNTED_TWICE);
                counted.append(note_id);
                totals = add_to_payer(totals.span(), paid.invoice.payer, amount);
            }

            // Net out what the payee sent back to each payer inside the pool.
            let mut total: u128 = 0;
            let mut largest: u128 = 0;
            let mut payer_count: u32 = 0;
            for entry in totals.span() {
                let sent = sent_to(pool, payee, viewing_key, *entry.payer, claim.token);
                if *entry.received > sent {
                    let net = *entry.received - sent;
                    total += net;
                    payer_count += 1;
                    if net > largest {
                        largest = net;
                    }
                }
            }
            assert(total >= claim.threshold, errors::BELOW_THRESHOLD);
            let share: u256 = largest.into() * BPS.into() / total.into();
            assert(
                claim.payer_count == payer_count && claim.max_payer_share_bps.into() == share,
                errors::CLAIM_MISMATCH,
            );

            let class_hash = get_class_hash_at_syscall(get_contract_address()).unwrap_syscall();
            send_message_to_l1_syscall(
                to_address: Zero::zero(), payload: array![class_hash.into(), claim.hash()].span(),
            )
                .unwrap_syscall();
        }

        fn record_claim(ref self: ContractState, claim_hash: felt252) {
            assert(claim_hash.is_non_zero(), errors::ZERO_CLAIM);
            assert(self.claims.read(claim_hash).is_zero(), errors::CLAIM_ALREADY_RECORDED);
            let info = get_execution_info_v3_syscall().unwrap_syscall();
            let this = info.contract_address;
            let class_hash = get_class_hash_at_syscall(this).unwrap_syscall();
            let base_block_number = proof_facts::check(
                info.tx_info.proof_facts,
                info.block_info.block_number,
                self.proof_validity_blocks.read(),
                proof_facts::claim_message_hash(this, class_hash.into(), claim_hash),
            );
            self.claims.write(claim_hash, base_block_number);
            self.emit(ClaimRecorded { claim_hash, base_block_number });
        }

        fn get_claim(self: @ContractState, claim_hash: felt252) -> u64 {
            self.claims.read(claim_hash)
        }

        fn pool(self: @ContractState) -> ContractAddress {
            self.pool.read()
        }

        fn anchor(self: @ContractState) -> ContractAddress {
            self.anchor.read()
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        /// Checks that `paid` was paid to `payee` through the pool within the claim's
        /// period, by the note bound to it. Returns that note's id and amount.
        fn check_paid_invoice(
            self: @ContractState,
            pool: IPrivacyPoolViewsDispatcher,
            anchor: IInvoiceAnchorDispatcher,
            payee: ContractAddress,
            payee_public_key: felt252,
            viewing_key: felt252,
            paid: PaidInvoice,
            claim: @IncomeClaim,
        ) -> (felt252, u128) {
            let invoice = paid.invoice;
            assert(invoice.payee == payee, errors::INVOICE_NOT_TO_PAYEE);
            assert(invoice.token == *claim.token, errors::WRONG_TOKEN);

            // The channel the pool opened from the payer to the payee.
            let (channel_key, sender) = pool_crypto::decrypt_channel(
                pool.get_channel_info(payee, paid.channel_index), viewing_key,
            );
            assert(
                pool
                    .channel_exists(
                        pool_crypto::channel_marker(channel_key, sender, payee, payee_public_key),
                    ),
                errors::CHANNEL_NOT_FOUND,
            );
            assert(sender == invoice.payer, errors::SENDER_NOT_PAYER);

            // The payment was anchored through the pool within the period.
            let record = anchor
                .verify_opening(invoice, paid.blinding, paid.attempt)
                .expect(errors::NOT_ANCHORED);
            assert(record.rail == Rail::Strk20, errors::NOT_ANCHORED);
            assert(
                *claim.period_start <= record.anchored_at
                    && record.anchored_at <= *claim.period_end,
                errors::OUTSIDE_PERIOD,
            );

            // The note bound to that payment is in this channel and covers the invoice.
            let commitment = commitment::compute(
                anchor.invoice_hash(invoice), paid.blinding, paid.attempt,
            );
            let note_id = pool_crypto::note_id(channel_key, invoice.token, paid.note_index);
            assert(anchor.get_note_binding(note_id) == commitment, errors::NOTE_NOT_BOUND);
            let amount = pool_crypto::note_amount(
                pool.get_note(note_id).packed_value, channel_key, invoice.token, paid.note_index,
            );
            assert(amount >= invoice.amount, errors::NOTE_SHORT);

            // The next bound note in the channel was anchored no earlier. An old note bound
            // to a new invoice, to move it into a later period, fails here.
            let mut index = paid.note_index + 1;
            loop {
                let next = pool_crypto::note_id(channel_key, invoice.token, index);
                if pool.get_note(next).packed_value.is_zero() {
                    break;
                }
                let bound = anchor.get_note_binding(next);
                if bound.is_non_zero() {
                    let next_record = anchor.get_pool_anchor(bound).expect(errors::NOT_ANCHORED);
                    assert(
                        next_record.anchored_at >= record.anchored_at, errors::BOUND_OUT_OF_ORDER,
                    );
                    break;
                }
                index += 1;
            }

            (note_id, amount)
        }
    }

    /// What `payee` ever sent `payer` in `token` through the pool. Complete: there is one
    /// channel from a sender to a recipient, since both keys are set once, and note indexes
    /// are sequential, so the walk stops at the first missing note.
    fn sent_to(
        pool: IPrivacyPoolViewsDispatcher,
        payee: ContractAddress,
        viewing_key: felt252,
        payer: ContractAddress,
        token: ContractAddress,
    ) -> u128 {
        let channel_key = pool_crypto::channel_key(
            payee, viewing_key, payer, pool.get_public_key(payer),
        );
        let mut sent: u128 = 0;
        let mut index: u32 = 0;
        loop {
            let packed_value = pool
                .get_note(pool_crypto::note_id(channel_key, token, index))
                .packed_value;
            if packed_value.is_zero() {
                break;
            }
            sent += pool_crypto::note_amount(packed_value, channel_key, token, index);
            index += 1;
        }
        sent
    }

    fn contains(values: Span<felt252>, value: felt252) -> bool {
        for item in values {
            if *item == value {
                return true;
            }
        }
        false
    }

    fn add_to_payer(
        totals: Span<PayerTotal>, payer: ContractAddress, amount: u128,
    ) -> Array<PayerTotal> {
        let mut updated = array![];
        let mut found = false;
        for entry in totals {
            if *entry.payer == payer {
                updated.append(PayerTotal { payer, received: *entry.received + amount });
                found = true;
            } else {
                updated.append(*entry);
            }
        }
        if !found {
            updated.append(PayerTotal { payer, received: amount });
        }
        updated
    }
}
