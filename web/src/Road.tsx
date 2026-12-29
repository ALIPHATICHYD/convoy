import { useEffect, useRef } from "react";

export type Cargo = "1" | "2" | "3" | "!";

export interface Lorry {
  name: string;
  cargo: Cargo;
}

/** 8x8 ordered-dither thresholds, 0..1. */
const BAYER = (() => {
  let m = [[0]];
  for (let n = 1; n < 8; n *= 2) {
    const next = Array.from({ length: n * 2 }, () => new Array<number>(n * 2).fill(0));
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const v = m[y][x] * 4;
        next[y][x] = v;
        next[y][x + n] = v + 2;
        next[y + n][x] = v + 3;
        next[y + n][x + n] = v + 1;
      }
    m = next;
  }
  return m.flat().map((v) => (v + 0.5) / 64);
})();

/** 3x5 pixel glyphs for the mark on each load. */
const GLYPH: Record<Cargo, string> = {
  "1": "010110010010111",
  "2": "111001111100111",
  "3": "111001111001111",
  "!": "010010010000010",
};

const COLOURS = {
  field: "oklch(0.4 0.09 158)",
  sky: "oklch(0.5 0.1 156)",
  hill: "oklch(0.33 0.075 160)",
  road: "oklch(0.24 0.04 162)",
  paper: "oklch(0.97 0.01 120)",
  ink: "oklch(0.2 0.035 162)",
  yellow: "oklch(0.87 0.17 95)",
  yellowLow: "oklch(0.74 0.15 82)",
  blue: "oklch(0.8 0.1 230)",
  blueLow: "oklch(0.65 0.12 238)",
  violet: "oklch(0.8 0.09 310)",
  violetLow: "oklch(0.66 0.13 308)",
  red: "oklch(0.66 0.2 28)",
  redLow: "oklch(0.52 0.19 28)",
};
type Colour = keyof typeof COLOURS;

const LOAD: Record<Cargo, [Colour, Colour]> = {
  "1": ["yellow", "yellowLow"],
  "2": ["blue", "blueLow"],
  "3": ["violet", "violetLow"],
  "!": ["red", "redLow"],
};

function toRgba(): Record<Colour, number> {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const out = {} as Record<Colour, number>;
  for (const k of Object.keys(COLOURS) as Colour[]) {
    g.fillStyle = COLOURS[k];
    g.fillRect(0, 0, 1, 1);
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
    out[k] = (255 << 24) | (b << 16) | (gr << 8) | r;
  }
  return out;
}

const DISSOLVE_MS = 900;

/**
 * The convoy: one lorry per contract, drawn pixel by pixel with ordered
 * dithering. The number on each load is the version that contract runs. When a
 * version changes, the new load dissolves over the old one.
 */
export function Road({ lorries, moving }: { lorries: Lorry[]; moving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ lorries, moving });
  live.current = { lorries, moving };
  const wake = useRef<() => void>(() => {});

  useEffect(() => wake.current(), [lorries, moving]);

  useEffect(() => {
    const el = canvas.current!;
    const g = el.getContext("2d")!;
    const rgba = toRgba();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let W = 0;
    let H = 0;
    let img: ImageData;
    let px: Uint32Array;
    let raf = 0;
    let last = 0;
    let dist = 0;
    let speed = live.current.moving ? 1 : 0;
    let visible = true;
    const loads: { from: Cargo; to: Cargo; at: number }[] = [];

    const resize = () => {
      const r = el.getBoundingClientRect();
      const cell = r.width < 700 ? 2 : 3;
      W = Math.max(1, Math.ceil(r.width / cell));
      H = Math.max(1, Math.ceil(r.height / cell));
      el.width = W;
      el.height = H;
      img = g.createImageData(W, H);
      px = new Uint32Array(img.data.buffer);
      schedule();
    };

    const rect = (x: number, y: number, w: number, h: number, a: Colour, b: Colour = a, t: (u: number, v: number) => number = () => 0) => {
      const x0 = Math.round(x);
      const y0 = Math.round(y);
      const x1 = Math.round(x + w);
      const y1 = Math.round(y + h);
      for (let j = Math.max(0, y0); j < Math.min(H, y1); j++)
        for (let i = Math.max(0, x0); i < Math.min(W, x1); i++) {
          const mix = t((i - x0) / (x1 - x0), (j - y0) / (y1 - y0));
          px[j * W + i] = rgba[mix > BAYER[(j & 7) * 8 + (i & 7)] ? b : a];
        }
    };

    const wheel = (cx: number, cy: number, r: number) => {
      for (let j = -Math.ceil(r); j <= r; j++)
        for (let i = -Math.ceil(r); i <= r; i++) {
          const d = Math.hypot(i, j);
          const x = Math.round(cx + i);
          const y = Math.round(cy + j);
          if (d <= r && x >= 0 && y >= 0 && x < W && y < H) px[y * W + x] = rgba[d < r * 0.4 ? "paper" : "ink"];
        }
    };

    const draw = (now: number) => {
      const { lorries: rows, moving: go } = live.current;
      const reduce = still.matches;
      const dt = Math.min(64, now - last || 16);
      last = now;
      speed += ((go ? 1 : 0) - speed) * Math.min(1, dt / 350);
      if (!go && speed < 0.01) speed = 0;
      if (!reduce) dist += speed * dt * 0.03;

      const ground = Math.round(H * 0.8);
      rect(0, 0, W, ground, "field", "sky", (_, v) => v * v * 0.95);
      for (let i = 0; i < W; i++) {
        const far = i - dist * 0.12;
        const top = ground - H * (0.14 + 0.07 * Math.sin(far / 47) + 0.04 * Math.sin(far / 19 + 2));
        for (let j = Math.max(0, Math.round(top)); j < ground; j++) {
          const depth = (j - top) / (ground - top + 1);
          if (0.45 + depth * 0.6 > BAYER[(j & 7) * 8 + (i & 7)]) px[j * W + i] = rgba.hill;
        }
      }
      rect(0, ground, W, H - ground, "road");
      const dash = Math.max(12, Math.round(W / 22));
      const lane = ground + Math.round((H - ground) * 0.62);
      for (let i = 0; i < W; i++) if ((((i - Math.floor(dist)) % (dash * 2)) + dash * 2) % (dash * 2) < dash) for (let k = 0; k < 2; k++) if (lane + k < H) px[(lane + k) * W + i] = rgba.paper;

      let busy = false;
      const slot = W / rows.length;
      const k = Math.min((slot * 0.86) / 46, (H * 0.6) / 24);
      rows.forEach((row, n) => {
        const s = (loads[n] ??= { from: row.cargo, to: row.cargo, at: -Infinity });
        if (s.to !== row.cargo) {
          s.from = s.to;
          s.to = row.cargo;
          s.at = now;
        }
        const p = reduce ? 1 : Math.min(1, (now - s.at) / DISSOLVE_MS);
        if (p < 1) busy = true;
        const bob = !reduce && speed > 0.2 && Math.floor(dist / 5 + n * 1.7) % 4 === 0 ? 1 : 0;
        const x = slot * n + (slot - 46 * k) / 2;
        const base = ground + (H - ground) * 0.34;
        const y = base - 24 * k - bob;
        // cab, leading on the left
        rect(x, y + 8 * k, 10 * k, 12 * k, "paper");
        rect(x + 1.5 * k, y + 10 * k, 5 * k, 5 * k, "ink");
        rect(x, y + 18 * k, 10 * k, 2 * k, "ink");
        // chassis
        rect(x + 9 * k, y + 19 * k, 37 * k, 2 * k, "ink");
        // load
        const paint = (c: Cargo, keep: (u: number, b: number) => boolean) => {
          const [hi, lo] = LOAD[c];
          const bx = Math.round(x + 12 * k);
          const by = Math.round(y + 1 * k);
          const bw = Math.round(34 * k);
          const bh = Math.round(18 * k);
          const cell = Math.max(1, Math.round((bh * 0.62) / 5));
          const gx = bx + Math.round((bw - 3 * cell) / 2);
          const gy = by + Math.round((bh - 5 * cell) / 2);
          for (let j = Math.max(0, by); j < by + bh && j < H; j++)
            for (let i = Math.max(0, bx); i < bx + bw && i < W; i++) {
              const b = BAYER[(j & 7) * 8 + (i & 7)];
              const u = (i - bx) / bw;
              if (!keep(u, b)) continue;
              const v = (j - by) / bh;
              let col: Colour = v * v * 0.9 > b ? lo : hi;
              const cx = Math.floor((i - gx) / cell);
              const cy = Math.floor((j - gy) / cell);
              if (cx >= 0 && cx < 3 && cy >= 0 && cy < 5 && GLYPH[c][cy * 3 + cx] === "1") col = "ink";
              px[j * W + i] = rgba[col];
            }
        };
        paint(s.from, () => true);
        if (s.from !== s.to) paint(s.to, (u, b) => p * 2 - u > b);
        for (const w of [5, 19, 36, 42]) wheel(x + w * k, y + 21.5 * k, 2.6 * k);
        // a failed contract smokes
        if (s.to === "!" && p >= 0.5) {
          if (!reduce) busy = true;
          for (let q = 0; q < 26; q++) {
            const life = ((reduce ? q * 40 : now / 14) + q * 37) % 100;
            const sx = Math.round(x + 5 * k + Math.sin(q * 9 + life / 16) * (2 + life / 22) * k);
            const sy = Math.round(y + 8 * k - (life / 100) * 15 * k);
            if (sx > 0 && sy > 0 && sx < W - 1 && sy < H - 1 && life < 92) {
              px[sy * W + sx] = rgba.paper;
              if (life < 60) px[sy * W + sx + 1] = rgba.paper;
            }
          }
        }
      });
      loads.length = rows.length;
      g.putImageData(img, 0, 0);
      raf = 0;
      if (visible && !reduce && (busy || go || speed > 0)) schedule();
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    wake.current = schedule;

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) schedule();
    });
    io.observe(el);
    resize();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  return (
    <div className="road">
      <ul className="tags" aria-label="Contracts in this example" style={{ gridTemplateColumns: `repeat(${lorries.length}, 1fr)` }}>
        {lorries.map((l) => (
          <li key={l.name}>
            <b>{l.name}</b>
            <span>{l.cargo === "!" ? "failed" : `version ${l.cargo}`}</span>
          </li>
        ))}
      </ul>
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  );
}
