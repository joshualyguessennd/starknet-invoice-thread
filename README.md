# Invoice Thread

Private invoices, payments and receipts between two parties on Starknet, plus a proof of
income a supplier can show a lender without showing its invoices.

A supplier signs an invoice and sends it encrypted to a buyer. The buyer pays it through
StarkWare's STRK20 privacy pool. The supplier signs a receipt. The chain only sees a blinded
commitment. Later the supplier can prove "I was paid at least X in this period" with a real
STARK proof, and a lender checks it on chain.

This is a learning project. It has not been audited. Don't use it with real funds.

## What stays private

| | Who can see it |
| --- | --- |
| Invoice contents (parties, amount, terms) | The two parties, and anyone they disclose to |
| Messages between the parties | The two parties (the relay stores ciphertext only) |
| Who paid whom, and how much | The two parties |
| That some payment was anchored | Everyone, as a blinded commitment |
| A supplier's income | Only the threshold it chooses to prove, to whoever it gives the claim |
| Deposits into and withdrawals out of the pool | Everyone (see [What an outsider can still learn](#what-an-outsider-can-still-learn)) |

## How the pieces fit

```mermaid
flowchart LR
    subgraph Browser["Each party's machine"]
        App["app (React)"]
        Client["client library"]
        Wallet["wallet"]
        Prover["transaction prover (local Docker)"]
        App --> Client
        Client -- signatures --> Wallet
        Client -- "prove a transaction" --> Prover
    end

    Relay["relay (encrypted envelopes)"]

    subgraph Starknet
        Registry["KeyRegistry"]
        Pool["STRK20 privacy pool"]
        Anchor["InvoiceAnchor"]
        Attestor["IncomeAttestor"]
        Pool -- "privacy_invoke(commitment, note id)" --> Anchor
        Attestor -. reads .-> Pool
        Attestor -. reads .-> Anchor
    end

    Client -- "invoice, notice, receipt" --> Relay
    Client -- "device keys" --> Registry
    Client -- "deposit, transfer, withdraw" --> Pool
    Client -- "record_claim + proof" --> Attestor
```

| Folder | What it is |
| --- | --- |
| `src/` | Cairo contracts: `KeyRegistry`, `InvoiceAnchor`, `IncomeAttestor` |
| `client/` | TypeScript library: signing, encryption, commitments, payment rails, audit and income proofs |
| `backend/` | Python relay (Quart, Postgres) that stores and forwards encrypted envelopes. It can't read them |
| `app/` | The demo UI. Open it in two browsers, one per party |
| `design/` | The original diagrams |
| `scripts/` | Fetch and build the privacy pool and Tongo at pinned commits |
| `spikes/proven-claim/` | The first check that a contract other than the pool can use a real transaction proof |

The contracts and the client are split the same way: `domain` (types and rules),
`application` (use cases), `infrastructure` (chain, HTTP, database). The backend keeps one
folder per domain under `worker/domains/`, each with a controller, services and exceptions.

## The flow

```mermaid
sequenceDiagram
    autonumber
    actor Supplier
    actor Buyer
    participant Relay
    participant Pool as STRK20 pool
    participant Anchor as InvoiceAnchor
    actor Auditor

    Note over Supplier,Pool: Setup, once
    Supplier->>Pool: register viewing key
    Buyer->>Pool: register, deposit, open channel to supplier

    Note over Supplier,Relay: Invoice (off chain)
    Supplier->>Relay: invoice signed (SNIP-12), encrypted to the buyer
    Relay->>Buyer: encrypted invoice
    Buyer->>Anchor: verify_invoice (view)

    Note over Buyer,Anchor: Payment, one private transaction
    Buyer->>Buyer: commitment = H(invoice hash, blinding, attempt)
    Buyer->>Pool: private transfer + invoke anchor
    Pool->>Anchor: privacy_invoke(commitment, payee's note id)

    Note over Supplier,Relay: Receipt (off chain)
    Buyer->>Relay: payment notice (blinding, attempt, tx hash)
    Relay->>Supplier: payment notice
    Supplier->>Anchor: verify_opening (view)
    Supplier->>Relay: signed receipt
    Relay->>Buyer: signed receipt

    Note over Buyer,Auditor: Disclosure, when a party chooses
    Buyer->>Auditor: invoice, receipt, signatures, blinding, attempt, tx hash
    Auditor->>Anchor: verify_invoice, verify_receipt, verify_opening
```

Without the blinding nobody can tell which invoice a commitment belongs to. With it, an
auditor can check that this exact invoice was paid, and when.

The anchor also binds the commitment to the pool note that paid the supplier, once. That
binding is what the income proof stands on: one note can only ever count for one invoice.

## Proof of income

The supplier proves "between D1 and D2 I received at least X, from N payers, the biggest
being Y% of it", without showing invoices, payers or amounts.

```mermaid
sequenceDiagram
    autonumber
    actor Supplier
    participant Prover as transaction prover
    participant Attestor as IncomeAttestor
    actor Lender

    Supplier->>Supplier: pick paid invoices, a threshold, a random salt
    Supplier->>Prover: attest(viewing key, invoices, claim), signed, zero fee
    Note over Prover: runs attest against a past block,<br/>reading the real pool and anchor
    Prover-->>Supplier: proof + proof facts (message: hash of the claim)
    Supplier->>Attestor: record_claim(claim hash) with the proof
    Attestor->>Attestor: checks the proof facts, stores the hash
    Supplier->>Lender: the claim itself
    Lender->>Attestor: get_claim(hash(claim)), view
```

`attest` never runs on chain. It runs inside the prover, so the viewing key and the invoices
stay on the supplier's machine. The chain only gets the claim hash, inside a proof that the
code ran and passed. For each invoice, `attest` checks that:

- the invoice is to the caller, in the claimed token, and its payment was anchored in the
  pool during the period;
- the note bound to that payment is in the caller's channel from the invoice's payer, and
  holds at least the invoice amount;
- no note counts twice, and no older note was bound to a later invoice.

It then subtracts what the supplier sent back to each payer inside the pool, so paying a
friend and getting it back nets to zero. Only then does it compare the total with the
threshold and the payer count and share with the claim.

What it doesn't stop yet: a supplier invoicing an account it controls with its own money.
That needs a check that the payer is a real, separate business (planned: a KYB credential).
Also, the claim is a snapshot as of the proof's base block, which is why a lender can set a
maximum age.

## Invoice states

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Draft
    Draft --> Issued: supplier signs and sends
    Issued --> Rejected: buyer declines
    Issued --> Expired: due date passes
    Issued --> Cancelled: supplier cancels
    Issued --> Anchored: buyer pays (on chain)
    Anchored --> Receipted: supplier signs receipt
    Anchored --> Disputed: wrong amount or no note
    Disputed --> Receipted: resolved
    Disputed --> Anchored: buyer pays again, attempt + 1
    Rejected --> [*]
    Expired --> [*]
    Cancelled --> [*]
    Receipted --> [*]
```

Only `Anchored` shows on chain, and only as a commitment.

## What an outsider can still learn

The pool hides transfers. It doesn't hide money going in and coming out.

```mermaid
flowchart LR
    BuyerAccount["Buyer account"] -- "deposit (public: who, amount)" --> Pool
    subgraph Pool["Privacy pool"]
        Transfer["private transfer (hidden: who, to whom, amount)"]
    end
    Pool -- "withdrawal (public: to whom, amount)" --> SupplierAccount["Supplier account"]
```

If a buyer deposits 25 and a supplier withdraws 25 soon after, anyone can link them.
`client/src/domain/linkage.ts` plays that outsider: it reads only the pool's public events and
guesses who paid whom, by equal amounts, then closest totals, then timing.
`client/src/domain/treasury.ts` is the counter: move money across the pool edge only in a few
standard sizes, at random times, and keep a float inside the pool.

Measured on devnet with three buyers and three suppliers (`client/test/e2e/linkage.test.ts`):

| Pattern | Payments the outsider linked | Blind guessing |
| --- | --- | --- |
| Deposit the invoice amount, withdraw it right after | 3 of 3 | 1 of 3 |
| Standard sizes, same float for everyone, random order | no better than chance | 1 of 3 |

Totals over time and the number of withdrawals still show, and a small crowd hides little.

## Run it locally

You need Scarb 2.21.0, Starknet Foundry 0.64.1, starknet-devnet 0.10.1, Node 22, pnpm,
Python 3.11 and Docker.

```bash
scarb build
(cd client && pnpm install)
./scripts/setup-strk20.sh
```

Start a devnet. The fork is only needed for browser wallets, which deploy their own account
classes:

```bash
starknet-devnet --seed 0 --state-archive-capacity full --proof-mode none \
  --fork-network https://starknet-sepolia-rpc.publicnode.com
```

Start the relay:

```bash
cd backend && make venv && cp .env.example .env
make db-up && make db-upgrade
make relay
```

Deploy to the devnet and start the app:

```bash
cd app && pnpm install && pnpm setup && pnpm dev
```

Open http://localhost:5173 in two browsers, connect a different account in each, and send an
invoice from one to the other.

Braavos only accepts RPC spec 0.9.0 or 0.10.0 and the devnet reports 0.10.2, so run the proxy
and point the wallet's devnet network at `http://127.0.0.1:5051`:

```bash
cd app && pnpm wallet-rpc
```

## Tests

```bash
snforge test                      # Cairo contracts
(cd client && pnpm test:unit)     # domain logic and use cases
(cd backend && make test)         # relay, needs make db-up
```

The end-to-end tests want a plain devnet (no fork, much faster), the backend venv and its
Postgres:

```bash
starknet-devnet --seed 0 --port 5052 --state-archive-capacity full --proof-mode none
(cd client && DEVNET_URL=http://127.0.0.1:5052/rpc pnpm test:e2e)
```

On devnet the income proof is simulated: `SimulatedTransactionProver` runs `attest` at the
base block and builds the same proof facts the real prover would, without a proof (devnet in
`--proof-mode none` checks the facts, not the proof). The Tongo rail test also needs
`./scripts/setup-tongo.sh`.

## Real proofs on Sepolia

`client/scripts/sepolia-income.ts` runs the whole income proof on Sepolia with real proofs.
It deploys our own instance of StarkWare's already-declared Sepolia pool class (with our own
screener key, so we can sign deposits), the anchor and the attestor. Then a payer pays two
invoices, the supplier proves and records the claim, a lender checks it, and a claim one wei
above the income must fail in the prover. Each step saves to `client/scripts/.sepolia-income.json`,
so a rerun picks up where it stopped.

What you need:

- **Scarb 2.22** for this build: Sepolia (0.14.4) only accepts Sierra 1.10.
- **The transaction prover**, built from `starkware-libs/sequencer` at `PRIVACY-0.14.4-RC.3`
  with `crates/starknet_transaction_prover/Dockerfile` and no `TARGET_CPU`. The published
  arm64 image dies with SIGILL on Apple silicon.
- **Memory.** A pool proof is about 930k steps. On a 12 GiB Colima VM it needs about 24 GiB
  of swap on top, or the kernel kills it. Swap doesn't survive a VM restart.
- **A funded Sepolia account** (the supplier), which also pays the fees of the proven
  transactions. Count about 1 STRK per proven transaction.

```bash
colima ssh -- sudo sh -c 'fallocate -l 16G /mnt/lima-colima/swapfile2 && chmod 600 /mnt/lima-colima/swapfile2 && mkswap /mnt/lima-colima/swapfile2 && swapon /mnt/lima-colima/swapfile2'
```

```bash
SCARB_TARGET_DIR=target/sepolia scarb build
```

```bash
cp spikes/proven-claim/.env.example spikes/proven-claim/.env
```

Fill `RPC_URL` (a v0.10 endpoint), `PROVER_URL`, `ACCOUNT_ADDRESS` and `ACCOUNT_PRIVATE_KEY`,
then start the prover against the same node:

```bash
docker run -d --name proven-claim-prover -p 127.0.0.1:3000:3000 -e RPC_URL=$RPC_URL -e CHAIN_ID=SN_SEPOLIA tx-prover:privacy-0.14.4-rc.3-generic
```

`setup` writes the payer key, both viewing keys and the screener key to the `.env`, and
prints the payer address to fund (about 25 STRK). Keep that file: the pool keeps an
account's first viewing key forever.

```bash
cd client && npx tsx scripts/sepolia-income.ts setup
```

```bash
cd client && npx tsx scripts/sepolia-income.ts
```

Each proof takes 3 to 5 minutes with swap. Restart the prover if one gets abandoned: it keeps
the memory.

Last run (2026-12-25, our pool `0x2e4f…3526`, attestor `0x1e13…a93b`): two invoices paid
privately (5 and 3 STRK), an 8 STRK claim proven and recorded in
[`0xc781…393f`](https://sepolia.voyager.online/tx/0xc7817bbbf9fa12f5464c543ec520f4f05b1a8a0e059473b3423ec7dbfc393f),
the lender check passed, and the prover refused the same claim at 8 STRK plus 1 wei
("Income below the threshold").

| | Steps | Proof time | Fee |
| --- | --- | --- | --- |
| Pool transaction (register, deposit, pay) | 930k to 965k | 2.5 to 5.5 min | paid by the submitter |
| `attest` for two invoices | about 352k | about 7 min with the record | 1.08 STRK to record |

## Secrets

`.env` files are git-ignored everywhere, and only the `.env.example` files are committed.
Two keys in the code are public on purpose: the seed-0 devnet accounts in
`client/test/e2e/devnet.ts`, and `LOCAL_SCREENER_PRIVATE_KEY` (`0xCAFEBABE`), which only signs
deposits into a devnet pool. Never use either on a real network.

## Notes

- The privacy pool is StarkWare's
  [starknet-privacy](https://github.com/starkware-libs/starknet-privacy), built from a pinned
  commit, with its screening and auditor key kept. The client applies a small patch to its
  SDK (`client/strk20-sdk/enc-notes.patch`) so the invoke callback gets the encrypted note
  ids.
- Next: the KYB payer check, one-time shadow accounts for withdrawals, and the leak score in
  the app.
