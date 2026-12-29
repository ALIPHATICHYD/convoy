import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Lorry, Road } from "./Road";
import { Cargo } from "./scene";
import { Sound, isMuted, play, setMuted } from "./sound";

const NAMES = ["Savings", "Loans", "Swaps", "Rewards"];
const all = (c: Cargo): Cargo[] => NAMES.map(() => c);

/** Frames play in order when a step opens: [milliseconds from start, loads, speed, sound]. */
type Frame = [number, Cargo[], number, Sound?];

interface Step {
  title: string;
  body: string;
  /** Said once the last frame has played. */
  after?: string;
  frames: Frame[];
  control?: "approve" | "wait" | "rollback";
  gate?: boolean;
}

const STEPS: Step[] = [
  {
    title: "Each lorry is a smart contract",
    body: "A smart contract is a small program that runs on Stellar. One app often uses several, like these four. The number on each load is the version of the code that contract is running.",
    frames: [[0, all("1"), 1]],
  },
  {
    title: "Updating them one by one is risky",
    body: "Without Convoy, each contract is updated separately. Watch what happens to the third one.",
    after: "It failed. Two contracts are on version 2 and two are still on version 1, so the app is stuck half way.",
    frames: [
      [0, all("1"), 1],
      [900, ["2", "1", "1", "1"], 1, "change"],
      [2100, ["2", "2", "1", "1"], 1, "change"],
      [3300, ["2", "2", "!", "1"], 0, "fail"],
    ],
  },
  {
    title: "With Convoy, someone proposes a plan",
    body: "The plan says which contracts to update and what code they should get. Nothing changes yet. It is only a proposal that everyone can read.",
    frames: [[0, all("1"), 0]],
    gate: true,
  },
  {
    title: "Other people have to agree",
    body: "A small group called the council looks after the contracts. Here, two of the three must approve. Ada proposed the plan, so one more is needed. Pick someone.",
    after: "Approved. No single person can push an update through alone.",
    frames: [[0, all("1"), 0]],
    control: "approve",
    gate: true,
  },
  {
    title: "Then everyone gets time to look",
    body: "The plan has to wait before it can run. This is called a timelock. It gives users time to read the plan, and any council member can still cancel it. Real apps would wait days.",
    after: "Time's up. The plan can run now.",
    frames: [[0, all("1"), 1]],
    control: "wait",
  },
  {
    title: "One contract can go first",
    body: "You can send the update to one contract and see how it does before the others follow. This first one is called the canary.",
    frames: [
      [0, all("1"), 1],
      [700, ["2", "1", "1", "1"], 1, "change"],
    ],
  },
  {
    title: "The rest change together",
    body: "All the remaining contracts update in a single transaction. There is no moment when only some of them have changed.",
    frames: [
      [0, ["2", "1", "1", "1"], 1],
      [700, all("2"), 1, "change"],
    ],
  },
  {
    title: "If one fails, nothing changes",
    body: "Say version 3 has a bug. Convoy checks every contract as part of the same transaction, and the third one fails.",
    after: "The whole update was cancelled. All four are still safely on version 2.",
    frames: [
      [0, all("2"), 1],
      [900, ["3", "3", "!", "3"], 0, "fail"],
      [3000, all("2"), 1, "back"],
    ],
  },
  {
    title: "And you can go back",
    body: "If a problem turns up soon after, one council member can return every contract to the code it ran before. Try it.",
    after: "Every contract is back on version 1. That is everything Convoy does.",
    frames: [[0, all("2"), 1]],
    control: "rollback",
  },
];

export function Hero(props: { header: ReactNode; onPractice: () => void; launching: boolean; isDemo: boolean }) {
  const [step, setStep] = useState<number | null>(null);
  const [loads, setLoads] = useState<Cargo[]>(all("1"));
  const [speed, setSpeed] = useState(1);
  const [quiet, setQuiet] = useState(isMuted);
  const [settled, setSettled] = useState(false);
  const [friend, setFriend] = useState<string | null>(null);
  const [left, setLeft] = useState(5);
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const s = step === null ? null : STEPS[step];

  // Opening page: the four loads change over once, together.
  useEffect(() => {
    if (step !== null) return;
    setSpeed(1);
    setLoads(all("1"));
    const t = setTimeout(() => setLoads(all("2")), 1800);
    return () => clearTimeout(t);
  }, [step]);

  useEffect(() => {
    if (step === null) return;
    const { frames, control } = STEPS[step];
    setSettled(false);
    setFriend(null);
    setLeft(5);
    const timers = frames.map(([at, l, go, sound]) =>
      setTimeout(() => {
        setLoads(l);
        setSpeed(go);
        if (sound) play(sound);
      }, at),
    );
    if (!control) timers.push(setTimeout(() => setSettled(true), frames[frames.length - 1][0] + 700));
    if (control === "wait")
      for (let i = 1; i <= 5; i++)
        timers.push(
          setTimeout(() => {
            setLeft(5 - i);
            play(i === 5 ? "good" : "tick");
            if (i === 5) setSettled(true);
          }, i * 1000),
        );
    heading.current?.focus({ preventScroll: true });
    return () => timers.forEach(clearTimeout);
  }, [step]);

  const go = (n: number) => {
    play("tap");
    setStep(n);
  };
  const start = () => {
    play("tap");
    setStep(0);
    section.current?.scrollIntoView({ block: "start" });
  };
  const exit = () => {
    setStep(null);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };

  // The header's "How it works" link opens the guide.
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === "#guide") {
        start();
        history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const lorries: Lorry[] = useMemo(() => NAMES.map((name, i) => ({ name, cargo: loads[i] })), [loads]);
  const lastStep = step === STEPS.length - 1;

  return (
    <section
      className="hero"
      ref={section}
      aria-label={s ? "Guide" : "Introduction"}
      onKeyDown={(e) => {
        if (step === null) return;
        if (e.key === "ArrowRight" && !lastStep) go(step + 1);
        if (e.key === "ArrowLeft" && step > 0) go(step - 1);
        if (e.key === "Escape") exit();
      }}
    >
      {props.header}
      <div className="hero-body">
        {s && step !== null ? (
          <div className="guide">
            <div className="guide-text">
              <h2 ref={heading} tabIndex={-1}>
                {s.title}
              </h2>
              <p>{s.body}</p>
              <p className="after" aria-live="polite">
                {settled ? s.after : ""}
              </p>
            </div>
            <div className="guide-side">
              {s.control === "approve" && (
                <div className="council" role="group" aria-label="Council approvals">
                  <span className="person yes">Ada approved</span>
                  {["Bayo", "Chidi"].map((n) => (
                    <button
                      key={n}
                      className={`person ${friend === n ? "yes" : ""}`}
                      disabled={friend !== null}
                      onClick={() => {
                        setFriend(n);
                        setSpeed(1);
                        play("barrier");
                        setSettled(true);
                      }}
                    >
                      {friend === n ? `${n} approved` : `Approve as ${n}`}
                    </button>
                  ))}
                </div>
              )}
              {s.control === "wait" && (
                <div className="clock">
                  <strong>{left > 0 ? `${left} seconds left` : "Ready to run"}</strong>
                  <span className="bar">
                    <i style={{ transform: `scaleX(${(5 - left) / 5})` }} />
                  </span>
                </div>
              )}
              {s.control === "rollback" && (
                <button
                  className="btn sign"
                  disabled={settled}
                  onClick={() => {
                    setLoads(all("1"));
                    setSpeed(-1);
                    setTimeout(() => setSpeed((v) => (v < 0 ? 1 : v)), 1500);
                    play("back");
                    setTimeout(() => play("finish"), 900);
                    setSettled(true);
                  }}
                >
                  Roll back
                </button>
              )}
            </div>
            <div className="guide-nav">
              <div className="steps">
                <span>
                  Step {step + 1} of {STEPS.length}
                </span>
                <span className="bar" aria-hidden="true">
                  <i style={{ transform: `scaleX(${(step + 1) / STEPS.length})` }} />
                </span>
              </div>
              <button
                className="btn plain sound"
                aria-pressed={!quiet}
                onClick={() => {
                  setMuted(!quiet);
                  setQuiet(!quiet);
                }}
              >
                {quiet ? "Sound off" : "Sound on"}
              </button>
              <button className="btn quiet" onClick={exit}>
                Close guide
              </button>
              <button className="btn quiet" disabled={step === 0} onClick={() => go(step - 1)}>
                Back
              </button>
              {!lastStep ? (
                <button className="btn sign" onClick={() => go(step + 1)}>
                  Next
                </button>
              ) : props.isDemo ? (
                <button className="btn sign" disabled={props.launching} onClick={props.onPractice}>
                  Try it yourself
                </button>
              ) : (
                <a className="btn sign" href="#fleet" onClick={exit}>
                  Go to my fleet
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="pitch">
            <h1>Update all your contracts together, or none of them</h1>
            <div>
              <p>
                Apps on Stellar are often made of several smart contracts. Convoy updates the whole group in one go, checks
                every one, and can put them all back.
              </p>
              <div className="ctas">
                <button className="btn sign" ref={opener} onClick={start}>
                  Show me how it works
                </button>
                <a className="btn quiet" href="#fleet">
                  See it running
                </a>
              </div>
            </div>
          </div>
        )}
      </div>
      <Road
        lorries={lorries}
        speed={speed}
        night={s?.control === "wait" && !settled}
        gate={s?.gate ? (settled && s.control === "approve" ? "up" : "down") : null}
        label="Contracts in this example"
      />
    </section>
  );
}
