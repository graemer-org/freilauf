/**
 * How the details along the road look (docs/rendering.md): sights as simple solids, a car,
 * things at the roadside, animals and birds. Flat shapes of one or two tones, no outlines and no
 * textures, like the rest of the scene; nothing here knows where on the road it is.
 */
import type { SightKind } from '@freilauf/routes';
import type { Animal, PropKind } from './sceneLife';

const TAU = Math.PI * 2;

export type Point3 = readonly [number, number, number];

// ─────────── solids: sights and cars ───────────

/**
 * A solid stands on a footprint of `length` × `depth` metres: `at(a, b, up)` is a point of it,
 * `a` along the road from its near end, `b` away from the road, in the scene's own frame.
 */
export interface Solid {
  length: number;
  depth: number;
  /** Height of the tip (m), for a church: its size varies. */
  height?: number;
  at(a: number, b: number, up: number): Point3;
  /** The camera on the ground plane of the scene. */
  eye: { X: number; Z: number };
  fill(colour: string, pts: readonly Point3[]): void;
  /** Metres wide. */
  line(colour: string, width: number, pts: readonly Point3[]): void;
}

/** Whether the wall from p to q is seen from its outer side; `mid` is inside. */
function faces(o: Solid, p: Point3, q: Point3, mid: Point3): boolean {
  const wx = q[0] - p[0];
  const wz = q[2] - p[2];
  const eye = wx * (o.eye.Z - p[2]) - wz * (o.eye.X - p[0]);
  const inner = wx * (mid[2] - p[2]) - wz * (mid[0] - p[0]);
  return eye > 0 !== inner > 0;
}

export interface Prism {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  y0?: number;
  y1: number;
  /** Narrower at the top by this much on every side (m). */
  taper?: number;
  roof?: { kind: 'point' | 'ridge'; h: number; colour: string; side: string };
  /** Seen from above. */
  top?: string;
  front: string;
  side: string;
}

/** An upright box with the walls that face the camera, and its roof. */
export function prism(o: Solid, p: Prism): void {
  const { a0, a1, b0, b1, y0 = 0, y1, taper: t = 0 } = p;
  const low = [
    [a0, b0],
    [a0, b1],
    [a1, b1],
    [a1, b0],
  ] as const;
  const high = [
    [a0 + t, b0 + t],
    [a0 + t, b1 - t],
    [a1 - t, b1 - t],
    [a1 - t, b0 + t],
  ] as const;
  const mid = o.at((a0 + a1) / 2, (b0 + b1) / 2, y0);
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    if (faces(o, o.at(low[i]![0], low[i]![1], y0), o.at(low[j]![0], low[j]![1], y0), mid))
      seen.push(i);
  }
  // The end walls (0: near, 2: far) after the long ones, as with houses.
  seen.sort((i, j) => (j % 2) - (i % 2));
  const tip = p.roof
    ? p.roof.kind === 'point'
      ? [o.at((a0 + a1) / 2, (b0 + b1) / 2, y1 + p.roof.h)]
      : [o.at(a0 + t, (b0 + b1) / 2, y1 + p.roof.h), o.at(a1 - t, (b0 + b1) / 2, y1 + p.roof.h)]
    : [];
  for (const i of seen) {
    const j = (i + 1) % 4;
    const end = i % 2 === 0;
    const u0 = o.at(high[i]![0], high[i]![1], y1);
    const u1 = o.at(high[j]![0], high[j]![1], y1);
    const wall = [o.at(low[i]![0], low[i]![1], y0), o.at(low[j]![0], low[j]![1], y0), u1, u0];
    if (p.roof?.kind === 'ridge' && end) wall.splice(3, 0, tip[i === 0 ? 0 : 1]!);
    o.fill(end ? p.front : p.side, wall);
    if (p.roof?.kind === 'point') o.fill(end ? p.roof.colour : p.roof.side, [u0, u1, tip[0]!]);
    else if (p.roof && !end)
      o.fill(p.roof.side, i === 1 ? [u0, u1, tip[1]!, tip[0]!] : [u0, u1, tip[0]!, tip[1]!]);
  }
  if (p.top)
    o.fill(
      p.top,
      high.map(([a, b]) => o.at(a, b, y1)),
    );
}

/** Several boxes of one body, the farther ones first. */
function prisms(o: Solid, list: readonly Prism[]): void {
  const away = (p: Prism): number => {
    const c = o.at((p.a0 + p.a1) / 2, (p.b0 + p.b1) / 2, 0);
    return Math.hypot(c[0] - o.eye.X, c[2] - o.eye.Z);
  };
  for (const p of [...list].sort((p, q) => away(q) - away(p))) prism(o, p);
}

/** A round tower: eight sides in two tones. */
function round(
  o: Solid,
  r0: number,
  r1: number,
  y0: number,
  y1: number,
  front: string,
  side: string,
): void {
  const ca = o.length / 2;
  const cb = o.depth / 2;
  const mid = o.at(ca, cb, 0);
  const on = (i: number, r: number, y: number): Point3 =>
    o.at(ca + Math.cos((i * TAU) / 8) * r, cb + Math.sin((i * TAU) / 8) * r, y);
  const seen = (i: number): boolean => faces(o, on(i, r0, y0), on(i + 1, r0, y0), mid);
  /** The sides i … j−1 as one shape, so that no seams show between them. */
  const wall = (i: number, j: number, colour: string): void => {
    const pts: Point3[] = [];
    for (let k = i; k <= j; k++) pts.push(on(k, r0, y0));
    for (let k = j; k >= i; k--) pts.push(on(k, r1, y1));
    o.fill(colour, pts);
  };
  let from = 0;
  while (from < 8 && !(seen(from) && !seen(from + 7))) from++;
  let to = from;
  while (to < from + 8 && seen(to)) to++;
  if (from === 8 || to === from) return;
  wall(from, to, side);
  // The three sides towards the near end, on top.
  for (const near of [3, 11]) {
    const i = Math.max(from, near);
    const j = Math.min(to, near + 3);
    if (j > i) wall(i, j, front);
  }
}

export interface SolidColours {
  wall: string;
  wallSide: string;
  roof: string;
  roofSide: string;
  rock: string;
  rockSide: string;
  wood: string;
  window: string;
}

/** Heights and widths (m) of a church on its footprint. */
export interface ChurchShape {
  /** Eaves and ridge of the nave. */
  nave: number;
  ridge: number;
  /** The tower: its width, where its walls end, and the tip of the spire. */
  width: number;
  tower: number;
  tip: number;
}

/**
 * How high a church is: the map gives the height of all of it or of the nave, or none at all, so
 * a low one gets the spire that makes it readable as a church.
 */
export const churchTip = (b: { lengthM: number; depthM: number; heightM: number }): number =>
  Math.min(
    60,
    Math.max(b.heightM, Math.min(24, 2.4 * b.heightM + 6, 1.7 * Math.max(b.lengthM, b.depthM))),
  );

export function churchShape(length: number, depth: number, tip: number): ChurchShape {
  const narrow = Math.min(length, depth);
  const nave = Math.min(14, tip * 0.3);
  return {
    nave,
    ridge: nave + Math.min(narrow * 0.55, tip * 0.22),
    width: Math.max(2.2, Math.min(7, narrow * 0.36, tip * 0.24)),
    tower: tip * 0.62,
    tip,
  };
}

/** Nave, apse, and a tower with a pointed spire at the near end. */
function church(o: Solid, c: SolidColours, near: boolean): void {
  // The nave runs along the longer side; the tower then stands towards the road.
  if (o.depth > o.length * 1.2) {
    church({ ...o, length: o.depth, depth: o.length, at: (a, b, up) => o.at(b, a, up) }, c, near);
    return;
  }
  const { length: L, depth: D } = o;
  const s = churchShape(L, D, o.height ?? 24);
  const wall = { front: c.wall, side: c.wallSide };
  const a0 = s.width * 0.5;
  const a1 = L * 0.87;
  const b0 = (D - s.width) / 2;
  const tower = (): void => {
    prism(o, {
      a0: 0,
      a1: s.width,
      b0,
      b1: b0 + s.width,
      y1: s.tower,
      roof: { kind: 'point', h: s.tip - s.tower, colour: c.roof, side: c.roofSide },
      ...wall,
    });
    const mid = s.width / 2;
    const w = s.width * 0.16;
    const up = s.tower - s.width * 0.75;
    // The bell openings, on the two sides that can show, and the cross.
    if (near)
      for (const on of [
        (t: number, y: number): Point3 => o.at(0, b0 + mid + t, y),
        (t: number, y: number): Point3 => o.at(mid + t, b0, y),
      ])
        if (faces(o, on(-1, 0), on(1, 0), o.at(mid, D / 2, 0))) arch(o, on, w, up, w * 3, c.window);
    o.line(c.wood, 0.14, [o.at(mid, D / 2, s.tip - 0.3), o.at(mid, D / 2, s.tip + 1.3)]);
    o.line(c.wood, 0.14, [
      o.at(mid - 0.4, D / 2 - 0.4, s.tip + 0.8),
      o.at(mid + 0.4, D / 2 + 0.4, s.tip + 0.8),
    ]);
  };
  const body = (): void => {
    prisms(o, [
      {
        a0: a1,
        a1: L,
        b0: D * 0.24,
        b1: D * 0.76,
        y1: s.nave * 0.85,
        roof: { kind: 'point', h: s.nave * 0.5, colour: c.roof, side: c.roofSide },
        ...wall,
      },
      {
        a0,
        a1,
        b0: 0,
        b1: D,
        y1: s.nave,
        roof: { kind: 'ridge', h: s.ridge - s.nave, colour: c.roof, side: c.roofSide },
        ...wall,
      },
    ]);
    const n = Math.max(1, Math.min(5, Math.floor((a1 - s.width * 1.2) / 3.6)));
    const on = (a: number) => (t: number, y: number) => o.at(a + t, 0, y);
    if (near && faces(o, o.at(0, 0, 0), o.at(L, 0, 0), o.at(L / 2, D / 2, 0)))
      for (let i = 0; i < n; i++) {
        const a = s.width * 1.2 + ((i + 0.5) * (a1 - s.width * 1.2)) / n;
        arch(o, on(a), 0.5, s.nave * 0.25, s.nave * 0.52, c.window);
      }
  };
  const away = (a: number): number => {
    const p = o.at(a, D / 2, 0);
    return Math.hypot(p[0] - o.eye.X, p[2] - o.eye.Z);
  };
  // From behind, the nave stands in front of the tower.
  const behind = away(s.width / 2) > away((a0 + a1) / 2) + 0.5;
  if (behind) tower();
  body();
  if (!behind) tower();
}

/** A window with a pointed top on a wall: `on(t, y)` is a point of the wall. */
function arch(
  o: Solid,
  on: (t: number, y: number) => Point3,
  half: number,
  y: number,
  h: number,
  colour: string,
): void {
  o.fill(colour, [
    on(-half, y),
    on(half, y),
    on(half, y + h * 0.75),
    on(0, y + h),
    on(-half, y + h * 0.75),
  ]);
}

/** A sight on its footprint. `turn`: how far its wheel or sails have turned. */
export function drawSight(
  o: Solid,
  kind: SightKind,
  c: SolidColours,
  near: boolean,
  turn: number,
): void {
  const { length: L, depth: D } = o;
  const stone = { front: c.rock, side: c.rockSide };
  const wall = { front: c.wall, side: c.wallSide };
  const ridge = (h: number) => ({ kind: 'ridge' as const, h, colour: c.roof, side: c.roofSide });
  const point = (h: number) => ({ kind: 'point' as const, h, colour: c.roof, side: c.roofSide });
  switch (kind) {
    case 'church':
    case 'chapel':
      church(o, c, near);
      return;
    case 'castle': {
      const t = 5.5;
      const tower = (a: number, b: number, y1: number): Prism => ({
        a0: a,
        a1: a + t,
        b0: b,
        b1: b + t,
        y1,
        roof: point(4),
        ...stone,
      });
      prisms(o, [
        tower(0, 0, 10),
        tower(0, D - t, 11),
        tower(L - t, 0, 11),
        tower(L - t, D - t, 10),
        { a0: 1.5, a1: L - 1.5, b0: 1.5, b1: D - 1.5, y1: 6.5, ...stone },
      ]);
      prism(o, {
        a0: L * 0.36,
        a1: L * 0.66,
        b0: D * 0.32,
        b1: D * 0.7,
        y0: 6.4,
        y1: 13,
        roof: ridge(4),
        ...wall,
      });
      return;
    }
    case 'ruin':
      prisms(o, [
        { a0: 0, a1: 4.5, b0: D - 5, b1: D, y1: 8, ...stone },
        { a0: 4.5, a1: L, b0: D - 1.2, b1: D, y1: 3.4, ...stone },
        { a0: 0, a1: 1.2, b0: 0, b1: D - 5, y1: 2.4, ...stone },
        { a0: 1.2, a1: 7, b0: 0, b1: 1.2, y1: 4.2, ...stone },
        { a0: 9.5, a1: 13, b0: 0, b1: 1.2, y1: 1.8, ...stone },
        { a0: L - 1.2, a1: L, b0: 2, b1: D - 1.2, y1: 5, ...stone },
      ]);
      return;
    case 'tower':
      prism(o, { a0: 1, a1: L - 1, b0: 1, b1: D - 1, y1: 15.5, taper: 0.5, ...stone });
      prism(o, { a0: 0.7, a1: L - 0.7, b0: 0.7, b1: D - 0.7, y0: 15.5, y1: 17.2, ...wall });
      prism(o, {
        a0: 0.9,
        a1: L - 0.9,
        b0: 0.9,
        b1: D - 0.9,
        y0: 17.2,
        y1: 17.4,
        roof: point(2.6),
        front: c.roof,
        side: c.roofSide,
      });
      return;
    case 'windmill': {
      round(o, 3.6, 2.4, 0, 10.5, c.wall, c.wallSide);
      prism(o, {
        a0: L / 2 - 2.5,
        a1: L / 2 + 2.5,
        b0: D / 2 - 2.4,
        b1: D / 2 + 2.4,
        y0: 10.4,
        y1: 11,
        roof: point(2.8),
        front: c.roof,
        side: c.roofSide,
      });
      // Four sails on the side the rider comes from.
      const a = L / 2 - 3.1;
      const hub = 11;
      const on = (w: number, r: number, off: number): Point3 =>
        o.at(
          a,
          D / 2 + Math.sin(w) * r + Math.cos(w) * off,
          hub + Math.cos(w) * r - Math.sin(w) * off,
        );
      for (let i = 0; i < 4; i++) {
        const w = turn + (i * TAU) / 4;
        o.fill(c.roofSide, [on(w, 1.4, 0), on(w, 7, 0), on(w, 7, 1.3), on(w, 1.4, 1.3)]);
        o.line(c.wood, 0.28, [on(w, 0, 0), on(w, 7.2, 0)]);
      }
      return;
    }
    case 'watermill': {
      prism(o, { a0: 0, a1: L, b0: 1.2, b1: D, y1: 5, roof: ridge(3.4), ...wall });
      if (near) windows(o, 1.2 + (D - 1.2) / 2, c.window, 2);
      // The wheel on the wall towards the road.
      const r = 2.3;
      const rim = (w: number, k = 1): Point3 =>
        o.at(L * 0.45 + Math.cos(w) * r * k, 0.7, 2.1 + Math.sin(w) * r * k);
      const ring = Array.from({ length: 17 }, (_, i) => rim((i * TAU) / 16));
      o.line(c.wood, 0.5, ring);
      for (let i = 0; i < 4; i++) {
        const w = turn + (i * TAU) / 8;
        o.line(c.wood, 0.22, [rim(w), rim(w + TAU / 2)]);
      }
      return;
    }
    case 'station':
      prism(o, { a0: 0, a1: L, b0: 3, b1: D, y1: 5.6, roof: ridge(2.8), ...wall });
      if (near) windows(o, 3 + (D - 3) / 2, c.window, 3);
      // The roof over the platform.
      for (const a of [1, L / 3, (2 * L) / 3, L - 1])
        o.line(c.wood, 0.2, [o.at(a, 0.5, 0), o.at(a, 0.5, 3.2)]);
      prism(o, { a0: 0, a1: L, b0: 0, b1: 3, y0: 3.2, y1: 3.6, front: c.roof, side: c.roofSide });
      return;
    default:
      prism(o, { a0: 0, a1: L, b0: 0, b1: D, y1: 6, roof: ridge(3), ...wall });
  }
}

/** Two floors of windows on the near end wall, about its middle. */
function windows(o: Solid, mid: number, colour: string, cols: number): void {
  if (!faces(o, o.at(0, 0, 0), o.at(0, o.depth, 0), o.at(o.length / 2, o.depth / 2, 0))) return;
  for (const y of [1.1, 3.6])
    for (let i = 0; i < cols; i++) {
      const b = mid + (i - (cols - 1) / 2) * 1.9;
      o.fill(colour, [
        o.at(0, b - 0.4, y),
        o.at(0, b + 0.4, y),
        o.at(0, b + 0.4, y + 1.1),
        o.at(0, b - 0.4, y + 1.1),
      ]);
    }
}

export interface CarColours {
  body: string;
  shade: string;
  roof: string;
  glass: string;
  tyre: string;
  lamp: string;
  tail: string;
}

/** A plain small car on a footprint of 4.2 × 1.76 m; `front`: it faces the near end. */
export function drawCar(o: Solid, c: CarColours, front: boolean, near: boolean): void {
  const { length: L, depth: D } = o;
  prism(o, {
    a0: 0,
    a1: L,
    b0: 0,
    b1: D,
    y0: 0.28,
    y1: 0.92,
    top: c.roof,
    front: c.body,
    side: c.shade,
  });
  // The cabin: glass all round under a roof.
  const [a0, a1] = front ? [1.35, L - 0.35] : [0.35, L - 1.35];
  prism(o, {
    a0,
    a1,
    b0: 0.1,
    b1: D - 0.1,
    y0: 0.92,
    y1: 1.42,
    taper: 0.22,
    top: c.body,
    front: c.glass,
    side: c.glass,
  });
  if (!near) return;
  const mid = o.at(L / 2, D / 2, 0);
  // Wheels on the side that shows.
  for (const [b, other] of [
    [0, D],
    [D, 0],
  ] as const) {
    if (!faces(o, o.at(0, b, 0), o.at(L, b, 0), mid)) continue;
    const out = b === 0 ? -0.02 : other + b + 0.02;
    for (const a of [0.8, L - 0.85])
      o.fill(
        c.tyre,
        Array.from({ length: 12 }, (_, i) =>
          o.at(a + Math.cos((i * TAU) / 12) * 0.32, out, 0.32 + Math.sin((i * TAU) / 12) * 0.32),
        ),
      );
  }
  if (!faces(o, o.at(0, 0, 0), o.at(0, D, 0), mid)) return;
  const plate = (b0: number, b1: number, y0: number, y1: number, colour: string): void =>
    o.fill(colour, [o.at(0, b0, y0), o.at(0, b1, y0), o.at(0, b1, y1), o.at(0, b0, y1)]);
  plate(0.02, D - 0.02, 0.2, 0.34, c.tyre);
  plate(0.12, 0.46, 0.58, 0.76, front ? c.lamp : c.tail);
  plate(D - 0.46, D - 0.12, 0.58, 0.76, front ? c.lamp : c.tail);
}

// ─────────── flat figures, `k` px per metre, standing at (x, y) ───────────

export interface PropColours {
  wood: string;
  post: string;
  rock: string;
  rockSide: string;
  roof: string;
  glass: string;
  water: string;
  sign: string;
  /** Red, green, blue of a light that is on. */
  glow: string | null;
}
/** How far the glow of a street lamp reaches (m). */
const LAMP_GLOW_M = 2.8;
/** Height above the ground (m), for what hides or fades it. */
export const PROP_HEIGHT: Record<PropKind, number> = {
  bench: 0.9,
  cross: 2.4,
  shrine: 2.3,
  bus_stop: 2.6,
  lamp: 5.4,
  fountain: 1.9,
  viewpoint: 1.6,
  summit: 4.6,
};

/** `side`: which side of the road it stands on; it looks towards the road. */
export function drawProp(
  ctx: CanvasRenderingContext2D,
  kind: PropKind,
  x: number,
  y: number,
  k: number,
  side: 1 | -1,
  c: PropColours,
): void {
  const thin = Math.max(1, 0.1 * k);
  const bar = (dx: number, up: number, w: number, h: number, colour: string): void => {
    ctx.fillStyle = colour;
    const pw = Math.max(1, w * k);
    const ph = Math.max(1, h * k);
    ctx.fillRect(x + dx * k - pw / 2, y - up * k - ph, pw, ph);
  };
  const poly = (colour: string, pts: readonly (readonly [number, number])[]): void => {
    ctx.beginPath();
    pts.forEach(([dx, up], i) =>
      i === 0 ? ctx.moveTo(x + dx * k, y - up * k) : ctx.lineTo(x + dx * k, y - up * k),
    );
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
  };
  switch (kind) {
    case 'bench':
      for (const dx of [-0.65, 0.65]) bar(dx, 0, 0.12, 0.45, c.post);
      bar(0, 0.42, 1.8, 0.1, c.wood);
      bar(0, 0.6, 1.8, 0.24, c.wood);
      return;
    case 'cross':
      poly(c.rockSide, [
        [-0.45, 0],
        [0.45, 0],
        [0.3, 0.5],
        [-0.3, 0.5],
      ]);
      bar(0, 0.5, 0.16, 1.9, c.wood);
      bar(0, 1.75, 0.95, 0.16, c.wood);
      return;
    case 'shrine':
      bar(0, 0, 0.55, 1.1, c.rockSide);
      bar(0, 1.1, 0.85, 0.75, c.rock);
      bar(0, 1.2, 0.45, 0.5, c.glass);
      poly(c.roof, [
        [-0.62, 1.82],
        [0.62, 1.82],
        [0, 2.3],
      ]);
      return;
    case 'bus_stop': {
      // A shelter open to the road, and the pole with its round sign.
      bar(0.35, 0.35, 2.2, 1.75, c.glass);
      for (const dx of [-0.75, 1.45]) bar(dx, 0, 0.09, 2.2, c.post);
      bar(0.35, 0.5, 1.7, 0.1, c.wood);
      bar(0.35, 2.15, 2.6, 0.14, c.post);
      bar(-1.45, 0, 0.09, 2.3, c.post);
      ctx.beginPath();
      ctx.arc(x - 1.45 * k, y - 2.35 * k, Math.max(1.2, 0.22 * k), 0, TAU);
      ctx.fillStyle = c.sign;
      ctx.fill();
      return;
    }
    case 'lamp': {
      const dir = -side;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 4.7 * k);
      ctx.quadraticCurveTo(x, y - 5.3 * k, x + dir * 0.6 * k, y - 5.3 * k);
      ctx.lineTo(x + dir * 1.1 * k, y - 5.25 * k);
      ctx.lineWidth = thin;
      ctx.strokeStyle = c.post;
      ctx.lineCap = 'butt';
      ctx.stroke();
      const hx = x + dir * 1.3 * k;
      const hy = y - 5.22 * k;
      if (c.glow) {
        // Far away it stays large enough to be seen as a light.
        const r = Math.max(6, LAMP_GLOW_M * k);
        const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, r);
        g.addColorStop(0, `rgba(${c.glow}, 0.75)`);
        g.addColorStop(0.18, `rgba(${c.glow}, 0.42)`);
        g.addColorStop(0.5, `rgba(${c.glow}, 0.14)`);
        g.addColorStop(1, `rgba(${c.glow}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(hx - r, hy - r, 2 * r, 2 * r);
      }
      ctx.fillStyle = c.glow ? c.sign : c.post;
      ctx.beginPath();
      ctx.ellipse(
        hx,
        hy,
        Math.max(c.glow ? 1.6 : 1, 0.36 * k),
        Math.max(c.glow ? 1.1 : 0.8, 0.14 * k),
        0,
        0,
        TAU,
      );
      ctx.fill();
      return;
    }
    case 'fountain':
      bar(0, 0.55, 0.3, 1.1, c.rockSide);
      ctx.beginPath();
      ctx.arc(x, y - 1.7 * k, Math.max(1, 0.2 * k), 0, TAU);
      ctx.fill();
      ctx.lineWidth = Math.max(0.75, 0.05 * k);
      ctx.strokeStyle = c.water;
      ctx.beginPath();
      for (const d of [-1, 1]) {
        ctx.moveTo(x + d * 0.12 * k, y - 1.5 * k);
        ctx.quadraticCurveTo(x + d * 0.75 * k, y - 1.55 * k, x + d * 0.85 * k, y - 0.62 * k);
      }
      ctx.stroke();
      poly(c.rock, [
        [-1.3, 0.62],
        [1.3, 0.62],
        [1.15, 0],
        [-1.15, 0],
      ]);
      ctx.fillStyle = c.water;
      ctx.beginPath();
      ctx.ellipse(x, y - 0.62 * k, 1.2 * k, Math.max(0.8, 0.12 * k), 0, 0, TAU);
      ctx.fill();
      return;
    case 'viewpoint':
      // A telescope on a post, looking away from the road.
      bar(0, 0, 0.5, 0.12, c.rockSide);
      bar(0, 0, 0.13, 1.3, c.post);
      poly(c.sign, [
        [-0.32 * side, 1.22],
        [0.4 * side, 1.34],
        [0.4 * side, 1.62],
        [-0.32 * side, 1.44],
      ]);
      return;
    case 'summit':
      poly(c.rockSide, [
        [-1.6, 0],
        [-0.9, 0.75],
        [-0.2, 1.05],
        [0.8, 0.8],
        [1.6, 0],
      ]);
      poly(c.rock, [
        [-1.6, 0],
        [-0.9, 0.75],
        [-0.2, 1.05],
        [0, 0],
      ]);
      bar(-0.1, 0.95, 0.2, 3.6, c.wood);
      bar(-0.1, 3.3, 1.7, 0.2, c.wood);
      return;
  }
}

export interface HideColours {
  sheep: string;
  hide: string;
  hideDark: string;
}

/** Height at the back (m). */
export const ANIMAL_HEIGHT = { cow: 1.45, sheep: 0.95, horse: 1.75 } as const;

/** A cow, a sheep or a horse from the side. */
export function drawAnimal(
  ctx: CanvasRenderingContext2D,
  a: Animal,
  x: number,
  y: number,
  k: number,
  c: HideColours,
): void {
  const s = k * (0.92 + (a.seed % 0.1) * 1.6);
  const dir = a.seed < 0.5 ? -1 : 1;
  const grazing = (a.seed * 7) % 1 < 0.6;
  const X = (m: number): number => x + dir * m * s;
  const Y = (m: number): number => y - m * s;
  const legs = (at: readonly number[], h: number, w: number, colour: string): void => {
    ctx.fillStyle = colour;
    const pw = Math.max(0.8, w * s);
    for (const m of at) ctx.fillRect(X(m) - pw / 2, Y(h), pw, h * s);
  };
  const oval = (m: number, up: number, rx: number, ry: number, colour: string, tilt = 0): void => {
    ctx.beginPath();
    ctx.ellipse(X(m), Y(up), rx * s, ry * s, -dir * tilt, 0, TAU);
    ctx.fillStyle = colour;
    ctx.fill();
  };
  if (a.species === 'sheep') {
    legs([-0.32, -0.2, 0.25, 0.36], 0.45, 0.08, c.hideDark);
    oval(0, 0.62, 0.56, 0.33, c.sheep);
    if (grazing) oval(0.68, 0.3, 0.13, 0.2, c.hideDark, 0.5);
    else oval(0.62, 0.86, 0.2, 0.13, c.hideDark, -0.4);
    return;
  }
  if (a.species === 'cow') {
    drawCow(ctx, a.seed, X, Y, s, dir, grazing, c);
    return;
  }
  const coat = (a.seed * 13) % 1 < 0.8 ? c.hide : c.hideDark;
  const back = 1.55;
  const leg = 0.85;
  legs([-0.72, -0.55, 0.5, 0.66], leg + 0.1, 0.13, coat);
  ctx.beginPath();
  ctx.roundRect(Math.min(X(-0.86), X(0.8)), Y(back), 1.66 * s, (back - leg) * s, 0.24 * s);
  ctx.fillStyle = coat;
  ctx.fill();
  // Neck and head: down in the grass, or up.
  const [hx, hy] = grazing ? [1.12, 0.28] : [1.18, 2.1];
  ctx.beginPath();
  ctx.moveTo(X(0.68), Y(back - 0.2));
  ctx.lineTo(X(hx - 0.06), Y(hy));
  ctx.lineWidth = 0.36 * s;
  ctx.lineCap = 'round';
  ctx.strokeStyle = coat;
  ctx.stroke();
  oval(hx + 0.12, hy - 0.05, 0.3, 0.14, coat, grazing ? -0.9 : -0.5);
  ctx.beginPath();
  ctx.moveTo(X(-0.84), Y(back - 0.1));
  ctx.quadraticCurveTo(X(-1.1), Y(back - 0.4), X(-1), Y(0.65));
  ctx.lineWidth = Math.max(0.8, 0.14 * s);
  ctx.strokeStyle = c.hideDark;
  ctx.stroke();
}

/**
 * A cow: a deep body on short legs, a short neck, a broad muzzle, horns, udder and tail tuft. Two
 * kinds of coat, pale with dark patches or plain with a pale belly. `X`/`Y` place metres, `s` is
 * pixels per metre.
 */
function drawCow(
  ctx: CanvasRenderingContext2D,
  seed: number,
  X: (m: number) => number,
  Y: (m: number) => number,
  s: number,
  dir: number,
  grazing: boolean,
  c: HideColours,
): void {
  const pale = (seed * 13) % 1 < 0.55;
  const coat = pale ? c.sheep : (seed * 13) % 1 < 0.8 ? c.hide : c.hideDark;
  const accent = pale ? c.hideDark : c.sheep;
  const shape = (colour: string, pts: readonly (readonly [number, number])[]): void => {
    ctx.beginPath();
    pts.forEach(([m, up], i) => (i === 0 ? ctx.moveTo(X(m), Y(up)) : ctx.lineTo(X(m), Y(up))));
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
  };
  const oval = (m: number, up: number, rx: number, ry: number, colour: string, tilt = 0): void => {
    ctx.beginPath();
    ctx.ellipse(X(m), Y(up), rx * s, ry * s, -dir * tilt, 0, TAU);
    ctx.fillStyle = colour;
    ctx.fill();
  };
  const line = (pts: readonly [number, number][], w: number, colour: string): void => {
    const [from, via, to] = pts as [[number, number], [number, number], [number, number]];
    ctx.beginPath();
    ctx.moveTo(X(from[0]), Y(from[1]));
    ctx.quadraticCurveTo(X(via[0]), Y(via[1]), X(to[0]), Y(to[1]));
    ctx.lineWidth = Math.max(0.6, w * s);
    ctx.lineCap = 'round';
    ctx.strokeStyle = colour;
    ctx.stroke();
  };
  // Legs with dark hooves; the far pair in the darker tone.
  const far = pale ? c.hide : c.hideDark;
  for (const [m, colour] of [
    [-0.52, far],
    [0.44, far],
    [-0.72, coat],
    [0.62, coat],
  ] as const) {
    shape(colour, [
      [m - 0.1, 0.7],
      [m + 0.1, 0.7],
      [m + 0.065, 0],
      [m - 0.065, 0],
    ]);
    shape(c.hideDark, [
      [m - 0.075, 0.09],
      [m + 0.075, 0.09],
      [m + 0.085, 0],
      [m - 0.085, 0],
    ]);
  }
  oval(-0.36, 0.56, 0.17, 0.13, pale ? c.hide : c.sheep); // the udder
  line(
    [
      [-0.86, 1.3],
      [-1.02, 1.15],
      [-0.98, 0.62],
    ],
    0.05,
    coat === c.sheep ? c.hide : coat,
  );
  oval(-0.98, 0.54, 0.06, 0.12, c.hideDark);

  // The body: a straight back, a sagging belly.
  const body = (): void => {
    ctx.beginPath();
    ctx.moveTo(X(-0.8), Y(1.4));
    ctx.lineTo(X(0.66), Y(1.38));
    ctx.quadraticCurveTo(X(0.92), Y(1.3), X(0.88), Y(0.92));
    ctx.quadraticCurveTo(X(0.8), Y(0.62), X(0.5), Y(0.58));
    ctx.quadraticCurveTo(X(0), Y(0.46), X(-0.5), Y(0.6));
    ctx.quadraticCurveTo(X(-0.9), Y(0.64), X(-0.93), Y(1));
    ctx.quadraticCurveTo(X(-0.95), Y(1.38), X(-0.8), Y(1.4));
    ctx.closePath();
  };
  body();
  ctx.fillStyle = coat;
  ctx.fill();
  ctx.save();
  body();
  ctx.clip();
  if (pale) {
    oval(-0.58, 1.22, 0.3, 0.27, accent, 0.4);
    oval(0.12, 1.3, 0.27, 0.24, accent, -0.2);
    oval(0.2, 1.1, 0.16, 0.18, accent, 0.5);
    oval(-0.2, 0.68, 0.17, 0.13, accent, 0.2);
    oval(0.74, 0.95, 0.2, 0.26, accent);
  } else {
    oval(0, 0.5, 0.6, 0.16, accent);
    oval(-0.3, 1.2, 0.2, 0.15, accent, 0.4);
  }
  ctx.restore();

  // A short neck, and the head looking on or down in the grass. `H` runs along the face.
  const [px, py] = grazing ? [1.04, 0.62] : [1.0, 1.4];
  const a = grazing ? 1.25 : 0.82;
  const H = (u: number, v: number): [number, number] => [
    px + u * Math.cos(a) + v * Math.sin(a),
    py - u * Math.sin(a) + v * Math.cos(a),
  ];
  shape(
    pale ? accent : coat,
    grazing
      ? [
          [0.5, 1.38],
          [0.76, 1.36],
          [0.98, 1.1],
          H(0, 0.1),
          H(0.16, -0.14),
          [0.74, 0.64],
          [0.6, 0.8],
        ]
      : [[0.5, 1.38], H(0, 0.06), H(0.16, -0.12), [0.86, 0.82], [0.6, 0.8]],
  );
  line([H(0.0, 0.02), H(-0.16, 0.12), H(-0.12, 0.24)], 0.055, pale ? c.hide : c.sheep); // a horn
  shape(pale ? accent : coat, [
    H(-0.05, 0.02),
    H(0.02, 0.12),
    H(0.42, 0.1),
    H(0.5, 0.02),
    H(0.46, -0.1),
    H(0.3, -0.1),
    H(0.1, -0.15),
  ]);
  // The blaze, the muzzle, an ear and an eye.
  if (pale) shape(c.sheep, [H(0.04, 0.12), H(0.42, 0.1), H(0.4, 0.04), H(0.08, 0.06)]);
  oval(...H(0.44, 0), 0.115, 0.085, pale ? c.hide : c.sheep, a > 1 ? 0 : 0.5);
  oval(...H(0.02, -0.1), 0.15, 0.055, pale ? c.hide : c.hideDark, 0.25);
  if (s > 30) oval(...H(0.16, 0.02), 0.025, 0.025, pale ? c.sheep : c.hideDark);
}

/** Somebody on foot, seen from the front or behind. */
export function drawWalker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  k: number,
  step: number,
  c: { coat: string; dark: string; skin: string },
): void {
  const swing = Math.sin(step) * 0.05;
  ctx.fillStyle = c.dark;
  for (const d of [-1, 1])
    ctx.fillRect(x + (d * 0.1 - 0.08) * k, y - 0.85 * k, 0.16 * k, (0.85 + d * swing) * k);
  ctx.beginPath();
  ctx.roundRect(x - 0.23 * k, y - 1.48 * k, 0.46 * k, 0.72 * k, 0.12 * k);
  ctx.fillStyle = c.coat;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y - 1.6 * k, 0.13 * k, 0, TAU);
  ctx.fillStyle = c.skin;
  ctx.fill();
}

/** One bird far away: two curved strokes added to the path. */
export function birdPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  span: number,
  flap: number,
): void {
  const up = span * (0.16 + 0.2 * Math.sin(flap));
  ctx.moveTo(x - span / 2, y - up);
  ctx.quadraticCurveTo(x - span * 0.18, y - up * 1.1, x, y);
  ctx.quadraticCurveTo(x + span * 0.18, y - up * 1.1, x + span / 2, y - up);
}
