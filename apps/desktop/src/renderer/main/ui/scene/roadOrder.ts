/**
 * In which order the road view draws (docs/rendering.md). Pure, unit-tested.
 *
 * Layers first: what lies flat on the ground never covers what stands on it, and labels lie over
 * everything. Everything that stands, from a house to a feed bag, goes into one list, sorted far
 * to near by where it is in the picture as laid out, not by route distance: after a bend or a
 * turn, what comes later on the route can well be hidden behind a house that is nearer.
 *
 * A point-like object against a long house is decided along the line of sight: hidden if that
 * line meets the footprint first.
 */

/** Layers, from the bottom up. */
export const LAYERS = [
  'sky',
  'land',
  'road',
  'surface',
  'standing',
  'rider',
  'effect',
  'label',
  'hud',
] as const;
export type Layer = (typeof LAYERS)[number];

/** A footprint on the ground as seen from the camera: corners in order, x right, z ahead. */
export interface Footprint {
  x: readonly number[];
  z: readonly number[];
}

/** Nearest and farthest distance ahead (z) at which the line of sight x = slope·z crosses it. */
export function sightDepths(f: Footprint, slope: number): [number, number] | null {
  let near = Infinity;
  let far = -Infinity;
  const n = f.x.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d0 = f.x[i]! - slope * f.z[i]!;
    const d1 = f.x[j]! - slope * f.z[j]!;
    if (d0 > 0 === d1 > 0) continue;
    const t = d0 / (d0 - d1);
    const z = f.z[i]! + (f.z[j]! - f.z[i]!) * t;
    if (z < near) near = z;
    if (z > far) far = z;
  }
  return far > 0 ? [near, far] : null;
}

/** Leftmost and rightmost line of sight to a footprint (x per metre ahead). */
export function sightSpan(f: Footprint): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < f.x.length; i++) {
    const s = f.x[i]! / Math.max(0.6, f.z[i]!);
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return [lo, hi];
}

export interface OrderedBox {
  foot: Footprint;
  /** Middle depth; the order where two boxes do not overlap in the picture. */
  mid: number;
  /** The lines of sight it covers (x per metre ahead). */
  left: number;
  right: number;
  /** Place in the list of standing things, larger = farther = drawn earlier. */
  key: number;
}

/** < 0: a is in front of b, > 0: behind, 0: neither covers the other. */
export function compareBoxes(a: OrderedBox, b: OrderedBox): number {
  const lo = Math.max(a.left, b.left);
  const hi = Math.min(a.right, b.right);
  if (hi - lo < 1e-4) return 0;
  const m = (lo + hi) / 2;
  const da = sightDepths(a.foot, m);
  const db = sightDepths(b.foot, m);
  if (!da || !db) return 0;
  return da[0] - db[0];
}

/** How many of the nearest boxes are put in order pair by pair (the rest: by depth). */
const EXACT = 110;

/**
 * Sorts boxes far to near so that none is drawn before one it covers, and gives them falling
 * keys. By depth where nothing overlaps; a ring of boxes covering each other (which houses do
 * not form) falls back to depth.
 */
export function orderBoxes<T extends OrderedBox>(boxes: T[]): T[] {
  boxes.sort((a, b) => b.mid - a.mid);
  const from = Math.max(0, boxes.length - EXACT);
  const near = boxes.slice(from);
  const n = near.length;
  // Depth-first: before a box is drawn, everything behind it is.
  const state = new Uint8Array(n);
  const out: T[] = [];
  const visit = (i: number): void => {
    if (state[i] !== 0) return;
    state[i] = 1;
    for (let j = 0; j < n; j++)
      if (state[j] === 0 && compareBoxes(near[j]!, near[i]!) > 0) visit(j);
    state[i] = 2;
    out.push(near[i]!);
  };
  for (let i = 0; i < n; i++) visit(i);
  for (let i = 0; i < n; i++) boxes[from + i] = out[i]!;
  // Falling keys, as near to the depth as the order allows.
  let key = Infinity;
  for (const b of boxes) {
    key = Math.min(key - 1e-3, b.mid);
    b.key = key;
  }
  return boxes;
}

/** Columns of the picture the boxes are sorted into, so that a small thing meets only a few. */
const COLUMNS = 48;

/** The ordered boxes of a frame, asked for many small things. */
export class SightLines {
  private boxes: readonly OrderedBox[] = [];
  private readonly columns: OrderedBox[][] = Array.from({ length: COLUMNS }, () => []);
  private half = 1;

  /** `half`: slope of the line of sight at the edge of the picture. */
  set(boxes: readonly OrderedBox[], half: number): void {
    this.boxes = boxes;
    this.half = half;
    for (const c of this.columns) c.length = 0;
    for (const b of boxes)
      for (let i = this.column(b.left); i <= this.column(b.right); i++) this.columns[i]!.push(b);
  }

  private column(slope: number): number {
    const i = Math.floor(((slope / this.half + 1) / 2) * COLUMNS);
    return i < 0 ? 0 : i >= COLUMNS ? COLUMNS - 1 : i;
  }

  /**
   * Where a small thing at depth z on the line of sight with this slope goes among the boxes: by
   * its depth, but before every box that stands in front of it and after every box behind it.
   * `covers` hears of those in front.
   */
  keyAt(slope: number, z: number, covers?: (box: OrderedBox, nearZ: number) => void): number {
    if (this.boxes.length === 0) return z;
    let above = -Infinity;
    let below = Infinity;
    for (const b of this.columns[this.column(slope)]!) {
      if (slope <= b.left || slope >= b.right) continue;
      const d = sightDepths(b.foot, slope);
      if (!d) continue;
      if (d[0] < z) {
        if (b.key > above) above = b.key;
        covers?.(b, d[0]);
      } else if (b.key < below) below = b.key;
    }
    let key = z;
    if (key >= below) key = below - 1e-4;
    if (key <= above) key = above + 1e-4;
    return key;
  }
}

/** One thing that stands on the ground, ready to be drawn. */
export interface Standing {
  key: number;
  depth: number;
  draw: () => void;
}

/** Far to near; things at the same place by depth, then in the order they were added. */
export const sortStanding = (list: Standing[]): Standing[] =>
  list.sort((a, b) => b.key - a.key || b.depth - a.depth);

// ─────────── labels ───────────

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Something with text or a signal on it that must not run into another. */
export interface Face extends Box {
  /** Lower wins. */
  priority: number;
  depth: number;
  /** 0 … 1, by declutter: how much of it shows. */
  alpha: number;
}

/** Free space between two boxes (px); negative: they overlap. */
export const gapBetween = (a: Box, b: Box): number =>
  Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);

/** Over this many px of closing distance a face gives way. */
export const GIVE_WAY_PX = 6;

/**
 * Lets faces give way to each other: by priority, then the nearer one; everything gives way to
 * `keepOut`. A face fades with the space left, not with time, so the same picture always comes
 * out the same and none pops. Faces that have given way take no space from others.
 */
export function declutter(faces: Face[], keepOut: readonly Box[] = []): void {
  const order = [...faces].sort((a, b) => a.priority - b.priority || a.depth - b.depth);
  const kept: Face[] = [];
  for (const f of order) {
    let a = f.alpha;
    for (const k of keepOut) a = Math.min(a, clamp01(gapBetween(f, k) / GIVE_WAY_PX));
    for (const k of kept) {
      if (a <= 0) break;
      const free = clamp01(gapBetween(f, k) / GIVE_WAY_PX);
      if (free < 1) a = Math.min(a, 1 - k.alpha * (1 - free));
    }
    // Hardly there is not worth the clutter.
    f.alpha = a < 0.12 ? 0 : a;
    if (f.alpha > 0) kept.push(f);
  }
}

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 0 below `from`, 1 above `to`, linear between (also with `from` above `to`). */
export const ramp = (v: number, from: number, to: number): number =>
  clamp01((v - from) / (to - from));

/**
 * How large a sign is drawn (px of its text or lamp): as large as it is, and further out up to
 * `most` times larger so that it can be read sooner, but no larger than `readable` by that.
 */
export const legible = (truePx: number, readable: number, most = 2.2): number =>
  Math.max(truePx, Math.min(readable, truePx * most));
