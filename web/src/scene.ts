/**
 * The Convoy illustration: lorries on a road, painted pixel by pixel with an
 * 8x8 ordered dither. Pure drawing, no clock and no DOM state, so the page, the
 * small fleet pictures and the explainer video all share it.
 */

export type Cargo = "1" | "2" | "3" | "!";

export interface Load {
  from: Cargo;
  to: Cargo;
  /** How far the new load has dissolved over the old one, 0..1. */
  p: number;
  /** Shift in scene pixels, for lorries that drive in or fall behind. */
  dx?: number;
}

export interface Scene {
  loads: Load[];
  /** Distance driven, in scene pixels. Everything that scrolls follows it. */
  dist: number;
  /** Milliseconds, for smoke and stars. */
  time: number;
  /** 0 is midday, 1 is midnight. */
  night: number;
  /** A checkpoint barrier. `lift` runs 0 (down) to 1 (up); `x` is its drift from the front lorry. */
  gate?: { lift: number; x: number } | null;
  /** Height of the road, when names need room on it. */
  roadH?: number;
  /** Share of the sky, from the top, to keep clear for words. */
  clear?: number;
}

/** Room kept free in front of the first lorry. */
export const LEAD = 22;
export const LORRY_W = 62;
export const LORRY_H = 34;

const PALETTE = {
  field: "oklch(0.4 0.09 158)",
  skyLow: "oklch(0.52 0.105 152)",
  glow: "oklch(0.68 0.12 135)",
  hillFar: "oklch(0.44 0.085 158)",
  hill: "oklch(0.33 0.075 160)",
  deep: "oklch(0.25 0.055 163)",
  black: "oklch(0.17 0.035 165)",
  road: "oklch(0.24 0.035 165)",
  roadLight: "oklch(0.31 0.035 165)",
  verge: "oklch(0.45 0.1 148)",
  paper: "oklch(0.97 0.01 120)",
  shade: "oklch(0.85 0.03 135)",
  glass: "oklch(0.36 0.05 200)",
  glassLight: "oklch(0.62 0.06 205)",
  yellow: "oklch(0.87 0.17 95)",
  yellowLow: "oklch(0.72 0.15 80)",
  blue: "oklch(0.8 0.1 230)",
  blueLow: "oklch(0.63 0.12 240)",
  violet: "oklch(0.8 0.09 310)",
  violetLow: "oklch(0.64 0.14 308)",
  red: "oklch(0.66 0.2 28)",
  redLow: "oklch(0.5 0.18 28)",
};
type Ink = keyof typeof PALETTE;

const LOAD: Record<Cargo, [Ink, Ink]> = {
  "1": ["yellow", "yellowLow"],
  "2": ["blue", "blueLow"],
  "3": ["violet", "violetLow"],
  "!": ["red", "redLow"],
};

/** 5x7 marks for the load. */
const GLYPH: Record<Cargo, string[]> = {
  "1": ["00100", "01100", "10100", "00100", "00100", "00100", "11111"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
};

/** Thresholds, 0..1. */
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
const bayer = (x: number, y: number) => BAYER[(y & 7) * 8 + (x & 7)];
const mod = (a: number, n: number) => ((a % n) + n) % n;
/** Repeatable 0..1 noise for scenery. */
const noise = (n: number) => mod(Math.sin(n * 127.1 + 11.7) * 43758.5453, 1);

let inks: Record<Ink, number> | null = null;
function loadInks(): Record<Ink, number> {
  if (inks) return inks;
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const out = {} as Record<Ink, number>;
  for (const k of Object.keys(PALETTE) as Ink[]) {
    g.fillStyle = PALETTE[k];
    g.fillRect(0, 0, 1, 1);
    const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
    out[k] = ((255 << 24) | (b << 16) | (gr << 8) | r) >>> 0;
  }
  return (inks = out);
}

export class Painter {
  private img: ImageData;
  private px: Uint32Array;
  private ink = loadInks();

  constructor(
    private g: CanvasRenderingContext2D,
    readonly W: number,
    readonly H: number,
  ) {
    this.img = g.createImageData(W, H);
    this.px = new Uint32Array(this.img.data.buffer);
  }

  flush() {
    this.g.putImageData(this.img, 0, 0);
  }

  private dot(x: number, y: number, c: Ink) {
    if (x >= 0 && y >= 0 && x < this.W && y < this.H) this.px[y * this.W + x] = this.ink[c];
  }

  /** Dithered dot: painted only where the threshold allows. */
  private mist(x: number, y: number, c: Ink, amount: number) {
    if (amount > bayer(x, y)) this.dot(x, y, c);
  }

  private box(x: number, y: number, w: number, h: number, c: Ink) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(x + i, y + j, c);
  }

  private disc(cx: number, cy: number, r: number, c: Ink, amount: (d: number) => number = () => 1) {
    const n = Math.ceil(r);
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        const d = Math.hypot(i, j);
        if (d <= r) this.mist(Math.round(cx) + i, Math.round(cy) + j, c, amount(d / r));
      }
  }

  scene(s: Scene) {
    const ground = this.H - (s.roadH ?? Math.max(30, Math.round(this.H * 0.27)));
    this.sky(s, ground);
    this.scenery(s, ground);
    this.road(s, ground);
    const base = ground + 9;
    if (s.gate) this.gate(LEAD - 6 + Math.round(s.gate.x), base, s.gate.lift);
    const slot = (this.W - LEAD) / s.loads.length;
    const at = s.loads.map((l, n) => Math.round(LEAD + slot * n + (slot - LORRY_W) / 2 + (l.dx ?? 0)));
    if (s.night > 0.45) for (const x of at) this.beam(x, base, (s.night - 0.45) / 0.55);
    s.loads.forEach((l, n) => {
      if (at[n] < this.W && at[n] > -LORRY_W - 40) this.lorry(at[n], base - LORRY_H, l, s.dist + n * 3, s.time);
    });
  }

  private sky(s: Scene, ground: number) {
    const { W } = this;
    const day = 1 - s.night;
    for (let y = 0; y < ground; y++) {
      const v = y / ground;
      const low = Math.max(0, (v - 0.12) / 0.88);
      for (let x = 0; x < W; x++) {
        const b = bayer(x, y);
        let c: Ink = "field";
        if (day * low * 1.25 > b) c = "skyLow";
        if (day * (low * low * 1.5 - 0.72) > b) c = "glow";
        if (s.night * low * 1.35 > b) c = "hill";
        if (s.night * (low * 1.7 - 0.6) > b) c = "deep";
        this.dot(x, y, c);
      }
    }
    // The sun sets behind the hills as the moon comes up.
    const sunX = W * 0.71;
    const clear = s.clear ?? 0.2;
    const sunY = ground * (clear + 0.32 + s.night * 1.1);
    if (sunY < ground + 30) {
      this.disc(sunX, sunY, 27, "glow", (d) => (1 - d) * 0.9);
      this.disc(sunX, sunY, 15, "paper", () => 1);
      for (let j = 3; j < 15; j++) for (let i = -15; i <= 15; i++) if (Math.hypot(i, j) <= 15) this.mist(Math.round(sunX) + i, Math.round(sunY) + j, "glow", (j / 15) * 0.55);
    }
    if (s.night > 0.3) {
      const my = ground * (clear + 0.85 - s.night * 0.72);
      const mx = W * 0.86;
      this.disc(mx, my, 20, "skyLow", (d) => (1 - d) * 0.6 * s.night);
      this.disc(mx, my, 9, "paper");
      this.disc(mx + 4, my - 2, 8, "hill");
      for (let n = 0; n < 34; n++) {
        const x = Math.floor(noise(n) * W);
        const y = Math.floor(noise(n + 50) * ground * 0.62);
        if (noise(n + 99) < (s.night - 0.3) * 1.4 && Math.sin(s.time / 400 + n * 2) > -0.7) this.dot(x, y, "paper");
      }
    }
    // Clouds, slow enough to feel far away.
    for (let n = 0; n < 4; n++) {
      const span = W + 90;
      const x = Math.round(mod(noise(n + 7) * span + s.dist * 0.05 + (n * span) / 4, span) - 45);
      const y = Math.max(10, Math.round(ground * (clear + noise(n + 20) * 0.26)));
      const w = 26 + Math.round(noise(n + 30) * 18);
      for (let j = -6; j <= 4; j++)
        for (let i = 0; i < w; i++) {
          const top = -2 - 4 * Math.abs(Math.sin((i / w) * Math.PI * 2.2)) * Math.sin((i / w) * Math.PI);
          if (j < top || (j > 1 && (i < 3 || i > w - 4))) continue;
          this.mist(x + i, y + j, day > 0.5 ? "shade" : "skyLow", (0.62 - (j + 6) * 0.055) * (0.45 + day * 0.4));
        }
    }
  }

  private scenery(s: Scene, ground: number) {
    const { W } = this;
    const dark = s.night > 0.6;
    for (let x = 0; x < W; x++) {
      const far = x - s.dist * 0.08;
      const near = x - s.dist * 0.2;
      const a = Math.round(ground - 15 - 6 * Math.sin(far / 43) - 3 * Math.sin(far / 17 + 1));
      const b = Math.round(ground - 8 - 4 * Math.sin(near / 29 + 2) - 2 * Math.sin(near / 11));
      for (let y = a; y < ground; y++) {
        this.dot(x, y, dark ? "deep" : "hillFar");
        this.mist(x, y, dark ? "black" : "hill", ((y - a) / 22) * 0.9);
      }
      for (let y = b; y < ground; y++) {
        this.dot(x, y, dark ? "black" : "hill");
        this.mist(x, y, dark ? "deep" : "deep", ((y - b) / 14) * 0.7);
      }
    }
    // Roadside things repeat along the route, each cell picking what grows there.
    const cell = 46;
    const shift = s.dist * 0.45;
    const first = Math.floor(-shift / cell) - 1;
    for (let n = first; n < first + W / cell + 3; n++) {
      const x = Math.round(n * cell + shift + noise(n) * 22);
      const kind = noise(n + 300);
      if (kind < 0.5) this.palm(x, ground, 19 + Math.round(noise(n + 60) * 9), n, dark ? "black" : "hill");
      else if (kind < 0.76) this.house(x, ground, dark);
      else this.bush(x, ground);
    }
  }

  private palm(x: number, ground: number, h: number, n: number, c: Ink) {
    const lean = noise(n + 5) > 0.5 ? 1 : -1;
    let tx = x;
    for (let j = 0; j < h; j++) {
      tx = x + Math.round(lean * (j / h) ** 2 * 4);
      this.dot(tx, ground - j, c);
      if (j < h * 0.4) this.dot(tx + 1, ground - j, c);
    }
    const ty = ground - h;
    for (const [dx, drop] of [[-1, 0.5], [1, 0.5], [-0.8, 0.12], [0.8, 0.12], [-0.45, -0.1], [0.45, -0.1]])
      for (let i = 0; i < 9; i++) {
        const px = tx + Math.round(dx * i);
        const py = ty - Math.round(Math.sin((i / 9) * 2) * 2.4) + Math.round(drop * i);
        this.dot(px, py, c);
        if (i > 1) this.dot(px, py + 1, i % 2 ? c : "deep");
      }
  }

  private house(x: number, ground: number, dark: boolean) {
    this.box(x, ground - 9, 16, 9, "deep");
    for (let i = -2; i < 18; i++) for (let j = 0; j < 4; j++) if (i >= -2 + j && i < 18 - j) this.dot(x + i, ground - 9 - j, "black");
    this.box(x + 3, ground - 6, 3, 3, dark ? "yellow" : "hillFar");
    this.box(x + 10, ground - 6, 3, 6, "black");
  }

  private bush(x: number, ground: number) {
    this.disc(x, ground - 2, 5, "black");
    this.disc(x + 7, ground - 1, 4, "black");
    this.disc(x + 1, ground - 3, 3, "hill", () => 0.5);
  }

  private road(s: Scene, ground: number) {
    const { W, H } = this;
    for (let x = 0; x < W; x++) {
      const roll = x - Math.floor(s.dist);
      const tuft = noise(Math.floor(roll / 2)) > 0.72 ? 1 : 0;
      this.dot(x, ground - 1 - tuft, s.night > 0.6 ? "hill" : "verge");
      this.dot(x, ground - 1, s.night > 0.6 ? "hill" : "verge");
      this.dot(x, ground, "hill");
      for (let y = ground + 1; y < H; y++) {
        const v = (y - ground) / (H - ground);
        this.dot(x, y, "road");
        this.mist(x, y, "roadLight", (1 - v) * 0.45 * (1 - s.night * 0.7));
        if (noise(roll * 7 + y * 131) > 0.988) this.dot(x, y, "roadLight");
      }
      if (mod(roll, 26) < 14) for (let k = 0; k < 2; k++) this.dot(x, ground + 13 + k, k ? "shade" : "paper");
    }
  }

  private beam(x: number, base: number, amount: number) {
    for (let i = 0; i < 34; i++) for (let j = -Math.round(i * 0.12) - 1; j < 4 + i * 0.2; j++) this.mist(x - i, base - 11 + j, "yellow", (1 - i / 34) * 0.55 * amount);
  }

  private gate(x: number, base: number, lift: number) {
    const open = lift > 0.6;
    this.box(x - 2, base - 2, 9, 3, "black");
    this.box(x, base - 25, 5, 24, "paper");
    this.box(x + 3, base - 25, 2, 24, "shade");
    this.box(x - 1, base - 34, 7, 10, "black");
    this.box(x + 1, base - 32, 3, 3, open ? "deep" : "red");
    this.box(x + 1, base - 28, 3, 3, open ? "skyLow" : "deep");
    if (open) this.box(x + 1, base - 28, 3, 3, "glow");
    const angle = (lift * 78 * Math.PI) / 180;
    for (let i = -5; i < 30; i++)
      for (let t = 0; t < 3; t++) {
        const px = Math.round(x + 2 - Math.cos(angle) * i + Math.sin(angle) * t);
        const py = Math.round(base - 18 - Math.sin(angle) * i + Math.cos(angle) * t);
        this.dot(px, py, i < 0 ? "black" : mod(Math.floor(i / 5), 2) ? "paper" : "red");
      }
    this.box(x + 1, base - 18, 3, 3, "black");
  }

  /** One lorry, facing left. `y` is its top; it stands LORRY_H tall. */
  lorry(x: number, y: number, load: Load, dist = 0, time = 0) {
    const bob = mod(Math.floor(dist / 7), 5) === 0 && dist !== 0 ? 1 : 0;
    const base = y + LORRY_H;
    for (let i = -1; i < LORRY_W + 2; i++) for (let j = 0; j < 4; j++) this.mist(x + i, base - 1 + j, "black", 0.95 - j * 0.24);
    const t = y - bob;

    // Load: a ribbed container with a frame, castings and a painted panel.
    this.crate(x + 19, t, load.from, () => true);
    if (load.p > 0 && load.from !== load.to) this.crate(x + 19, t, load.to, (u, b) => load.p * 2 - u > b);

    // Chassis, fuel tank, mudflap and tail light.
    this.box(x + 4, t + 25, 57, 3, "black");
    this.box(x + 26, t + 27, 9, 4, "shade");
    this.box(x + 26, t + 30, 9, 1, "black");
    this.box(x + 60, t + 26, 1, 5, "black");
    this.box(x + 60, t + 24, 2, 2, "red");

    // Exhaust stack.
    this.box(x + 16, t + 3, 2, 21, "shade");
    this.box(x + 16, t + 3, 1, 21, "paper");
    this.box(x + 16, t + 9, 2, 5, "black");

    // Cab.
    for (let j = 0; j < 20; j++) {
      const slope = j < 9 ? Math.max(0, 4 - Math.floor(j / 2)) : 0;
      this.box(x + 1 + slope, t + 7 + j, 15 - slope, 1, "paper");
    }
    for (let j = 8; j < 20; j++) for (let i = 9; i < 15; i++) this.mist(x + 1 + i, t + 7 + j, "shade", (i - 7) / 9);
    this.box(x + 5, t + 6, 11, 1, "black"); // roof line
    this.box(x + 2, t + 8, 5, 1, "black"); // visor
    for (let j = 0; j < 6; j++) {
      const slope = Math.max(0, 3 - Math.floor(j / 2));
      this.box(x + 2 + slope, t + 9 + j, 12 - slope, 1, "glass");
    }
    this.box(x + 6, t + 9, 1, 6, "paper"); // pillar
    this.box(x + 8, t + 10, 2, 1, "glassLight");
    this.box(x + 8, t + 11, 1, 2, "glassLight");
    this.box(x + 10, t + 11, 3, 4, "black"); // driver
    this.box(x + 11, t + 10, 1, 1, "black");
    this.box(x + 7, t + 16, 1, 9, "shade"); // door
    this.box(x + 11, t + 18, 3, 1, "black"); // handle
    this.box(x + 1, t + 20, 15, 2, "skyLow"); // painted stripe
    this.box(x + 1, t + 17, 2, 2, "yellow"); // headlight
    this.box(x - 1, t + 11, 1, 5, "black"); // mirror
    this.box(x, t + 11, 1, 1, "black");
    this.box(x, t + 25, 6, 3, "black"); // bumper
    this.box(x, t + 25, 6, 1, "shade");

    for (const w of [9, 24, 47, 56]) this.wheel(x + w, base - 5, dist);

    if (load.to === "!" && load.p >= 0.5)
      for (let q = 0; q < 46; q++) {
        const life = mod(time / 16 + q * 41, 100) / 100;
        const sx = x + 8 + Math.sin(q * 9 + life * 5) * (2 + life * 9) + life * 7;
        const sy = t + 9 - life * 24;
        const r = 1 + Math.round(life * 2.4);
        for (let j = 0; j < r; j++) for (let i = 0; i < r; i++) this.mist(Math.round(sx) + i, Math.round(sy) + j, "shade", 1.05 - life);
      }
  }

  private crate(x: number, y: number, cargo: Cargo, keep: (u: number, threshold: number) => boolean) {
    const [hi, lo] = LOAD[cargo];
    const w = 43;
    const h = 25;
    const mark = GLYPH[cargo];
    const mx = x + 17;
    const my = y + 5;
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const b = bayer(x + i, y + j);
        if (!keep(i / w, b)) continue;
        const v = j / h;
        let c: Ink = v * v * 0.75 > b ? lo : hi;
        const rib = i % 4 === 2 && j > 2 && j < h - 3;
        if (rib) c = lo;
        if (j < 1 || j >= h - 1 || i < 1 || i >= w - 1) c = "black";
        else if (j === 1 || i === 1) c = hi;
        else if (j === h - 2 || i === w - 2) c = lo;
        // Plain panel behind the version mark.
        const gx = x + i - mx;
        const gy = y + j - my;
        if (gx >= -3 && gx < 13 && gy >= -2 && gy < 16) {
          c = gx === -3 || gx === 12 || gy === -2 || gy === 15 ? lo : hi;
          if (gx >= 0 && gx < 10 && gy >= 0 && gy < 14 && mark[gy >> 1][gx >> 1] === "1") c = "black";
        }
        const corner = (i < 3 || i >= w - 3) && (j < 3 || j >= h - 3);
        if (corner) c = "black";
        this.dot(x + i, y + j, c);
      }
  }

  private wheel(cx: number, cy: number, dist: number) {
    this.disc(cx, cy, 5, "black");
    this.disc(cx, cy, 2.6, "shade");
    this.dot(cx, cy, "black");
    const a = -dist / 5;
    this.dot(cx + Math.round(Math.cos(a) * 2), cy + Math.round(Math.sin(a) * 2), "black");
    this.dot(cx - Math.round(Math.cos(a) * 2), cy - Math.round(Math.sin(a) * 2), "black");
  }
}
