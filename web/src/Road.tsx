import { useEffect, useRef } from "react";
import { Cargo, LEAD, LORRY_H, LORRY_W, Load, Painter } from "./scene";

export interface Lorry {
  name: string;
  cargo: Cargo;
}

const DISSOLVE_MS = 900;
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Props {
  lorries: Lorry[];
  /** 1 drives forward, 0 stands still, -1 backs up. */
  speed: number;
  night?: boolean;
  /** A checkpoint in front of the convoy, down or raised. */
  gate?: "down" | "up" | null;
  label: string;
}

/** The animated convoy, with one lorry per contract. Names stay as real text. */
export function Road(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef<HTMLUListElement>(null);
  const live = useRef(props);
  live.current = props;
  const wake = useRef(() => {});

  useEffect(() => wake.current(), [props.lorries, props.speed, props.night, props.gate]);

  useEffect(() => {
    const el = canvas.current!;
    const g = el.getContext("2d")!;
    let painter: Painter | null = null;
    let roadH = 0;
    let raf = 0;
    let last = 0;
    let visible = true;
    let dist = 0;
    let speed = live.current.speed;
    let night = live.current.night ? 1 : 0;
    let lift = 0;
    let gateX = 0;
    const loads: (Load & { at: number })[] = [];

    const schedule = () => {
      if (!raf && visible) raf = requestAnimationFrame(frame);
    };

    const resize = () => {
      const r = el.getBoundingClientRect();
      const need = LEAD + Math.max(4, live.current.lorries.length) * (LORRY_W + 4);
      const device = r.width * window.devicePixelRatio;
      const cell = Math.max(1, Math.min(Math.floor(device / need), Math.round(5 * window.devicePixelRatio)));
      el.width = Math.ceil(device / cell);
      el.height = Math.ceil((r.height * window.devicePixelRatio) / cell);
      painter = new Painter(g, el.width, el.height);
      if (tags.current) {
        tags.current.style.paddingLeft = `${(LEAD / el.width) * 100}%`;
        // Below the lane markings, the road is as deep as the names need.
        roadH = 18 + Math.ceil(((tags.current.offsetHeight + 14) * window.devicePixelRatio) / cell);
      }
      last = 0;
      if (!raf) frame(performance.now());
    };

    function frame(now: number) {
      raf = 0;
      if (!painter) return;
      const want = live.current;
      const still = reduced();
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const toward = (v: number, target: number, ms: number) => {
        const next = v + (target - v) * Math.min(1, dt / ms);
        return still || Math.abs(target - next) < 0.004 ? target : next;
      };
      speed = toward(speed, want.speed, 350);
      night = toward(night, want.night ? 1 : 0, 900);
      const moved = still ? 0 : speed * dt * 0.034;
      dist += moved;
      if (want.gate) {
        lift = toward(lift, want.gate === "up" ? 1 : 0, 260);
        gateX = want.gate === "up" ? gateX + moved : 0;
      } else {
        lift = gateX = 0;
      }

      let changing = false;
      loads.length = Math.min(loads.length, want.lorries.length);
      want.lorries.forEach(({ cargo }, n) => {
        const l = (loads[n] ??= { from: cargo, to: cargo, p: 1, at: -Infinity });
        if (l.to !== cargo) Object.assign(l, { from: l.to, to: cargo, at: now });
        l.p = still ? 1 : Math.min(1, (now - l.at) / DISSOLVE_MS);
        if (l.p < 1 || cargo === "!") changing = true;
      });

      painter.scene({ loads, dist, time: still ? 0 : now, night, roadH, gate: want.gate ? { lift, x: gateX } : null });
      painter.flush();
      const settled = speed === want.speed && night === (want.night ? 1 : 0) && (!want.gate || lift === (want.gate === "up" ? 1 : 0));
      if (!still && (changing || speed !== 0 || !settled || night > 0)) schedule();
      else last = 0;
    }
    wake.current = schedule;

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      last = 0;
      schedule();
    });
    io.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return (
    <div className="road">
      <canvas ref={canvas} aria-hidden="true" />
      <ul className="tags" ref={tags} aria-label={props.label} style={{ gridTemplateColumns: `repeat(${props.lorries.length}, 1fr)` }}>
        {props.lorries.map((l) => (
          <li key={l.name}>
            <b>{l.name}</b>
            <span>{l.cargo === "!" ? "failed" : `version ${l.cargo}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One parked lorry, for the fleet list. */
export function LorryPicture({ cargo }: { cargo: Cargo }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const p = new Painter(el.getContext("2d")!, el.width, el.height);
    p.lorry(2, 1, { from: cargo, to: cargo, p: 1 });
    p.flush();
  }, [cargo]);
  return <canvas className="lorry" ref={canvas} width={LORRY_W + 4} height={LORRY_H + 4} aria-hidden="true" />;
}
