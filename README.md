# Invoice Thread

A private invoice, payment and receipt thread between two parties on Starknet.

A supplier signs an invoice and sends it encrypted to a buyer. The buyer pays it through a
STRK20 privacy pool. The supplier signs a receipt. The chain only ever sees a blinded
commitment, and either party can later hand an accountant everything needed to check the
whole thread.

This is a learning project that runs on a local devnet. It has not been audited. Do not use
it with real funds.

## What stays private

| | Who can see it |
| --- | --- |
| Invoice contents (parties, amount, terms) | The two parties, and anyone they disclose to |
| Messages between the parties | The two parties (the relay stores ciphertext only) |
| Who paid whom, and how much | The two parties |
| That some payment was anchored | Everyone (as a blinded commitment) |
| Deposits into and withdrawals out of the pool | Everyone (see [What an outsider can still learn](#what-an-outsider-can-still-learn)) |

## How the pieces fit

```mermaid
flowchart LR
    subgraph Browser["Each party's browser"]
        App["app (React)"]
        Client["client library"]
        Wallet["Wallet (Braavos, Ready, or a devnet account)"]
        App --> Client
        Client -- "asks for signatures" --> Wallet
    end

    subgraph OffChain["Off-chain"]
        Relay["relay (stores encrypted envelopes)"]
    end

    subgraph Starknet["Starknet"]
        Registry["KeyRegistry"]
        Pool["STRK20 privacy pool"]
        Anchor["InvoiceAnchor"]
        Pool -- "privacy_invoke(commitment)" --> Anchor
    end

    Client -- "encrypted invoice, notice, receipt" --> Relay
    Client -- "device keys" --> Registry
    Client -- "deposit, private transfer, withdraw" --> Pool
    Client -- "verify (view calls)" --> Anchor
```

| Folder | What it is |
| --- | --- |
| `src/` | Cairo contracts: `KeyRegistry` (each account's encryption keys) and `InvoiceAnchor` (stores payment commitments, verifies invoices and receipts) |
| `client/` | TypeScript library: signing, encryption, commitments, the payment rails, and the audit check |
| `relay/` | Small HTTP service that stores and forwards encrypted envelopes. It cannot read them |
| `app/` | The demo UI. Open it in two browsers, one per party |
| `design/` | The original diagrams: contracts, flow, invoice states |
| `scripts/` | Fetch and build the privacy pool and Tongo at pinned commits |

Contracts, client and relay each follow the same layers: `domain` (types and rules),
`application` (use cases), `infrastructure` (chain, HTTP, database).

## The flow

```mermaid
sequenceDiagram
    autonumber
    actor Supplier
    actor Buyer
    participant Relay
    participant Registry as KeyRegistry
    participant Pool as STRK20 pool
    participant Anchor as InvoiceAnchor
    actor Auditor

    Note over Supplier,Registry: Setup, once
    Supplier->>Registry: register device key
    Buyer->>Registry: register device key
    Buyer->>Pool: deposit, open channel to supplier

    Note over Supplier,Relay: Invoice (off-chain)
    Supplier->>Supplier: sign invoice (SNIP-12), encrypt to buyer's key
    Supplier->>Relay: encrypted invoice
    Relay->>Buyer: encrypted invoice
    Buyer->>Anchor: verify_invoice (view call)

    Note over Buyer,Anchor: Payment (one private transaction)
    Buyer->>Buyer: commitment = H(invoice hash, blinding, attempt)
    Buyer->>Pool: private transfer to supplier + invoke anchor
    Pool->>Anchor: privacy_invoke(commitment)

    Note over Supplier,Relay: Receipt (off-chain)
    Buyer->>Relay: encrypted payment notice (blinding, attempt, tx hash)
    Relay->>Supplier: encrypted payment notice
    Supplier->>Pool: find the incoming note, check the amount
    Supplier->>Anchor: verify_opening (view call)
    Supplier->>Relay: encrypted signed receipt
    Relay->>Buyer: encrypted signed receipt

    Note over Buyer,Auditor: Disclosure (when either party chooses)
    Buyer->>Auditor: invoice, receipt, signatures, blinding, attempt, tx hash
    Auditor->>Anchor: verify_invoice, verify_receipt, verify_opening
```

The commitment is what links the off-chain thread to the chain. Without the blinding value
nobody can tell which invoice a commitment belongs to. With it, an auditor can check that
this exact invoice was paid, and when.

## Invoice states

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Draft
    Draft --> Issued: supplier signs and sends
    Issued --> Rejected: buyer declines
    Issued --> Expired: due date passes
    Issued --> Cancelled: supplier cancels
    Issued --> Anchored: buyer pays (on-chain)
    Anchored --> Receipted: supplier signs receipt
    Anchored --> Disputed: wrong amount or no note
    Disputed --> Receipted: resolved
    Disputed --> Anchored: buyer pays again, attempt + 1
    Rejected --> [*]
    Expired --> [*]
    Cancelled --> [*]
    Receipted --> [*]
```

Only `Anchored` is visible on-chain, and only as a commitment. Everything else lives in the
encrypted thread.

## What an outsider can still learn

The pool hides transfers. It does not hide money going in and coming out.

```mermaid
flowchart LR
    BuyerAccount["Buyer account"] -- "deposit (public: who, amount)" --> Pool
    subgraph Pool["Privacy pool"]
        Transfer["private transfer (hidden: who, to whom, amount)"]
    end
    Pool -- "withdrawal (public: to whom, amount)" --> SupplierAccount["Supplier account"]
```

If a buyer deposits 25 and a supplier withdraws 25 soon after, an outsider can link them
without breaking any cryptography. `client/src/domain/linkage.ts` plays that outsider: it
reads only the pool's public events and guesses who paid whom, by equal amounts, then by
closest totals, then by timing. Its hit rate against blind guessing is the measure of the
leak.

`client/src/domain/treasury.ts` is the counter-measure: move money across the pool edge
only in a few standard sizes, at random times, and keep a round float inside the pool.

Measured on devnet with three buyers and three suppliers (`client/test/e2e/linkage.test.ts`):

| Pattern | Payments the outsider linked | Blind guessing |
| --- | --- | --- |
| Deposit the invoice amount, withdraw it right after | 3 of 3 | 1 of 3 |
| Standard sizes, same float for everyone, random order | no better than chance | 1 of 3 |

Limits: totals over time still show, the number of withdrawals still shows, and a small
crowd hides little. The attacker here tries the first things an analyst would; beating it
is necessary, not sufficient.

## Running it locally

You need Scarb 2.21.0, Starknet Foundry 0.64.1, starknet-devnet 0.10.1, Node 22 and pnpm.

Build the contracts and fetch the pool:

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
cd relay && pnpm install && pnpm generate
DATABASE_URL="file:./dev.db" pnpm db:push
DATABASE_URL="file:./dev.db" pnpm start
```

Deploy to the devnet and start the app:

```bash
cd app && pnpm install
pnpm setup
pnpm dev
```

Open http://localhost:5173 in two browsers, connect a different account in each, and send an
invoice from one to the other.

### Browser wallets

Braavos only accepts RPC spec 0.9.0 or 0.10.0, and the devnet reports 0.10.2. Run the small
proxy and point the wallet's devnet network at `http://127.0.0.1:5051`:

```bash
cd app && pnpm wallet-rpc
```

The wallet never sends pool transactions itself. It signs a typed message over the calls
(the pool's `CallSet` signature path) and a devnet paymaster account submits them.

## Tests

```bash
snforge test                      # Cairo contracts
(cd client && pnpm test:unit)     # domain logic
(cd relay && pnpm test)           # relay
```

The end-to-end tests need a plain devnet (no fork, it is much faster):

```bash
starknet-devnet --seed 0 --port 5052 --state-archive-capacity full --proof-mode none
(cd client && DEVNET_URL=http://127.0.0.1:5052/rpc pnpm test:e2e)
```

The Tongo rail test also needs `./scripts/setup-tongo.sh`.

## Notes

- The private keys in `client/test/e2e/devnet.ts` are starknet-devnet's public seed-0
  accounts. Never use them on a real network.
- The privacy pool is StarkWare's
  [starknet-privacy](https://github.com/starkware-libs/starknet-privacy), built from a pinned
  commit. It keeps its screening and auditor key; this project does not remove them.
- Next: one-time shadow accounts for withdrawals, swaps inside the pool, and the leak score
  shown in the app.
