import { useCallback, useEffect, useMemo, useState } from "react";
import {
  STRK,
  connect,
  formatStrk,
  onObservation,
  openParty,
  short,
  wallets,
  type Connection,
  type Observation,
  type Party,
  type Role,
  type Status,
  type ThreadItem,
} from "./session";

const POLL_MS = 2500;
/** Per tab, so two tabs of one browser can also act as two parties. */
const CONNECTED_KEY = "invoice-thread:connected";

function savedWallet(): string | null {
  try {
    return sessionStorage.getItem(CONNECTED_KEY);
  } catch {
    return null;
  }
}

function rememberWallet(key: string | null): void {
  try {
    if (key) {
      sessionStorage.setItem(CONNECTED_KEY, key);
    } else {
      sessionStorage.removeItem(CONNECTED_KEY);
    }
  } catch {
    // Storage is unavailable; the connection then lasts until the page reloads.
  }
}

/** "12.5" -> token units. The demo's smallest unit is 0.001 STRK. */
function parseStrk(input: string): bigint | null {
  const match = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) {
    return null;
  }
  const amount = BigInt(match[1]!) * STRK + BigInt((match[2] ?? "").padEnd(3, "0")) * 10n ** 15n;
  return amount > 0n ? amount : null;
}

function parseAddress(input: string): string | null {
  const value = input.trim();
  return /^0x[0-9a-fA-F]{1,64}$/.test(value) && BigInt(value) !== 0n ? value : null;
}

function statusOf(item: ThreadItem, role: Role): { label: string; tone: string } {
  if (item.audit?.ok) {
    return { label: "Verified on-chain", tone: "good" };
  }
  if (item.receipt) {
    return { label: role === "supplier" ? "Receipt sent" : "Receipt received", tone: "good" };
  }
  if (item.notice) {
    return role === "supplier"
      ? { label: "Payment notice received", tone: "action" }
      : { label: "Paid, awaiting receipt", tone: "wait" };
  }
  return role === "supplier"
    ? { label: "Sent, awaiting payment", tone: "wait" }
    : { label: "To pay", tone: "action" };
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function App() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [restoring, setRestoring] = useState(() => savedWallet() !== null);
  const [picking, setPicking] = useState(false);

  // Reconnect the wallet this tab used before a reload, without opening its window.
  useEffect(() => {
    const key = savedWallet();
    if (!key) {
      return;
    }
    connect(key, true)
      .then(setConnection)
      .catch(() => rememberWallet(null))
      .finally(() => setRestoring(false));
  }, []);

  const connected = (next: Connection | null) => {
    rememberWallet(next?.key ?? null);
    setConnection(next);
    setPicking(false);
  };

  return (
    <>
      <nav>
        <span className="brand">Invoice Thread</span>
        <span className="chip">Devnet · no real proofs</span>
        <span className="spacer" />
        {connection ? (
          <>
            <span className="account">
              <span className="avatar" aria-hidden />
              {connection.name}
              <code title={connection.account.address}>{short(connection.account.address)}</code>
            </span>
            <button onClick={() => connected(null)}>Disconnect</button>
          </>
        ) : (
          <button className="pill" disabled={restoring} onClick={() => setPicking(true)}>
            Connect wallet
          </button>
        )}
      </nav>

      <main>
        {connection ? (
          <Workspace key={connection.account.address} connection={connection} />
        ) : (
          <div className="card">
            <div className="panel">
              <div className="panel-top">
                <span className="tag">Account</span>
              </div>
              <p className="lead">Private invoices, paid through a STRK20 privacy pool.</p>
              <p className="meta">
                Each browser acts as one account. Connect a wallet here and another in a second
                browser, then bill one from the other.
              </p>
            </div>
            <button className="primary wide" disabled={restoring} onClick={() => setPicking(true)}>
              {restoring ? "Reconnecting…" : "Connect wallet"}
            </button>
          </div>
        )}
      </main>

      {picking && <WalletPicker onConnected={connected} onClose={() => setPicking(false)} />}
    </>
  );
}

function WalletPicker(props: { onConnected: (c: Connection) => void; onClose: () => void }) {
  const { onConnected, onClose } = props;
  const options = useMemo(wallets, []);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pick = async (key: string) => {
    setPending(key);
    setError(null);
    try {
      onConnected(await connect(key));
    } catch (cause) {
      setError(message(cause));
      setPending(null);
    }
  };

  const browser = options.filter((option) => option.kind === "browser");
  return (
    <div className="backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-title"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="picker-title">Connect a wallet</h2>
        <ul>
          {options.map((option) => (
            <li key={option.key}>
              <button className="wallet" disabled={pending !== null} onClick={() => pick(option.key)}>
                {option.icon ? (
                  <img className="avatar" src={option.icon} alt="" />
                ) : (
                  <span className={`avatar ${option.kind}`} aria-hidden />
                )}
                <span>
                  <strong>{option.name}</strong>
                  {option.address && <code>{short(option.address)}</code>}
                </span>
                <span className="tag">
                  {pending === option.key ? "Connecting…" : option.kind === "browser" ? "Browser wallet" : "Test key"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="meta bad">{error}</p>}
        <p className="meta">
          {browser.length === 0 && "No Starknet wallet extension was found in this browser. "}
          A browser wallet has to be on its devnet network, not on Sepolia or mainnet. If it
          rejects the devnet's RPC version, point it at http://127.0.0.1:5051 instead.
        </p>
      </div>
    </div>
  );
}

type Run = (label: string, action: () => Promise<unknown>) => Promise<void>;

function Workspace({ connection }: { connection: Connection }) {
  const party = useMemo(() => openParty(connection.account), [connection]);
  const [tab, setTab] = useState<"invoices" | "activity">("invoices");
  const [observations, setObservations] = useState<Observation[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, rerender] = useState(0);

  const refresh = useCallback(async () => setStatus(await party.status()), [party]);
  const ready = status !== null && status.device && status.joined;
  const listening = status?.device === true;
  // A payee that has not joined the pool yet may do so at any moment, in its own browser.
  const waiting = Object.values(status?.payees ?? {}).includes("not-in-pool");

  useEffect(() => onObservation((seen) => setObservations((all) => [seen, ...all])), []);

  useEffect(() => {
    refresh().catch((cause: unknown) => setError(message(cause)));
  }, [refresh]);

  useEffect(() => {
    if (!listening) {
      return;
    }
    let stopped = false;
    const tick = async () => {
      try {
        const arrived = await party.poll();
        if (stopped) {
          return;
        }
        if (arrived) {
          rerender((n) => n + 1);
        }
        if (arrived || waiting) {
          await refresh();
        }
      } catch {
        // The relay or devnet is briefly unreachable; the next tick retries.
      }
    };
    const timer = setInterval(tick, POLL_MS);
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [party, listening, waiting, refresh]);

  /** Runs one user action with a busy label and error reporting. */
  const run: Run = async (label, action) => {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(message(cause));
    } finally {
      await refresh().catch(() => undefined);
      setBusy(null);
      rerender((n) => n + 1);
    }
  };

  return (
    <>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "invoices"} onClick={() => setTab("invoices")}>
          Invoices
        </button>
        <button role="tab" aria-selected={tab === "activity"} onClick={() => setTab("activity")}>
          What an outsider sees{observations.length > 0 && ` (${observations.length})`}
        </button>
      </div>

      {error && (
        <div className="notice error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {tab === "invoices" && (
        <>
          {status !== null && !ready && (
            <div className="notice">
              <div>
                <strong>Set up this account</strong>
                <p>
                  Two public steps, done once, before any payment. A browser wallet asks you to
                  approve each one.
                </p>
                <ul className="steps">
                  <li className={status.device ? "done" : ""}>
                    {status.device ? "Done" : "To do"}: register this browser's device key (a
                    transaction)
                  </li>
                  <li className={status.joined ? "done" : ""}>
                    {status.joined ? "Done" : "To do"}: join the privacy pool (a message to sign)
                  </li>
                </ul>
              </div>
              <button className="primary" disabled={busy !== null} onClick={() => run("setup", () => party.setUp())}>
                {busy === "setup" ? "Working…" : status.device ? "Join the pool" : "Set up account"}
              </button>
            </div>
          )}
          <InvoiceForm party={party} status={status} ready={ready} busy={busy} run={run} />
          <ul className="thread">
            {party.items.map((item) => (
              <ItemCard key={item.hash} item={item} role={party.roleIn(item)}>
                <ItemActions party={party} item={item} status={status} busy={busy} run={run} />
              </ItemCard>
            ))}
            {party.items.length === 0 && <li className="empty">No invoices sent or received yet.</li>}
          </ul>
        </>
      )}

      {tab === "activity" && <Activity observations={observations} />}
    </>
  );
}

function ItemActions(props: {
  party: Party;
  item: ThreadItem;
  status: Status | null;
  busy: string | null;
  run: Run;
}) {
  const { party, item, status, busy, run } = props;
  const role = party.roleIn(item);
  const { payee, amount } = item.invoice.invoice;
  const idle = busy === null;

  if (role === "supplier" && item.notice && !item.receipt) {
    return (
      <button className="primary wide" disabled={!idle} onClick={() => run(`confirm:${item.hash}`, () => party.confirm(item))}>
        {busy === `confirm:${item.hash}` ? "Checking the chain…" : "Verify payment and send receipt"}
      </button>
    );
  }
  if (role === "buyer" && !item.notice) {
    const payeeState = Object.entries(status?.payees ?? {}).find(
      ([address]) => BigInt(address) === BigInt(payee),
    )?.[1];
    if (!status?.joined) {
      return <p className="meta">Set up this account to pay.</p>;
    }
    if (payeeState === "not-in-pool") {
      return <p className="meta">Waiting for the payee to join the pool.</p>;
    }
    if (payeeState === "needs-channel") {
      return (
        <>
          <p className="meta">
            Paying needs a channel to the payee. Opening one shows the payee's address on-chain,
            but not yours, so it is a separate step from the payment.
          </p>
          <button className="wide" disabled={!idle} onClick={() => run(`channel:${item.hash}`, () => party.openChannel(payee))}>
            {busy === `channel:${item.hash}` ? "Opening…" : "Open channel to payee"}
          </button>
        </>
      );
    }
    if (status.balance < amount) {
      return <p className="meta">Deposit into the pool to pay this invoice.</p>;
    }
    return (
      <button className="primary wide" disabled={!idle || payeeState !== "ready"} onClick={() => run(`pay:${item.hash}`, () => party.pay(item))}>
        {busy === `pay:${item.hash}` ? "Proving and paying…" : "Pay privately"}
      </button>
    );
  }
  if (item.receipt && !item.audit?.ok) {
    return (
      <button className="wide" disabled={!idle} onClick={() => run(`audit:${item.hash}`, () => party.audit(item))}>
        {busy === `audit:${item.hash}` ? "Auditing…" : "Audit against the chain"}
      </button>
    );
  }
  return null;
}

function InvoiceForm(props: {
  party: Party;
  status: Status | null;
  ready: boolean;
  busy: string | null;
  run: Run;
}) {
  const { party, status, ready, busy, run } = props;
  const [to, setTo] = useState("");
  const [description, setDescription] = useState("Design review, November");
  const [amount, setAmount] = useState("25");
  const [deposit, setDeposit] = useState("200");
  const parsed = parseStrk(amount);
  const depositAmount = parseStrk(deposit);
  const recipient = parseAddress(to);

  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed && recipient && description.trim()) {
          void run("invoice", () => party.createInvoice(recipient, description.trim(), parsed));
        }
      }}
    >
      <div className="panel">
        <div className="panel-top">
          <span className="tag">From</span>
          <span className="meta">
            {status === null
              ? "…"
              : `${status.joined ? `Pool ${formatStrk(status.balance)} · ` : ""}Wallet ${formatStrk(status.wallet)}`}
          </span>
        </div>
        <div className="who">
          <span className="avatar" aria-hidden />
          <strong>You</strong>
          <code title={party.address}>{short(party.address)}</code>
          <span className="spacer" />
          <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(party.address)}>
            Copy address
          </button>
        </div>
        <div className="deposit-row">
          <input
            aria-label="Amount of STRK to deposit into the pool"
            value={deposit}
            inputMode="decimal"
            onChange={(event) => setDeposit(event.target.value)}
          />
          <span className="meta">STRK</span>
          <button
            type="button"
            disabled={!ready || busy !== null || !depositAmount}
            onClick={() => depositAmount && run("deposit", () => party.deposit(depositAmount))}
          >
            {busy === "deposit" ? "Depositing…" : "Deposit into pool"}
          </button>
        </div>
        {!depositAmount && <p className="meta bad">Enter a deposit with at most 3 decimals.</p>}
        <div className="amount-row">
          <input
            aria-label="Amount in STRK"
            placeholder="Add amount"
            value={amount}
            inputMode="decimal"
            onChange={(event) => setAmount(event.target.value)}
          />
          <span className="token">STRK</span>
        </div>
        {!parsed && <p className="meta bad">Enter an amount with at most 3 decimals.</p>}
      </div>
      <div className="panel">
        <div className="panel-top">
          <span className="tag">Bill to</span>
        </div>
        <label>
          Account address
          <input
            value={to}
            placeholder="0x…"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setTo(event.target.value)}
          />
        </label>
        {to.trim() !== "" && !recipient && <p className="meta bad">Enter a Starknet address starting with 0x.</p>}
        <label>
          For
          <input value={description} maxLength={200} onChange={(event) => setDescription(event.target.value)} />
        </label>
      </div>
      <button className="primary wide" disabled={!ready || busy !== null || !parsed || !recipient || !description.trim()}>
        {busy === "invoice" ? "Signing and sending…" : "Send invoice"}
      </button>
    </form>
  );
}

function ItemCard(props: { item: ThreadItem; role: Role; children?: React.ReactNode }) {
  const { item, role } = props;
  const { payee, payer } = item.invoice.invoice;
  const status = statusOf(item, role);
  return (
    <li className="item">
      <div className="item-top">
        <span className="amount">{formatStrk(item.invoice.invoice.amount)}</span>
        <span className={`badge ${status.tone}`}>{status.label}</span>
      </div>
      <p className="description">{item.invoice.terms.description}</p>
      <p className="meta">
        {role === "supplier" ? `Billed to ${short(payer)}` : `From ${short(payee)}`} · invoice {short(item.hash)}
      </p>
      {item.audit && !item.audit.ok && <p className="meta bad">Audit failed: {item.audit.reason}</p>}
      {item.audit?.ok && (
        <p className="meta good">
          Signatures valid, commitment anchored in block {item.audit.anchor.blockNumber}.
        </p>
      )}
      {props.children}
    </li>
  );
}

function Activity({ observations }: { observations: Observation[] }) {
  return (
    <ul className="thread">
      {observations.map((seen, index) => (
        <li key={`${seen.at}-${index}`} className="item">
          <div className="item-top">
            <strong>{seen.title}</strong>
            <span className={`badge ${seen.where}`}>{seen.where}</span>
          </div>
          <p className="meta">Can see</p>
          <ul className="facts">
            {seen.visible.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          <p className="meta">Cannot see</p>
          <ul className="facts hidden-facts">
            {seen.hidden.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </li>
      ))}
      {observations.length === 0 && (
        <li className="empty">Nothing yet. Each step this account takes will show up here.</li>
      )}
    </ul>
  );
}
