# proven-claim spike

Checks that a contract other than the STRK20 pool can use a real transaction proof: `emit_claim`
runs in the prover's virtual block and sends `[class_hash, claim]` to L1, then a real transaction
carrying `proof_facts` calls `record_claim`, which repeats the pool's `validate_proof` checks.

## Unit tests

```bash
snforge test
```

## Real check on Sepolia

Scarb 2.22.0 is pinned in `.tool-versions`: Sepolia (Starknet 0.14.4) only declares Sierra 1.10.0.
snforge needs universal-sierra-compiler 2.11 or later to compile it.

1. `cp .env.example .env` and fill `RPC_URL` (v0.10 API, e.g. zan), `ACCOUNT_ADDRESS`, `ACCOUNT_PRIVATE_KEY`.
2. If the account is a Braavos address that was funded but never used, deploy it:
   `pnpm run deploy-account` estimates, `pnpm run deploy-account -- --deploy` sends.
3. Build the prover. The published images cannot be used on Apple silicon (the arm64 build targets
   `neoverse-v2` and dies with SIGILL), and `PRIVACY-0.14.4-RC.2` cannot read Sierra 1.10. Build
   `PRIVACY-0.14.4-RC.3` or later from `starkware-libs/sequencer` with
   `crates/starknet_transaction_prover/Dockerfile` and no `TARGET_CPU` (about 13 minutes).
4. Start it against the same node:

```bash
docker run -d --name proven-claim-prover -p 127.0.0.1:3000:3000 -e RPC_URL=$RPC_URL -e CHAIN_ID=SN_SEPOLIA tx-prover:privacy-0.14.4-rc.3-generic
```

5. `scarb build && pnpm install --ignore-workspace && pnpm run run`

The script deploys `ProvenClaim` (unless `PROVEN_CLAIM_ADDRESS` is set), waits for the block
buffer, proves `emit_claim`, checks the prover's message and proof facts, then expects:
`record_claim` of another claim refused, `record_claim` without proof refused, and
`record_claim` with the proof recorded. It exits 1 if any of the three differs.

Proving needs about 18 GiB: a 12 GiB Docker VM is OOM-killed unless it has swap. Devnet cannot be
used for this check: it does not serve `starknet_getStorageProof`, which the prover needs.

## Result (2026-12-25, Sepolia)

- `ProvenClaim` `0x3b97564b959276b1e9afd92d10031ad78ed3733d75607ed66f72725f8ffeb48`
- proof of `emit_claim` at base block 20152792: 99 s on an M3 Pro, about 277 KB, peak 11.3 GiB RAM
  plus 7 GiB swap
- `record_claim` with the proof: `0x451eee534775ac46538cccc1ae3a5c97e2fd3898cb8262886cf8f497f33b252`,
  fee 1.04 STRK; another claim refused with `INVALID_PROOF_MSG`, no proof with `EMPTY_PROOF_FACTS`
