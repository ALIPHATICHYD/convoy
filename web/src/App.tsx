import { ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import { Buffer } from "buffer";
import { Hero } from "./Hero";
import { LorryPicture, Road } from "./Road";
import { Cargo } from "./scene";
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
type Act = (label: string, method: string, args: object) => void;

const REPO = "https://github.com/ALIPHATICHYD/convoy";
const LOG_PREVIEW = 6;

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [log, setLog] = useState<ChainEvent[]>([]);
  const [logState, setLogState] = useState<"loading" | "ready" | "failed">("loading");
  const [allLog, setAllLog] = useState(false);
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
    rememberedWallet()
      .then((a) => a && setWallet(a))
      .catch(() => {});
  }, []);

  const now = snap ? snap.ledgerTime + Math.floor((tick - fetchedAt) / 1000) : 0;
  const isCouncil = !!(wallet && snap?.config.council.includes(wallet));

  const act: Act = async (label, method, args) => {
    if (!wallet) return;
    const signer = await connect();
    if (!signer) return;
    setToast({ kind: "busy", text: `${label}: confirm in your wallet` });
    try {
      const r = await send(signer, method, args);
      setToast({ kind: "ok", text: `${label}: done`, hash: r.hash });
      refresh();
    } catch (e) {
      setToast({ kind: "err", text: `${label}: ${explainError(e)}` });
    }
  };

  // Also runs before every signature. The wallet approves a site per account and
  // network, so switching either one needs a new approval. If it is already
  // approved, the wallet answers without a popup.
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
    const signer = await connect();
    if (!signer) return;
    setLaunching(true);
    try {
      setToast({ kind: "busy", text: "Preparing your testnet account" });
      const id = await launchPractice(signer, (n, text) =>
        setToast({ kind: "busy", text: `Signature ${n} of ${PRACTICE_SIGNATURES}: ${text}` }),
      );
      window.location.assign(`${window.location.pathname}?convoy=${id}#first-release`);
    } catch (e) {
      setToast({ kind: "err", text: `Practice fleet: ${explainError(e)}` });
      setLaunching(false);
    }
  }

  const parked = useMemo(
    () => (snap?.fleet ?? []).slice(0, 4).map((m) => ({ name: m.label, cargo: cargoOf(hex(m.wasm_hash)) })),
    [snap],
  );
  const nameOf = (a: string) => snap?.fleet.find((m) => m.address === a)?.label ?? short(a, 5);

  const header = (
    <header className="top">
      <a className="word" href={IS_DEMO ? "#top" : "/"}>
        Convoy
      </a>
      <nav aria-label="Main">
        <a href="#guide">How it works</a>
        <a href="#fleet">Live fleet</a>
        <a href="#plans">Plans</a>
        <a href="#builders">For builders</a>
      </nav>
      {wallet ? (
        <span className="who" title={wallet}>
          {short(wallet, 4)} {snap && (isCouncil ? "(council)" : "(viewing)")}
        </span>
      ) : (
        <button className="btn quiet" onClick={() => connect()}>
          Connect wallet
        </button>
      )}
    </header>
  );

  return (
    <div id="top">
      <Hero header={header} onPractice={practice} launching={launching} isDemo={IS_DEMO} />

      <main className="page">
        {error && (
          <p className="notice bad" role="alert">
            Could not read Stellar testnet: {error}. Retrying every 15 seconds.
          </p>
        )}
        {!snap && !error && <p className="notice">Reading the live contracts from Stellar testnet</p>}

        {snap && (
          <>
            {!IS_DEMO && isCouncil && <FirstRelease snap={snap} now={now} />}

            <section id="fleet">
              <h2>{IS_DEMO ? "A real fleet, running now" : "Your fleet"}</h2>
              <p className="intro">
                These {snap.fleet.length} contracts are on Stellar testnet, where the money is not real. A{" "}
                <Term word="council">
                  The accounts trusted to look after these contracts. A set number of them must approve every update.
                </Term>{" "}
                of {snap.config.council.length} looks after them.{" "}
                {snap.config.council.length === 1
                  ? "One approval is enough here"
                  : `${snap.config.threshold} must approve each update`}
                , and then there is a{" "}
                <Term word="waiting time">
                  Also called a timelock. An approved plan cannot run until this time has passed, so people can see it coming.
                </Term>{" "}
                of {dur(Number(snap.config.delay))}.
              </p>
              <ul className="fleet">
                {snap.fleet.map((m) => {
                  const h = hex(m.wasm_hash);
                  return (
                    <li key={m.address}>
                      <LorryPicture cargo={cargoOf(h)} />
                      <div>
                        <h3>{m.label}</h3>
                        <a className="addr" href={`${EXPLORER}/contract/${m.address}`} target="_blank" rel="noreferrer">
                          {short(m.address, 6)}
                        </a>
                      </div>
                      <div>
                        <span className="cap">Running</span>
                        <Release hash={h} />
                      </div>
                      <div>
                        <span className="cap">
                          <Term word="Code fingerprint">
                            A hash that is unique to the code. Convoy reads it from the ledger, so a contract cannot lie about
                            what it is running.
                          </Term>
                        </span>
                        <span className="addr">{short(h, 6)}</span>
                      </div>
                      <div>
                        <span className="cap">Health check</span>
                        {m.pool ? <b className={m.pool.healthy ? "good" : "wrong"}>{m.pool.healthy ? "Passing" : "Failing"}</b> : "Not offered"}
                      </div>
                      <div>
                        <span className="cap">Status</span>
                        {heldBy(m.locked_by)}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {IS_DEMO && (
                <div className="try">
                  <div>
                    <h3>Try it yourself</h3>
                    <p>
                      Get your own Convoy and two practice contracts on testnet. You need the Varial wallet (formerly
                      Freighter) set to testnet. It asks for {PRACTICE_SIGNATURES} signatures and costs nothing.
                    </p>
                  </div>
                  <button className="btn solid" disabled={launching} onClick={practice}>
                    Launch a practice fleet
                  </button>
                </div>
              )}
            </section>

            {isCouncil && (
              <Propose
                fleet={snap.fleet.filter((m) => m.locked_by === 0n)}
                first={!IS_DEMO && snap.plans.length === 0}
                onSubmit={(args) => act("Propose plan", "propose", { proposer: wallet, ...args })}
              />
            )}

            <section id="plans">
              <h2>Plans</h2>
              <p className="intro">
                Every update starts as a plan that anyone can read. {IS_DEMO && "These three show a staged update that was rolled back, a bad build that Convoy refused, and an update that went through."}
              </p>
              {snap.plans.length === 0 && (
                <p className="notice">
                  {isCouncil ? "No plans yet. Propose your first one above." : "No plans yet. A council member has to propose one."}
                </p>
              )}
              <div className="plans">
                {snap.plans.map((p, i) => (
                  <PlanCard
                    key={String(p.id)}
                    plan={p}
                    open={i === 0}
                    now={now}
                    snap={snap}
                    wallet={wallet}
                    isCouncil={isCouncil}
                    log={log}
                    act={act}
                  />
                ))}
              </div>
            </section>

            <section id="history">
              <h2>History</h2>
              <p className="intro">Everything Convoy has done here. Each line links to its transaction, so you can check it.</p>
              <ol className="log">
                {(allLog ? log : log.slice(0, LOG_PREVIEW)).map((ev) => (
                  <li key={ev.id}>
                    <time dateTime={ev.at}>{when(ev.at)}</time>
                    <b>{EVENT_NAMES[ev.name] ?? ev.name.replace(/_/g, " ")}</b>
                    <span>{describe(ev, nameOf)}</span>
                    <a href={`${EXPLORER}/tx/${ev.txHash}`} target="_blank" rel="noreferrer">
                      View transaction
                    </a>
                  </li>
                ))}
                {log.length === 0 && (
                  <li className="empty">
                    {logState === "loading"
                      ? "Loading history"
                      : logState === "failed"
                        ? "Could not load the history. The page will try again."
                        : "Testnet only serves the last seven days of events. Older transactions are still in the explorer."}
                  </li>
                )}
              </ol>
              {log.length > LOG_PREVIEW && (
                <button className="btn outline" onClick={() => setAllLog(!allLog)}>
                  {allLog ? "Show less" : `Show all ${log.length}`}
                </button>
              )}
              {IS_DEMO && (
                <details className="recorded" open={logState !== "loading" && log.length === 0}>
                  <summary>All {DEPLOYMENT.transactions.length} transactions from the recorded demo</summary>
                  <ol>
                    {DEPLOYMENT.transactions.map((t: { step: string; hash: string }) => (
                      <li key={t.hash}>
                        <a href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">
                          {t.step}
                        </a>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </section>
          </>
        )}

        <section id="builders" className="builders">
          <div>
            <h2>For builders</h2>
            <p className="intro">
              Convoy works with contracts that use OpenZeppelin's Ownable and Upgradeable interfaces. Transfer ownership to
              Convoy, add the contract, and it is part of the fleet. The version and health functions are optional extra checks.
            </p>
            <p className="intro">Convoy has not been audited. Use it on testnet only for now.</p>
            <a className="btn outline" href={REPO} target="_blank" rel="noreferrer">
              Read the code on GitHub
            </a>
          </div>
          <pre tabIndex={0} aria-label="Functions a contract needs">
            <code>{`fn get_owner() -> Option<Address>
fn upgrade(new_wasm_hash: BytesN<32>,
           operator: Address)

// optional checks
fn version() -> u32
fn health() -> bool`}</code>
          </pre>
        </section>
      </main>

      <footer className="foot">
        {parked.length > 0 && <Road lorries={parked} speed={0.5} night label="The live fleet" />}
        <div className="foot-line">
        <span>Convoy contract on testnet</span>
        <a className="addr" href={`${EXPLORER}/contract/${CONVOY_ID}`} target="_blank" rel="noreferrer">
          {CONVOY_ID}
        </a>
        </div>
      </footer>

      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          <span>{toast.text}</span>
          {toast.hash && (
            <a href={`${EXPLORER}/tx/${toast.hash}`} target="_blank" rel="noreferrer">
              View transaction
            </a>
          )}
          {toast.kind !== "busy" && <button onClick={() => setToast(null)}>Close</button>}
        </div>
      )}
    </div>
  );
}

/** A word with a plain explanation that opens on click or tap. */
function Term({ word, children }: { word: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className="term">
      <button type="button" popoverTarget={id} style={{ anchorName: `--${id.replace(/[^a-z0-9]/gi, "")}` } as React.CSSProperties}>
        {word}
      </button>
      <span
        id={id}
        popover="auto"
        role="note"
        style={{ positionAnchor: `--${id.replace(/[^a-z0-9]/gi, "")}` } as React.CSSProperties}
      >
        {children}
      </span>
    </span>
  );
}

/** Walks the owner of a new practice fleet through one real release. */
function FirstRelease({ snap, now }: { snap: Snapshot; now: number }) {
  const plans = snap.plans;
  const newest = plans[0];
  const shipped = plans.some((p) => p.applied > 0);
  const finished = plans.some((p) => p.applied === p.upgrades.length);
  const back = plans.some((p) => p.status.tag === "RolledBack");
  const wait = newest?.status.tag === "Queued" ? Number(newest.eta) - now : 0;
  const steps = [
    {
      done: plans.length > 0,
      title: "Propose a plan",
      text: "The form below is filled in for you: both contracts, version 2, one going first. Press Propose plan.",
      href: "#propose",
      link: "Go to the form",
    },
    {
      done: shipped,
      title: "Send the first contract",
      text: wait > 0 ? `The plan is waiting. You can send it in ${wait} seconds.` : "The waiting time is over. Press Send first group on your plan.",
      href: "#plans",
      link: "Go to the plan",
    },
    {
      done: finished,
      title: "Send the rest",
      text: "Look at your fleet: one contract is on the new version. Press Send the rest to update the other one.",
      href: "#plans",
      link: "Go to the plan",
    },
    {
      done: back,
      title: "Roll back",
      text: "Now undo it. Press Roll back, and both contracts return to version 1.",
      href: "#plans",
      link: "Go to the plan",
    },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <section id="first-release" className="first">
      <h2>{current === -1 ? "You shipped a release and took it back" : "Your first release"}</h2>
      <p className="intro">
        {current === -1
          ? "That is the whole of Convoy. Next, propose the bad build and watch Convoy refuse it."
          : "This Convoy belongs to your wallet. Four steps show you everything it does."}
      </p>
      <ol>
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? "done" : i === current ? "now" : ""} aria-current={i === current ? "step" : undefined}>
            <h3>
              {s.title}
              {s.done && <span> (done)</span>}
            </h3>
            {i === current && (
              <>
                <p>{s.text}</p>
                <a href={s.href}>{s.link}</a>
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function PlanCard(props: {
  plan: DryPlan;
  open: boolean;
  now: number;
  snap: Snapshot;
  wallet: string | null;
  isCouncil: boolean;
  log: ChainEvent[];
  act: Act;
}) {
  const { plan: p, now, snap, wallet, isCouncil, act } = props;
  const cfg = snap.config;
  const status = p.status.tag;
  const active = status === "Queued" || status === "Canary";
  const [open, setOpen] = useState(props.open || active);
  const eta = Number(p.eta);
  const stageAt = Number(p.stage_at);
  const enough = p.approvals.length >= cfg.threshold;
  const readyAt = status === "Queued" ? eta : stageAt + Number(cfg.soak);
  const canRollback = status === "Canary" || (status === "Executed" && now <= stageAt + Number(cfg.rollback_window));
  const name = (a: string) => snap.fleet.find((m) => m.address === a)?.label ?? short(a, 5);
  const txs = props.log.filter((e) => e.name in TX_NAMES && String(e.topics[0]) === String(p.id)).reverse();
  const run = status === "Canary" ? "Send the rest" : p.canary > 0 ? "Send first group" : "Update all";

  return (
    <details className={`plan s-${status}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="num">Plan {String(p.id)}</span>
        <h3>{p.note || "No description"}</h3>
        <span className={`state ${status}`}>{statusLabel(status)}</span>
      </summary>
      <div className="inside">
        <p className="say">{explain(p, cfg, now)}</p>

        <ol className="track">
          {stages(p, cfg, now).map((s) => (
            <li key={s.label} className={s.state}>
              <b>{s.label}</b>
              <span>{s.value}</span>
            </li>
          ))}
        </ol>

        <ul className="changes">
          {p.upgrades.map((u, i) => (
            <li key={u.target}>
              <b>{name(u.target)}</b>
              <span className="swap">
                <Release hash={hex(p.previous[i])} /> to <Release hash={hex(u.wasm_hash)} />
              </span>
              <span>
                {i < p.canary && "Goes first. "}
                {u.expect_version ? `Must report version ${u.expect_version}` : "Any version"}
                {u.check_health ? " and pass its health check" : ""}
              </span>
            </li>
          ))}
        </ul>

        {p.dryRun && enough && now >= readyAt && (
          <p className={`dry ${p.dryRun.ok ? "ok" : "bad"}`}>
            {p.dryRun.ok ? "Test run: " : "Test run failed: "}
            {p.dryRun.message}.{!p.dryRun.ok && " If you run this plan, nothing will change."}
          </p>
        )}

        <div className="plan-foot">
          <span className="txs">
            {txs.map((e) => (
              <a key={e.id} href={`${EXPLORER}/tx/${e.txHash}`} target="_blank" rel="noreferrer">
                {TX_NAMES[e.name]}
              </a>
            ))}
          </span>
          <span className="actions">
            {status === "Queued" && isCouncil && (
              <button className="btn outline" onClick={() => act("Cancel plan", "cancel", { member: wallet, plan_id: p.id })}>
                Cancel plan
              </button>
            )}
            {canRollback && isCouncil && (
              <button className="btn outline danger" onClick={() => act("Roll back", "rollback", { member: wallet, plan_id: p.id })}>
                Roll back
              </button>
            )}
            {status === "Queued" && isCouncil && wallet && !p.approvals.includes(wallet) && (
              <button className="btn solid" onClick={() => act("Approve", "approve", { member: wallet, plan_id: p.id })}>
                Approve
              </button>
            )}
            {active && wallet && (
              <button className="btn solid" disabled={!enough || now < readyAt} onClick={() => act(run, "execute", { plan_id: p.id })}>
                {run}
              </button>
            )}
          </span>
        </div>
      </div>
    </details>
  );
}

/** One sentence that says where a plan stands and what happens next. */
function explain(p: Plan, cfg: Snapshot["config"], now: number): string {
  const n = p.upgrades.length;
  const missing = cfg.threshold - p.approvals.length;
  switch (p.status.tag) {
    case "Queued": {
      const left = Number(p.eta) - now;
      if (missing > 0) return `Needs ${missing} more ${missing === 1 ? "approval" : "approvals"} before it can run. Nothing has changed yet.`;
      if (now > Number(p.eta) + Number(cfg.grace)) return "Nobody ran this plan in time, so it expired. Cancel it to free its contracts.";
      if (left > 0) return `Approved. It can run in ${dur(left)}. Nothing has changed yet.`;
      return "Approved, and the waiting time is over. Anyone can run it now.";
    }
    case "Canary": {
      const left = Number(p.stage_at) + Number(cfg.soak) - now;
      return `${p.applied} of ${n} contracts updated so far. ${left > 0 ? `The rest can follow in ${dur(left)}.` : "The rest can follow now."}`;
    }
    case "Executed":
      return `${n === 1 ? "The contract was" : `All ${n} contracts were`} updated and passed every check.`;
    case "Cancelled":
      return "The council stopped this plan before it ran. No contract changed.";
    case "RolledBack":
      return `${p.applied} of ${n} contracts were updated, then put back on the code they ran before.`;
  }
}

function stages(p: Plan, cfg: Snapshot["config"], now: number) {
  const s = p.status.tag;
  const eta = Number(p.eta);
  const stageAt = Number(p.stage_at);
  const n = p.upgrades.length;
  const approved = p.approvals.length >= cfg.threshold;
  const started = p.applied > 0;
  const waited = started || now >= eta;
  type St = { label: string; value: string; state: "done" | "now" | "todo" | "stop" };
  const out: St[] = [
    { label: "Proposed", value: clock(Number(p.created_at)), state: "done" },
    { label: "Approved", value: `${p.approvals.length} of ${cfg.threshold}`, state: approved ? "done" : s === "Queued" ? "now" : "todo" },
  ];
  if (s === "Cancelled") return [...out, { label: "Cancelled", value: "Nothing changed", state: "stop" } as St];
  out.push({ label: "Waited", value: waited ? dur(eta - Number(p.created_at)) : `${dur(eta - now)} left`, state: waited ? "done" : approved ? "now" : "todo" });
  if (p.canary > 0) {
    const soak = Math.max(0, stageAt + Number(cfg.soak) - now);
    out.push({
      label: "First group",
      value: s === "Canary" ? (soak > 0 ? `${soak}s to watch it` : "Looks good?") : `${started ? p.canary : 0} of ${p.canary}`,
      state: s === "Canary" ? "now" : started ? "done" : waited && approved ? "now" : "todo",
    });
  }
  out.push({
    label: "All updated",
    value: `${p.applied} of ${n}`,
    state: p.applied === n ? "done" : p.canary === 0 && waited && approved ? "now" : "todo",
  });
  if (s === "RolledBack") out.push({ label: "Rolled back", value: `${p.applied} restored`, state: "stop" });
  return out;
}

function Propose(props: { fleet: Snapshot["fleet"]; first: boolean; onSubmit: (args: object) => void }) {
  const [picked, setPicked] = useState<string[]>(() => (props.first ? props.fleet.map((m) => m.address) : []));
  const [release, setRelease] = useState(DEPLOYMENT.wasm.pool_v2);
  const [custom, setCustom] = useState("");
  const [version, setVersion] = useState(2);
  const [canary, setCanary] = useState(props.first ? 1 : 0);
  const [note, setNote] = useState(props.first ? "My first release" : "");
  const free = picked.filter((a) => props.fleet.some((m) => m.address === a));
  const hash = release === "custom" ? custom.trim() : release;
  const problem =
    free.length === 0
      ? "Choose at least one contract."
      : !/^[0-9a-f]{64}$/i.test(hash)
        ? "Enter the 64-character fingerprint of the new code."
        : canary >= free.length
          ? "The first group must be smaller than the number of contracts you chose."
          : null;
  const upgrades = useMemo(
    () => free.map((target) => ({ target, wasm_hash: Buffer.from(hash, "hex"), expect_version: version, check_health: true })),
    [free.join(), hash, version],
  );

  return (
    <section id="propose">
      <h2>Propose a plan</h2>
      {props.fleet.length === 0 ? (
        <p className="notice">Every contract is part of an open plan. Finish or cancel it first.</p>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!problem) props.onSubmit({ upgrades, canary, note });
          }}
        >
          <fieldset>
            <legend>Which contracts?</legend>
            {props.fleet.map((m) => (
              <label key={m.address} className="check">
                <input
                  type="checkbox"
                  checked={picked.includes(m.address)}
                  onChange={(e) => setPicked((x) => (e.target.checked ? [...x, m.address] : x.filter((a) => a !== m.address)))}
                />
                <span>{m.label}</span>
                <Release hash={hex(m.wasm_hash)} />
              </label>
            ))}
          </fieldset>
          <div className="fields">
            <label>
              New code
              <select value={release} onChange={(e) => setRelease(e.target.value)}>
                {Object.entries(RELEASES).map(([h, r]) => (
                  <option key={h} value={h}>
                    {r.label}
                  </option>
                ))}
                <option value="custom">Other code on the network</option>
              </select>
            </label>
            {release === "custom" && (
              <label>
                Code fingerprint
                <input value={custom} onChange={(e) => setCustom(e.target.value)} spellCheck={false} />
              </label>
            )}
            <label>
              Version it should report
              <input id="version" type="number" min={0} value={version} onChange={(e) => setVersion(Number(e.target.value))} />
            </label>
            <label>
              How many go first?
              <input id="canary" type="number" min={0} value={canary} onChange={(e) => setCanary(Number(e.target.value))} />
              <small>0 updates them all at once.</small>
            </label>
            <label className="wide">
              What is changing?
              <input id="note" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
          <div className="submit">
            <button className="btn solid" disabled={!!problem}>
              Propose plan
            </button>
            {problem && <span>{problem}</span>}
          </div>
        </form>
      )}
    </section>
  );
}

const HANDOVER_LOCK = 2n ** 64n - 1n;
function heldBy(id: bigint) {
  if (id === 0n) return "No open plan";
  return id === HANDOVER_LOCK ? "Leaving the fleet" : `In plan ${id}`;
}

function releaseName(hash: string) {
  return RELEASES[hash]?.label ?? short(hash, 4);
}

/** The load a contract's lorry carries. Unknown code shows as a plain first version. */
function cargoOf(hash: string): Cargo {
  return ({ v1: "1", v2: "2", bad: "!" } as const)[RELEASES[hash]?.kind ?? "v1"];
}

function Release({ hash }: { hash: string }) {
  return <span className={`rel ${RELEASES[hash]?.kind ?? "unk"}`}>{releaseName(hash)}</span>;
}

function statusLabel(s: string) {
  return { Queued: "Waiting", Canary: "First group sent", Executed: "Done", Cancelled: "Cancelled", RolledBack: "Rolled back" }[s] ?? s;
}

const TX_NAMES: Record<string, string> = {
  plan_proposed: "Proposal",
  plan_approved: "Approval",
  plan_stage: "Update",
  plan_rolled_back: "Rollback",
  plan_cancelled: "Cancellation",
};

const EVENT_NAMES: Record<string, string> = {
  target_added: "Contract joined",
  plan_proposed: "Plan proposed",
  plan_approved: "Plan approved",
  plan_cancelled: "Plan cancelled",
  contract_upgraded: "Code changed",
  plan_stage: "Plan ran",
  plan_rolled_back: "Rolled back",
  handover_proposed: "Handover proposed",
  handover_executed: "Contract left",
  handover_cancelled: "Handover cancelled",
};

function describe(ev: ChainEvent, name: (address: string) => string): string {
  const d = (ev.data ?? {}) as Record<string, unknown>;
  const t = ev.topics.map(String);
  const code = (b: unknown) => releaseName(hex(b as Buffer));
  switch (ev.name) {
    case "target_added":
      return `${d.label} is now looked after by Convoy`;
    case "plan_proposed":
      return `Plan ${t[0]}, for ${count(d.size)}`;
    case "plan_approved":
      return `Plan ${t[0]} has ${d.approvals} ${Number(d.approvals) === 1 ? "approval" : "approvals"}`;
    case "plan_cancelled":
      return `Plan ${t[0]}, by ${short(String(d.member), 4)}`;
    case "contract_upgraded":
      return `Plan ${t[0]} moved ${name(t[1])} from ${code(d.from)} to ${code(d.to)}`;
    case "plan_stage":
      return `Plan ${t[0]}, ${count(d.applied)} updated so far`;
    case "handover_proposed":
      return `${name(t[0])} would go to ${short(String(d.new_owner), 4)}`;
    case "handover_executed":
      return `${name(t[0])} went to ${short(String(d.new_owner), 4)}`;
    case "handover_cancelled":
      return `${name(t[0])} stays, stopped by ${short(String(d.member), 4)}`;
    case "plan_rolled_back":
      return `Plan ${t[0]}, ${count(d.reverted)} restored`;
    default:
      return "";
  }
}

function count(n: unknown) {
  return `${n} ${Number(n) === 1 ? "contract" : "contracts"}`;
}
function dur(s: number) {
  if (s <= 0) return "0 seconds";
  if (s < 120) return `${s} second${s === 1 ? "" : "s"}`;
  if (s < 7200) return `${Math.round(s / 60)} minutes`;
  if (s < 172800) return `${Math.round(s / 3600)} hours`;
  return `${Math.round(s / 86400)} days`;
}
function clock(t: number) {
  return new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function when(iso: string) {
  return new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
