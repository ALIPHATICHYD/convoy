import { useCallback, useEffect, useMemo, useState } from "react";
import { Buffer } from "buffer";
import {
  CONVOY_ID,
  ChainEvent,
  DEPLOYMENT,
  EXPLORER,
  IS_DEMO,
  PRACTICE_SIGNATURES,
  Plan,
  RELEASES,
  Snapshot,
  connectWallet,
  events as loadEvents,
  explainError,
  hex,
  launchPractice,
  rememberedWallet,
  send,
  short,
  snapshot,
} from "./chain";

type DryPlan = Snapshot["plans"][number];

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [log, setLog] = useState<ChainEvent[]>([]);
  const [logState, setLogState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState(Date.now());
  const [tick, setTick] = useState(Date.now());
  const [wallet, setWallet] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "busy"; text: string; hash?: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await snapshot();
      setSnap(s);
      setFetchedAt(Date.now());
      setError(null);
      const since = Math.min(s.ledgerTime, ...s.fleet.map((m) => Number(m.added_at)));
      loadEvents(s.latestLedger, s.ledgerTime, since)
        .then((l) => {
          setLog(l);
          setLogState("ready");
        })
        .catch(() => setLogState("failed"));
    } catch (e) {
      setError(explainError(e));
    }
  }, []);

  useEffect(() => {
    refresh();
    const a = setInterval(refresh, 15_000);
    const b = setInterval(() => setTick(Date.now()), 1_000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [refresh]);

  useEffect(() => {
    rememberedWallet().then((a) => a && setWallet(a)).catch(() => {});
  }, []);

  const now = snap ? snap.ledgerTime + Math.floor((tick - fetchedAt) / 1000) : 0;
  const isCouncil = !!(wallet && snap?.config.council.includes(wallet));

  async function act(label: string, method: string, args: object) {
    if (!wallet) return;
    setToast({ kind: "busy", text: `${label}: check your wallet` });
    try {
      const r = await send(wallet, method, args);
      setToast({ kind: "ok", text: `${label}: confirmed`, hash: r.hash });
      refresh();
    } catch (e) {
      setToast({ kind: "err", text: `${label}: ${explainError(e)}` });
    }
  }

  async function connect(): Promise<string | null> {
    try {
      const a = await connectWallet();
      setWallet(a);
      return a;
    } catch (e) {
      setToast({ kind: "err", text: explainError(e) });
      return null;
    }
  }

  async function practice() {
    const signer = wallet ?? (await connect());
    if (!signer) return;
    setLaunching(true);
    try {
      setToast({ kind: "busy", text: "Preparing your testnet account" });
      const id = await launchPractice(signer, (n, text) =>
        setToast({ kind: "busy", text: `Signature ${n} of ${PRACTICE_SIGNATURES}: ${text}` }),
      );
      window.location.search = `?convoy=${id}`;
    } catch (e) {
      setToast({ kind: "err", text: `Practice fleet: ${explainError(e)}` });
      setLaunching(false);
    }
  }

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <Mark />
          <span className="word">Convoy</span>
          <span className="net">testnet</span>
        </div>
        <nav className="toplinks">
          <a href="#fleet">Fleet</a>
          <a href="#plans">Plans</a>
          <a href="#log">Ledger log</a>
          <a href="https://github.com/aliphatichyd/convoy" target="_blank" rel="noreferrer">
            Source
          </a>
        </nav>
        {wallet ? (
          <span className={`who ${isCouncil ? "council" : ""}`} title={wallet}>
            <i className="dot" />
            {short(wallet, 5)} {isCouncil ? "· council" : "· viewer"}
          </span>
        ) : (
          <button className="btn ghost" onClick={() => connect()}>
            Connect wallet
          </button>
        )}
      </header>

      <section className="intro">
        <h1>
          One release.
          <br />
          Every contract you run.
        </h1>
        <p className="lede">
          Convoy upgrades a whole fleet of Soroban contracts in one transaction, after a council approves it and a
          timelock passes. It checks every contract on chain after the swap, sends canaries first if you want, and
          rolls the whole fleet back in one call. If one contract fails, nothing changes.
        </p>
        <div className="cta">
          {IS_DEMO ? (
            <>
              <button className="btn go" disabled={launching} onClick={practice}>
                Launch a practice fleet
              </button>
              <span className="muted">
                Deploys a Convoy your wallet controls and two demo pools on testnet. {PRACTICE_SIGNATURES} signatures, no
                real funds.
              </span>
            </>
          ) : (
            <>
              <a className="btn ghost" href="/">
                Back to the recorded demo
              </a>
              <span className="muted">You are viewing {short(CONVOY_ID, 6)}. Bookmark this page to come back.</span>
            </>
          )}
        </div>
        {snap && (
          <dl className="facts">
            <div>
              <dt>Fleet</dt>
              <dd>{snap.fleet.length} contracts</dd>
            </div>
            <div>
              <dt>Council</dt>
              <dd>
                {snap.config.threshold} of {snap.config.council.length}
              </dd>
            </div>
            <div>
              <dt>Timelock</dt>
              <dd>{dur(Number(snap.config.delay))}</dd>
            </div>
            <div>
              <dt>Canary soak</dt>
              <dd>{dur(Number(snap.config.soak))}</dd>
            </div>
            <div>
              <dt>Rollback window</dt>
              <dd>{dur(Number(snap.config.rollback_window))}</dd>
            </div>
            <div>
              <dt>Ledger</dt>
              <dd className="mono">#{snap.latestLedger.toLocaleString()}</dd>
            </div>
          </dl>
        )}
      </section>

      {error && <div className="banner err">Could not read the ledger: {error}</div>}
      {!snap && !error && <div className="banner">Reading Convoy from Stellar testnet…</div>}

      {snap && (
        <>
          <section id="fleet" className="block">
            <h2>
              Fleet board <small>live code read from the ledger</small>
            </h2>
            <div className="board" role="table">
              <div className="row head" role="row">
                <span>Contract</span>
                <span>Running</span>
                <span>Code hash</span>
                <span>Reports</span>
                <span>Health</span>
                <span>Held by</span>
              </div>
              {snap.fleet.map((m) => {
                const h = hex(m.wasm_hash);
                return (
                  <div className="row" role="row" key={m.address}>
                    <span>
                      <b>{m.label}</b>
                      <a className="sub mono" href={`${EXPLORER}/contract/${m.address}`} target="_blank" rel="noreferrer">
                        {short(m.address, 6)}
                      </a>
                    </span>
                    <span>
                      <Release hash={h} />
                    </span>
                    <span className="mono hash">{short(h, 8)}</span>
                    <span className="mono">{m.pool ? `v${m.pool.version}` : "–"}</span>
                    <span>
                      {m.pool ? (
                        <Pill kind={m.pool.healthy ? "go" : "stop"}>{m.pool.healthy ? "healthy" : "failing"}</Pill>
                      ) : (
                        "–"
                      )}
                    </span>
                    <span className="mono">{heldBy(m.locked_by)}</span>
                  </div>
                );
              })}
            </div>
          </section>

          {isCouncil && (
            <Propose
              fleet={snap.fleet.filter((m) => m.locked_by === 0n)}
              onSubmit={(args) => act("Propose", "propose", { proposer: wallet, ...args })}
            />
          )}

          <section id="plans" className="block">
            <h2>
              Plans <small>{snap.plans.length} so far, newest first</small>
            </h2>
            {snap.plans.length === 0 && <p className="muted">No plans yet.</p>}
            <div className="plans">
              {snap.plans.map((p) => (
                <PlanCard
                  key={String(p.id)}
                  plan={p}
                  now={now}
                  cfg={snap.config}
                  wallet={wallet}
                  isCouncil={isCouncil}
                  log={log}
                  act={act}
                />
              ))}
            </div>
          </section>

          <section id="log" className="block">
            <h2>
              Ledger log <small>Convoy events, each linked to its transaction</small>
            </h2>
            <ol className="log">
              {log.slice(0, 60).map((ev) => (
                <li key={ev.id}>
                  <time className="mono">{new Date(ev.at).toLocaleString()}</time>
                  <span className={`evt ${ev.name}`}>{ev.name.replace(/_/g, " ")}</span>
                  <span className="mono what">{describe(ev)}</span>
                  <a className="mono" href={`${EXPLORER}/tx/${ev.txHash}`} target="_blank" rel="noreferrer">
                    {short(ev.txHash, 6)}
                  </a>
                </li>
              ))}
              {log.length === 0 && (
                <li className="note muted">
                  {logState === "loading"
                    ? "Loading events…"
                    : logState === "failed"
                      ? "Could not load events. The page will try again."
                      : "Testnet only serves the last seven days of events. Older transactions are still in the explorer."}
                </li>
              )}
            </ol>
            {IS_DEMO && (
            <details className="recorded" open={logState !== "loading" && log.length === 0}>
              <summary>Recorded demo run, {DEPLOYMENT.transactions.length} transactions</summary>
              <ol>
                {DEPLOYMENT.transactions.map((t: { step: string; hash: string }) => (
                  <li key={t.hash}>
                    <span>{t.step}</span>
                    <a className="mono" href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">
                      {short(t.hash, 6)}
                    </a>
                  </li>
                ))}
              </ol>
            </details>
            )}
          </section>

          <footer className="foot">
            <div>
              <span className="muted">Convoy contract</span>
              <a className="mono" href={`${EXPLORER}/contract/${CONVOY_ID}`} target="_blank" rel="noreferrer">
                {CONVOY_ID}
              </a>
            </div>
            <div>
              <span className="muted">Releases</span>
              {Object.entries(RELEASES).map(([h, n]) => (
                <span key={h} className="mono">
                  {n} {short(h, 6)}
                </span>
              ))}
            </div>
          </footer>
        </>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => toast.kind !== "busy" && setToast(null)}>
          {toast.text}
          {toast.hash && (
            <a href={`${EXPLORER}/tx/${toast.hash}`} target="_blank" rel="noreferrer">
              view tx
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function PlanCard(props: {
  plan: DryPlan;
  now: number;
  cfg: Snapshot["config"];
  wallet: string | null;
  isCouncil: boolean;
  log: ChainEvent[];
  act: (label: string, method: string, args: object) => void;
}) {
  const { plan: p, now, cfg, wallet, isCouncil, act } = props;
  const status = p.status.tag;
  const eta = Number(p.eta);
  const stageAt = Number(p.stage_at);
  const approvals = p.approvals.length;
  const ready = approvals >= cfg.threshold;
  const steps = stages(p, cfg, now);
  const rollbackEnds = stageAt + Number(cfg.rollback_window);
  const canRollback = status === "Canary" || (status === "Executed" && now <= rollbackEnds);
  const txFor = (name: string) =>
    props.log.filter((e) => e.name === name && String(e.topics[0]) === String(p.id));

  return (
    <article className={`plan s-${status}`}>
      <header>
        <span className="pid mono">#{String(p.id)}</span>
        <h3>{p.note || "Untitled plan"}</h3>
        <Pill kind={statusKind(status)}>{statusLabel(status)}</Pill>
      </header>

      <ol className="track">
        {steps.map((s) => (
          <li key={s.key} className={s.state}>
            <i />
            <span className="lbl">{s.label}</span>
            <span className="val mono">{s.value}</span>
          </li>
        ))}
      </ol>

      <div className="manifest">
        {p.upgrades.map((u, i) => {
          const done = i < p.applied && status !== "RolledBack";
          return (
            <div key={u.target} className={`m ${done ? "done" : ""} ${i < p.canary ? "canary" : ""}`}>
              <span className="mono">{short(u.target, 5)}</span>
              <span className="arrow">
                <Release hash={hex(p.previous[i])} /> → <Release hash={hex(u.wasm_hash)} />
              </span>
              <span className="mono checks">
                {u.expect_version ? `expects v${u.expect_version}` : "any version"}
                {u.check_health ? " · health" : ""}
                {i < p.canary ? " · canary" : ""}
              </span>
            </div>
          );
        })}
      </div>

      {p.dryRun && (
        <div className={`dry ${p.dryRun.ok ? "ok" : "bad"}`}>
          <b>Dry run of execute against the live ledger:</b> {p.dryRun.message}
        </div>
      )}

      <footer>
        <span className="muted mono">
          {approvals}/{cfg.threshold} approvals · proposed by {short(p.proposer, 4)}
        </span>
        <span className="txs">
          {["plan_proposed", "plan_stage", "plan_rolled_back", "plan_cancelled"].flatMap((n) =>
            txFor(n).map((e) => (
              <a key={e.id} className="mono" href={`${EXPLORER}/tx/${e.txHash}`} target="_blank" rel="noreferrer">
                {n.replace("plan_", "")}
              </a>
            )),
          )}
        </span>
        <span className="actions">
          {status === "Queued" && isCouncil && wallet && !p.approvals.includes(wallet) && (
            <button className="btn" onClick={() => act(`Approve #${p.id}`, "approve", { member: wallet, plan_id: p.id })}>
              Approve
            </button>
          )}
          {status === "Queued" && isCouncil && (
            <button className="btn ghost" onClick={() => act(`Cancel #${p.id}`, "cancel", { member: wallet, plan_id: p.id })}>
              Cancel
            </button>
          )}
          {(status === "Queued" || status === "Canary") && wallet && (
            <button
              className="btn go"
              disabled={!ready || (status === "Queued" ? now < eta : now < stageAt + Number(cfg.soak))}
              onClick={() => act(`Execute #${p.id}`, "execute", { plan_id: p.id })}
            >
              {status === "Canary" ? "Send the rest" : p.canary > 0 ? "Send canary" : "Execute"}
            </button>
          )}
          {canRollback && isCouncil && (
            <button className="btn stop" onClick={() => act(`Roll back #${p.id}`, "rollback", { member: wallet, plan_id: p.id })}>
              Roll back
            </button>
          )}
        </span>
      </footer>
    </article>
  );
}

function stages(p: Plan, cfg: Snapshot["config"], now: number) {
  const s = p.status.tag;
  const eta = Number(p.eta);
  const stageAt = Number(p.stage_at);
  const approved = p.approvals.length >= cfg.threshold;
  const started = s === "Canary" || s === "Executed" || s === "RolledBack";
  type St = { key: string; label: string; value: string; state: "done" | "now" | "todo" | "off" };
  const out: St[] = [
    { key: "p", label: "Proposed", value: clock(Number(p.created_at)), state: "done" },
    {
      key: "a",
      label: "Approved",
      value: `${p.approvals.length}/${cfg.threshold}`,
      state: approved ? "done" : s === "Queued" ? "now" : "off",
    },
    {
      key: "t",
      label: "Timelock",
      value: started || now >= eta ? "passed" : `${dur(eta - now)} left`,
      state: started || (now >= eta && s === "Queued") ? "done" : s === "Queued" ? "now" : "off",
    },
  ];
  if (p.canary > 0) {
    out.push({
      key: "c",
      label: `Canary ×${p.canary}`,
      value: s === "Canary" ? `soak ${Math.max(0, stageAt + Number(cfg.soak) - now)}s` : started ? "sent" : "waiting",
      state: s === "Canary" ? "now" : started ? "done" : "todo",
    });
  }
  out.push({
    key: "l",
    label: "Fleet live",
    value: `${p.applied}/${p.upgrades.length}`,
    state: s === "Executed" || (s === "RolledBack" && p.applied === p.upgrades.length) ? "done" : "todo",
  });
  if (s === "Cancelled") out.push({ key: "x", label: "Cancelled", value: "by council", state: "now" });
  else if (s === "RolledBack") out.push({ key: "r", label: "Rolled back", value: `${p.applied} restored`, state: "now" });
  else
    out.push({
      key: "w",
      label: "Rollback window",
      value: s === "Canary" ? "open" : started ? (now <= stageAt + Number(cfg.rollback_window) ? `${dur(stageAt + Number(cfg.rollback_window) - now)} left` : "closed") : "–",
      state: s === "Canary" || (started && now <= stageAt + Number(cfg.rollback_window)) ? "now" : started ? "done" : "todo",
    });
  return out;
}

function Propose(props: { fleet: Snapshot["fleet"]; onSubmit: (args: object) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [release, setRelease] = useState(DEPLOYMENT.wasm.pool_v2);
  const [custom, setCustom] = useState("");
  const [version, setVersion] = useState(2);
  const [canary, setCanary] = useState(0);
  const [note, setNote] = useState("");
  const hash = release === "custom" ? custom.trim() : release;
  const valid = picked.length > 0 && /^[0-9a-f]{64}$/i.test(hash) && canary < picked.length;
  const upgrades = useMemo(
    () =>
      picked.map((target) => ({
        target,
        wasm_hash: Buffer.from(hash, "hex"),
        expect_version: version,
        check_health: true,
      })),
    [picked, hash, version],
  );

  return (
    <section className="block propose">
      <h2>
        New plan <small>you are on the council</small>
      </h2>
      <div className="form">
        <fieldset>
          <legend>Contracts</legend>
          {props.fleet.length === 0 && <p className="muted">Every contract is in an open plan.</p>}
          {props.fleet.map((m) => (
            <label key={m.address} className="check">
              <input
                type="checkbox"
                checked={picked.includes(m.address)}
                onChange={(e) =>
                  setPicked((x) => (e.target.checked ? [...x, m.address] : x.filter((a) => a !== m.address)))
                }
              />
              {m.label} <Release hash={hex(m.wasm_hash)} />
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Release</legend>
          <select value={release} onChange={(e) => setRelease(e.target.value)}>
            {Object.entries(RELEASES).map(([h, n]) => (
              <option key={h} value={h}>
                {n}
              </option>
            ))}
            <option value="custom">Other uploaded code hash…</option>
          </select>
          {release === "custom" && (
            <input className="mono" placeholder="64-char wasm hash" value={custom} onChange={(e) => setCustom(e.target.value)} />
          )}
          <label>
            Must report version
            <input type="number" min={0} value={version} onChange={(e) => setVersion(Number(e.target.value))} />
          </label>
          <label>
            Canary group
            <input type="number" min={0} value={canary} onChange={(e) => setCanary(Number(e.target.value))} />
          </label>
        </fieldset>
        <fieldset className="grow">
          <legend>Note</legend>
          <input placeholder="What ships, and why" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn go" disabled={!valid} onClick={() => props.onSubmit({ upgrades, canary, note })}>
            Propose plan
          </button>
        </fieldset>
      </div>
    </section>
  );
}

const HANDOVER_LOCK = 2n ** 64n - 1n;
function heldBy(id: bigint) {
  if (id === 0n) return "free";
  return id === HANDOVER_LOCK ? "handover" : `plan ${id}`;
}

function Release({ hash }: { hash: string }) {
  const name = RELEASES[hash];
  const cls = !name ? "unk" : name.includes("bad") ? "bad" : name.includes("v2") ? "v2" : "v1";
  return <span className={`rel ${cls}`}>{name ?? short(hash, 4)}</span>;
}

function Pill({ kind, children }: { kind: string; children: React.ReactNode }) {
  return <span className={`pill ${kind}`}>{children}</span>;
}

function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M3 7h10M3 12h14M3 17h18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="17" cy="7" r="2" fill="currentColor" />
    </svg>
  );
}

function statusLabel(s: string) {
  return { Queued: "queued", Canary: "canary out", Executed: "live", Cancelled: "cancelled", RolledBack: "rolled back" }[s] ?? s;
}
function statusKind(s: string) {
  return { Queued: "wait", Canary: "wait", Executed: "go", Cancelled: "off", RolledBack: "stop" }[s] ?? "off";
}

function describe(ev: ChainEvent): string {
  const d = (ev.data ?? {}) as Record<string, unknown>;
  const t = ev.topics.map(String);
  switch (ev.name) {
    case "target_added":
      return `${short(t[0], 5)} joined as ${d.label}`;
    case "plan_proposed":
      return `plan ${t[0]}: ${d.size} contracts, eta ${clock(Number(d.eta))}`;
    case "plan_approved":
      return `plan ${t[0]}: ${d.approvals} approvals`;
    case "plan_cancelled":
      return `plan ${t[0]} stopped by ${short(String(d.member), 4)}`;
    case "contract_upgraded":
      return `plan ${t[0]}: ${short(t[1], 5)} ${RELEASES[hex(d.from as Buffer)] ?? short(hex(d.from as Buffer), 4)} → ${
        RELEASES[hex(d.to as Buffer)] ?? short(hex(d.to as Buffer), 4)
      }`;
    case "plan_stage": {
      const st = Array.isArray(d.status) ? String(d.status[0]) : String((d.status as { tag?: string })?.tag ?? d.status);
      return `plan ${t[0]}: ${statusLabel(st)}, ${d.applied} upgraded`;
    }
    case "handover_proposed":
      return `${short(t[0], 5)} to ${short(String(d.new_owner), 4)}`;
    case "handover_executed":
      return `${short(t[0], 5)} left for ${short(String(d.new_owner), 4)}`;
    case "handover_cancelled":
      return `${short(t[0], 5)} stays, stopped by ${short(String(d.member), 4)}`;
    case "plan_rolled_back":
      return `plan ${t[0]}: ${d.reverted} contracts restored`;
    default:
      return "";
  }
}

function dur(s: number) {
  if (s <= 0) return "0s";
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}
function clock(t: number) {
  return new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
