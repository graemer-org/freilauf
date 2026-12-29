/**
 * Which scenery features of the route-relative model (packages/routes/src/scenery.ts) the
 * road view draws this frame, and in how much detail. Pure apart from the projection of
 * roadMath.ts, so culling and level of detail are unit-tested without a canvas; the canvas
 * layer (roadRender.ts) only paints what this hands it.
 *
 * Budget: at most SCENERY_LIMITS.maxBuildings boxes per frame (the nearest win), detail
 * dropping with distance (windows near, plain faces further, a single silhouette far out),
 * nothing smaller than a pixel or off screen.
 */
import {
  forEachBuildingIn,
  forEachPointIn,
  forEachStretchIn,
  type GroundKind,
  lowerBound,
  type JunctionArm,
  type SceneryBuilding,
  type SceneryJunction,
  type SceneryModel,
  type SceneryPlace,
  type SceneryRoadFeature,
  type SceneryStretch,
  type SightKind,
  type WaterKind,
} from '@freilauf/routes';
import {
  CAMERA,
  type Camera,
  fogLevel,
  ROAD,
  type RoadStrip,
  type Viewport,
  type WorldPoint,
} from './roadMath';
import { churchShape, churchTip } from './detailDraw';
import { type OrderedBox, orderBoxes, sightSpan } from './roadOrder';
import {
  distanceTo,
  drawsJunction,
  insideReach,
  onJunction,
  type RoadShape,
  type Turn,
} from './roadTurns';

/** Junctions, lights and signs are drawn up to this far ahead (m). */
export const ROADSIDE_FAR_M = 420;

export interface SceneryLimits {
  maxBuildings: number;
  windowsM: number;
  silhouetteM: number;
  minPx: number;
  treeStepM: number;
}

export const SCENERY_LIMITS: SceneryLimits = {
  /** Buildings drawn per frame at most. */
  maxBuildings: 700,
  /** Nearer than this (m of depth): windows. */
  windowsM: 80,
  /** Farther than this: one silhouette per building. */
  silhouetteM: 240,
  /** Smaller than this on screen (px tall): not drawn. */
  minPx: 1.5,
  /** Forest trees: one per this many metres along the road near by, fewer further out. */
  treeStepM: 5,
};

/** This near to a turn (along the road) a house is placed by its corners (m). */
export const TURN_REACH_M = 45;

export type Lod = 0 | 1 | 2;

export interface PlacedBuilding extends OrderedBox {
  b: SceneryBuilding & { sight?: SightKind };
  /** Unwrapped route distances of the near and far wall (clipped to what is ahead). */
  a0: number;
  a1: number;
  /** Lateral position of the wall facing the road and of the far wall (m, + right). */
  li: number;
  lo: number;
  side: 1 | -1;
  /** Depth of the near corner facing the road (m); fog level and detail follow it. */
  depth: number;
  level: number;
  lod: Lod;
  /** Road segment of that corner (for crest clipping). */
  k: number;
  /**
   * The footprint in the rider frame: near and far end at the wall facing the road (0, 3), at
   * the wall away from it (1, 2). `foot` is the same seen from the camera.
   */
  X: number[];
  Z: number[];
  /** Height of the ground at the near and the far end. */
  Y0: number;
  Y1: number;
}

/** A turn at a junction in view, moved into the lap the rider is on. */
export interface VisibleTurn {
  t: Turn;
  shift: number;
}

export interface VisibleStretch<K extends string> {
  s: SceneryStretch<K>;
  /** Unwrapped from / to. */
  from: number;
  to: number;
}

/**
 * A side road in the road's own frame: a strip whose centre is at `atM + slope × distance` from
 * the road's centre, so that it can be cut at any road segment.
 */
export interface PlacedArm {
  atM: number;
  side: 1 | -1;
  /** Metres along the road per metre away from it. */
  slope: number;
  /** Half its width, measured along the road. */
  halfM: number;
  /** How far away from the road's centre it is drawn (as a straight strip). */
  reachM: number;
  major: boolean;
  /** Its course from there on, when it bends. */
  bent?: BentRoad;
}

/** The rest of a side road that bends: a line in the road's frame with the way to its edge. */
export interface BentRoad {
  /** Half its width (m). */
  halfM: number;
  /** Unwrapped route distance and lateral position; (ds, dl) leads to the edge further along. */
  pts: { s: number; l: number; ds: number; dl: number }[];
}

export interface VisiblePoint<T> {
  p: T;
  /** Unwrapped route distance. */
  at: number;
}

/**
 * The side roads of a junction. The arm the route goes on along is the ridden road itself; a
 * roundabout is announced by its sign.
 */
export function placeArms(j: SceneryJunction, atM: number): PlacedArm[] {
  if (j.kind === 'roundabout') return [];
  const sides = j.arms.filter((a) => !a.continues);
  return sides.map((a) => {
    if (a.bends) return bentArm(a, a.bends, atM, j.major);
    const rad = (Math.abs(a.angleDeg) * Math.PI) / 180;
    const sin = Math.max(0.3, Math.sin(rad));
    return {
      atM,
      side: a.angleDeg >= 0 ? 1 : -1,
      slope: Math.cos(rad) / sin,
      halfM: a.widthM / 2 / sin,
      reachM: Math.max(ROAD.halfWidthM + 6, a.lengthM * sin),
      major: j.major,
    };
  });
}

/** Where the mouth of a side road ends: its corners are rounded off up to there (m). */
const MOUTH_M = ROAD.halfWidthM + 4.5;

function bentArm(
  a: JunctionArm,
  bends: readonly { u: number; v: number }[],
  atM: number,
  major: boolean,
): PlacedArm {
  const side: 1 | -1 = a.angleDeg >= 0 ? 1 : -1;
  const rad = (a.angleDeg * Math.PI) / 180;
  const line = bends.map(({ u, v }) => ({
    s: atM + u * Math.cos(rad) - v * Math.sin(rad),
    l: u * Math.sin(rad) + v * Math.cos(rad),
  }));
  // Up to its first bend, but never nearly along the road.
  const first = line[0]!;
  const ahead = first.s - atM;
  const away = Math.max(0.5, side * first.l);
  const len = Math.hypot(ahead, away);
  const sin = Math.max(0.3, away / len);
  const slope = (Math.sign(ahead) * Math.sqrt(1 - sin * sin)) / sin;
  const halfM = a.widthM / 2;
  const mouth = { s: atM + slope * MOUTH_M, l: side * MOUTH_M };
  // What lies beside the mouth instead of beyond it would only fold the strip.
  const rest = line.filter((q) => side * q.l > MOUTH_M + 2);
  const all = [mouth, ...rest];
  const pts = all.map((q, i) => {
    // At the mouth it is cut along the road, elsewhere square to the way through the bend.
    if (i === 0) return { ...q, ds: halfM / sin, dl: 0 };
    const normal = (p: { s: number; l: number }, r: { s: number; l: number }) => {
      const n = Math.hypot(r.s - p.s, r.l - p.l) || 1;
      return { s: (side * (r.l - p.l)) / n, l: (-side * (r.s - p.s)) / n };
    };
    const n0 = normal(all[i - 1]!, q);
    const n1 = all[i + 1] ? normal(q, all[i + 1]!) : n0;
    const long = Math.max(0.5, 1 + n0.s * n1.s + n0.l * n1.l);
    return { ...q, ds: (halfM * (n0.s + n1.s)) / long, dl: (halfM * (n0.l + n1.l)) / long };
  });
  return {
    atM,
    side,
    slope,
    halfM: halfM / sin,
    reachM: MOUTH_M,
    major,
    ...(pts.length > 1 ? { bent: { halfM, pts } } : {}),
  };
}

/** Whether a point lies on a side road, with a margin around it. */
export function onArm(a: PlacedArm, s: number, lat: number, marginM: number): boolean {
  const away = Math.abs(lat);
  if (
    a.side > 0 === lat > 0 &&
    away <= a.reachM &&
    Math.abs(s - a.atM - a.slope * away) < a.halfM + marginM
  )
    return true;
  const pts = a.bent?.pts ?? [];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    if (distanceTo(s, lat, p.s, p.l, q.s, q.l) < a.bent!.halfM + marginM) return true;
  }
  return false;
}

/** Whether a side road, or a road of a junction the route turns at, runs there. */
export function roadUnder(
  arms: readonly PlacedArm[],
  shape: RoadShape | null,
  atM: number,
  lat: number,
  marginM: number,
): boolean {
  const away = Math.abs(lat);
  for (let i = lowerBound(arms, atM - 160, (a) => a.atM); i < arms.length; i++) {
    const a = arms[i]!;
    if (a.atM > atM + 160) break;
    if (onArm(a, atM, lat, marginM)) return true;
  }
  for (const t of shape?.turns ?? []) {
    if (atM < t.atM - 120 || atM > t.atM + 120) continue;
    if (onJunction(t, atM, lat, marginM)) return true;
    if (away > insideReach(t, atM, lat > 0 ? 1 : -1)) return true;
  }
  return false;
}

/** The part of a convex polygon (pairs of route distance, lateral) with from ≤ distance ≤ to. */
export function cutAlong(poly: readonly number[], from: number, to: number): number[] {
  const half = (pts: readonly number[], limit: number, keep: 1 | -1): number[] => {
    const out: number[] = [];
    for (let i = 0; i < pts.length; i += 2) {
      const j = (i + 2) % pts.length;
      const s0 = pts[i]!;
      const s1 = pts[j]!;
      const in0 = (s0 - limit) * keep >= 0;
      const in1 = (s1 - limit) * keep >= 0;
      if (in0) out.push(s0, pts[i + 1]!);
      if (in0 !== in1) {
        const t = (limit - s0) / (s1 - s0);
        out.push(limit, pts[i + 1]! + (pts[j + 1]! - pts[i + 1]!) * t);
      }
    }
    return out;
  };
  const a = half(poly, from, 1);
  return a.length < 6 ? [] : half(a, to, -1);
}

/** What the road view draws of the scenery this frame (reused between frames). */
export class SceneryFrame {
  readonly buildings: PlacedBuilding[] = [];
  readonly ground: VisibleStretch<GroundKind>[] = [];
  readonly water: VisibleStretch<WaterKind>[] = [];
  readonly junctions: VisiblePoint<SceneryJunction>[] = [];
  readonly arms: PlacedArm[] = [];
  /** Turns at junctions in view: drawn as they are instead of as arms beside the road. */
  readonly turns: VisibleTurn[] = [];
  readonly features: VisiblePoint<SceneryRoadFeature>[] = [];
  readonly places: VisiblePoint<SceneryPlace>[] = [];
  /** Stretches nothing is loaded for (yet): the plain roadside there. */
  readonly missing: { from: number; to: number }[] = [];
  /** Buildings before the budget cut (for tests and the data-buildings hook). */
  candidates = 0;
  /**
   * Per 10 m of road ahead and side (index 2 × slot + (side > 0)): 1 where a building
   * stands near the road, so the generic roadside trees keep clear of houses.
   */
  occupied = new Uint8Array(0);
  fromM = 0;
  readonly #pool: PlacedBuilding[] = [];
  readonly #w: WorldPoint = { X: 0, Y: 0, Z: 0 };

  /** Land cover kind at a route distance and side (unwrapped), or null. */
  coverAt(s: number, side: 1 | -1): GroundKind | WaterKind | null {
    for (const w of this.water) {
      if (w.s.side === side && s >= w.from && s <= w.to && w.s.nearM < 25) return w.s.kind;
    }
    let best: VisibleStretch<GroundKind> | null = null;
    for (const g of this.ground) {
      if (g.s.side !== side || s < g.from || s > g.to) continue;
      if (!best || g.s.nearM < best.s.nearM) best = g;
    }
    return best ? best.s.kind : null;
  }

  /** Whether a side road runs there (with a margin): nothing may stand on it. */
  onSideRoad(s: number, lateralM: number, marginM = 1): boolean {
    return this.arms.some((a) => onArm(a, s, lateralM, marginM));
  }

  /**
   * Calls `fn` for the parts of [from, to] that no side road takes up at `lateralM` from the
   * road's centre.
   */
  clearOfSideRoads(
    from: number,
    to: number,
    lateralM: number,
    marginM: number,
    fn: (from: number, to: number) => void,
  ): void {
    let at = from;
    const away = Math.abs(lateralM);
    const gaps: [number, number][] = [];
    for (const a of this.arms) {
      if (a.side > 0 === lateralM > 0 && away <= a.reachM) {
        const c = a.atM + a.slope * away;
        gaps.push([c - a.halfM - marginM, c + a.halfM + marginM]);
      }
      if (!a.bent) continue;
      const w = a.bent.halfM + marginM;
      const { pts } = a.bent;
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1]!;
        const q = pts[i]!;
        if (Math.min(p.l, q.l) > lateralM + w || Math.max(p.l, q.l) < lateralM - w) continue;
        // The part of it that is that far out, and its width.
        const cut = (l: number): number => {
          const u = Math.abs(q.l - p.l) < 0.01 ? 0 : (l - p.l) / (q.l - p.l);
          return p.s + (q.s - p.s) * Math.max(0, Math.min(1, u));
        };
        const level = Math.abs(q.l - p.l) < 0.01;
        const s0 = level ? p.s : cut(lateralM - w);
        const s1 = level ? q.s : cut(lateralM + w);
        gaps.push([Math.min(s0, s1) - w, Math.max(s0, s1) + w]);
      }
    }
    if (gaps.length > 1) gaps.sort((p, q) => p[0] - q[0]);
    for (const [g0, g1] of gaps) {
      if (g1 <= at || g0 >= to) continue;
      if (g0 > at) fn(at, g0);
      at = Math.max(at, g1);
    }
    if (at < to) fn(at, to);
  }

  /** The turns in reach, for a route without surroundings. */
  turnsOnly(strip: RoadStrip, d: number, shape: RoadShape): void {
    if (strip.turned)
      shape.forEachIn(d - 60, d + ROADSIDE_FAR_M, (t, shift) => this.turns.push({ t, shift }));
  }

  /** Whether water passes under the road there (with a margin). */
  onWater(s: number, side: 1 | -1, marginM: number): boolean {
    return this.water.some(
      (w) => w.s.side === side && s > w.from - marginM && s < w.to + marginM && w.s.nearM === 0,
    );
  }

  missingAt(s: number): boolean {
    return this.missing.some((r) => s >= r.from && s <= r.to);
  }

  occupiedAt(s: number, side: 1 | -1): boolean {
    const slot = Math.floor((s - this.fromM) / 10);
    if (slot < 0 || 2 * slot + 1 >= this.occupied.length) return false;
    return this.occupied[2 * slot + (side > 0 ? 1 : 0)] === 1;
  }

  clear(): void {
    this.buildings.length = 0;
    this.ground.length = 0;
    this.water.length = 0;
    this.junctions.length = 0;
    this.arms.length = 0;
    this.turns.length = 0;
    this.features.length = 0;
    this.places.length = 0;
    this.missing.length = 0;
    this.candidates = 0;
    this.occupied.fill(0);
  }

  /** Culls and grades the model for the strip as built for this frame. */
  update(
    model: SceneryModel,
    strip: RoadStrip,
    vp: Viewport,
    cam: Camera,
    fogLevels: number,
    limits: SceneryLimits = SCENERY_LIMITS,
    shape: RoadShape | null = null,
  ): void {
    this.clear();
    if (strip.count < 2) return;
    const d = cam.distanceM;
    const sMin = strip.fromM + 1;
    const sMax = strip.s[strip.count - 1]!;
    this.fromM = d;
    const slots = Math.ceil((sMax - d) / 10) + 2;
    if (this.occupied.length < 2 * slots) this.occupied = new Uint8Array(2 * slots);
    forEachStretchIn(model.ground, model, d - 5, sMax, (s, shift) => {
      this.ground.push({ s, from: s.fromM + shift, to: s.toM + shift });
    });
    forEachStretchIn(model.water, model, d - 5, sMax, (s, shift) => {
      this.water.push({ s, from: s.fromM + shift, to: s.toM + shift });
    });
    // Just behind the camera's near edge too: a side road is still in view while passing it.
    const far = Math.min(sMax, d + ROADSIDE_FAR_M);
    if (model.junctions)
      forEachPointIn(model.junctions, model, d - 60, far, (p, at) => {
        this.junctions.push({ p, at });
        if (!shape?.turns.some((t) => drawsJunction(t, p))) this.arms.push(...placeArms(p, at));
      });
    if (shape && strip.turned)
      shape.forEachIn(d - 60, far, (t, shift) => this.turns.push({ t, shift }));
    forEachPointIn(model.roadFeatures, model, d - 5, far, (p, at) => {
      this.features.push({ p, at });
    });
    forEachPointIn(model.places, model, sMin, far, (p, at) => {
      this.places.push({ p, at });
    });
    const total = model.totalDistanceM;
    for (const r of model.missing) {
      const lap = model.loop && total > 0 ? Math.floor(d / total) * total : 0;
      for (const shift of model.loop ? [lap, lap + total] : [0])
        this.missing.push({ from: r.fromM + shift, to: r.toM + shift });
    }
    const margin = vp.width * 0.1;
    let used = 0;
    const near = this.turns.map(({ t, shift }) => ({ at: t.atM + shift, t, shift }));
    forEachBuildingIn(model, sMin - 150, sMax + 150, (b, shift) => {
      const a = b.alongM + shift;
      // At a turn the road's own frame is bent sharply: a house there keeps its four corners,
      // standing square to the road it belongs to.
      const turn = near.find((x) => Math.abs(a - x.at) < TURN_REACH_M);
      const a0 = turn ? a - b.lengthM / 2 : Math.max(sMin, a - b.lengthM / 2);
      const a1 = turn ? a + b.lengthM / 2 : Math.min(sMax, a + b.lengthM / 2);
      if (turn ? a < d - 30 || a > sMax : a1 <= a0 + 0.2) return;
      // Where the route turns round, a house stands there once, not for each way.
      if (strip.isAgain(a) || (turn?.t.kind === 'back' && a < turn.at && (a < sMin || d > turn.at)))
        return;
      const side: 1 | -1 = b.offsetM >= 0 ? 1 : -1;
      const li = b.offsetM - (side * b.depthM) / 2;
      const lo = b.offsetM + (side * b.depthM) / 2;
      let p = this.#pool[used];
      if (!p) {
        p = {
          b,
          a0,
          a1,
          li,
          lo,
          side,
          depth: 1,
          level: 0,
          lod: 0,
          k: 0,
          X: [0, 0, 0, 0],
          Z: [0, 0, 0, 0],
          Y0: 0,
          Y1: 0,
          foot: { x: [0, 0, 0, 0], z: [0, 0, 0, 0] },
          mid: 0,
          left: 0,
          right: 0,
          key: 0,
        };
        this.#pool.push(p);
      }
      const { X, Z } = p;
      const w = this.#w;
      if (turn && shape) {
        const before = a < turn.at;
        const { t } = turn;
        const angle = strip.angleAt(cam, shape, (before ? t.fromM : t.toM) + turn.shift);
        const c = strip.placeAt(cam, shape, a);
        // Seen from the corner the house lies along the normal there.
        const cx = c.X + Math.cos(c.angle) * b.offsetM;
        const cz = c.Z - Math.sin(c.angle) * b.offsetM;
        const ax = (Math.sin(angle) * b.lengthM) / 2;
        const az = (Math.cos(angle) * b.lengthM) / 2;
        const ox = (Math.cos(angle) * side * b.depthM) / 2;
        const oz = (-Math.sin(angle) * side * b.depthM) / 2;
        for (let i = 0; i < 4; i++) {
          const e = i < 2 ? -1 : 1;
          const o = i === 1 || i === 2 ? 1 : -1;
          X[i] = cx + ax * e + ox * o;
          Z[i] = cz + az * e + oz * o;
        }
        strip.worldAt(Math.min(sMax, Math.max(strip.s[0]!, a)), 0, 0, w);
        p.Y0 = w.Y;
        p.Y1 = w.Y;
      } else {
        if (!strip.worldAt(a0, li, 0, w)) return;
        X[0] = w.X;
        Z[0] = w.Z;
        p.Y0 = w.Y;
        strip.worldAt(a0, lo, 0, w);
        X[1] = w.X;
        Z[1] = w.Z;
        strip.worldAt(a1, lo, 0, w);
        X[2] = w.X;
        Z[2] = w.Z;
        strip.worldAt(a1, li, 0, w);
        X[3] = w.X;
        Z[3] = w.Z;
        p.Y1 = w.Y;
      }
      // Off screen: all corners beyond one edge, or behind the camera.
      let out0 = 0;
      let out1 = 0;
      let behind = 0;
      const foot = p.foot as { x: number[]; z: number[] };
      let mid = 0;
      let nearest = Infinity;
      for (let i = 0; i < 4; i++) {
        const z = Z[i]! + CAMERA.backM;
        foot.x[i] = X[i]! - cam.x;
        foot.z[i] = z;
        mid += z / 4;
        nearest = Math.min(nearest, z);
        const reach = ((vp.width / 2 + margin) / vp.focalPx) * Math.max(0, z);
        if (z < CAMERA.nearM) behind++;
        if (foot.x[i]! < -reach) out0++;
        if (foot.x[i]! > reach) out1++;
      }
      if (out0 === 4 || out1 === 4 || behind === 4) return;
      const depth = Math.max(CAMERA.nearM, strip.turned ? nearest : foot.z[0]!);
      const ppm = vp.focalPx / depth;
      if (b.heightM * ppm < limits.minPx) return;
      this.candidates++;
      if (Math.abs(li) < 25) {
        for (let s = Math.floor((a0 - d) / 10); s <= Math.floor((a1 - d) / 10); s++) {
          if (s >= 0 && 2 * s + 1 < this.occupied.length)
            this.occupied[2 * s + (side > 0 ? 1 : 0)] = 1;
        }
      }
      used++;
      p.b = b;
      p.a0 = a0;
      p.a1 = a1;
      p.li = li;
      p.lo = lo;
      p.side = side;
      p.depth = depth;
      p.mid = mid;
      [p.left, p.right] = sightSpan(foot);
      p.k = Math.max(1, strip.indexAt(a0));
      p.level = fogLevel(depth, fogLevels);
      p.lod = depth < limits.windowsM ? 0 : depth < limits.silhouetteM ? 1 : 2;
      this.buildings.push(p);
    });
    if (this.buildings.length > limits.maxBuildings) {
      this.buildings.sort((x, y) => x.depth - y.depth);
      this.buildings.length = limits.maxBuildings;
    }
    // Painter's order: far to near, none before one it covers.
    orderBoxes(this.buildings);
  }
}

/** The lateral band a stretch covers beside the road (never over the asphalt and verge). */
export function stretchBand(s: SceneryStretch<string>): [number, number] {
  const edge = ROAD.halfWidthM + ROAD.vergeM;
  const near = Math.max(edge, s.nearM);
  const far = Math.max(near + 0.5, s.farM);
  return s.side > 0 ? [near, far] : [-far, -near];
}

/** Pitched roof (ridge along the road) or flat, and its height above the eaves (m). */
export function roofOf(b: SceneryBuilding): number {
  switch (b.kind) {
    case 'house':
    case 'farm':
    case 'other':
      return Math.min(b.depthM * 0.42, 5.5);
    default:
      return 0;
  }
}

/** Up to where a building hides what is behind it across its whole width (m). */
export const solidHeight = (b: SceneryBuilding): number =>
  b.kind === 'church' ? churchShape(b.lengthM, b.depthM, churchTip(b)).nave : b.heightM;
