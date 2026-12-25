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
  type SceneryBuilding,
  type SceneryJunction,
  type SceneryModel,
  type SceneryPlace,
  type SceneryRoadFeature,
  type SceneryStretch,
  type WaterKind,
} from '@freilauf/routes';
import {
  type Camera,
  createScreenPoint,
  fogLevel,
  ROAD,
  type RoadStrip,
  type ScreenPoint,
  type Viewport,
} from './roadMath';

/** Junctions, lights and signs are drawn up to this far ahead (m). */
export const ROADSIDE_FAR_M = 420;

export interface SceneryLimits {
  maxBuildings: number;
  windowsM: number;
  silhouetteM: number;
  minPx: number;
  treeStepM: readonly [number, number, number];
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
  /** Forest trees: one per this many metres along the road, near / mid / far. */
  treeStepM: [5, 9, 18],
};

export type Lod = 0 | 1 | 2;

export interface PlacedBuilding {
  b: SceneryBuilding;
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
  /** How far away from the road's centre it is drawn. */
  reachM: number;
  major: boolean;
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
  readonly #sp: ScreenPoint = createScreenPoint();
  readonly #sq: ScreenPoint = createScreenPoint();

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
    const away = Math.abs(lateralM);
    return this.arms.some(
      (a) =>
        a.side > 0 === lateralM > 0 &&
        away <= a.reachM &&
        Math.abs(s - a.atM - a.slope * away) < a.halfM + marginM,
    );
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
    // Arms come in order of the junctions, and the gaps of one junction may overlap.
    for (const a of this.arms) {
      if (a.side > 0 !== lateralM > 0 || away > a.reachM) continue;
      const c = a.atM + a.slope * away;
      const g0 = c - a.halfM - marginM;
      const g1 = c + a.halfM + marginM;
      if (g1 <= at || g0 >= to) continue;
      if (g0 > at) fn(at, g0);
      at = Math.max(at, g1);
    }
    if (at < to) fn(at, to);
  }

  /** A tree there would hide a sign or a traffic light on the right verge. */
  hidesSign(s: number, lateralM: number): boolean {
    if (lateralM < 0 || lateralM > 12) return false;
    const near = (x: { at: number }): boolean => s > x.at - 50 && s < x.at + 2;
    return this.places.some(near) || this.features.some((x) => x.p.kind !== 'crossing' && near(x));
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
  ): void {
    this.clear();
    if (strip.count < 2) return;
    const d = cam.distanceM;
    const sMin = d + 1;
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
        this.arms.push(...placeArms(p, at));
      });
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
    const sp = this.#sp;
    const sq = this.#sq;
    const margin = vp.width * 0.1;
    let used = 0;
    forEachBuildingIn(model, sMin - 150, sMax + 150, (b, shift) => {
      const a = b.alongM + shift;
      const a0 = Math.max(sMin, a - b.lengthM / 2);
      const a1 = Math.min(sMax, a + b.lengthM / 2);
      if (a1 <= a0 + 0.2) return;
      const side: 1 | -1 = b.offsetM >= 0 ? 1 : -1;
      const li = b.offsetM - (side * b.depthM) / 2;
      const lo = b.offsetM + (side * b.depthM) / 2;
      const k = strip.pointAt(vp, cam, a0, li, 0, sp);
      if (k === 0) return;
      const depth = sp.depth;
      const ppm = vp.focalPx / depth;
      if (b.heightM * ppm < limits.minPx) return;
      // Off screen: the near wall and the side facing the road all beyond one edge.
      const x0 = sp.x;
      strip.pointAt(vp, cam, a0, lo, 0, sq);
      const x1 = sq.x;
      strip.pointAt(vp, cam, a1, li, 0, sq);
      const x2 = sq.x;
      if (
        (x0 < -margin && x1 < -margin && x2 < -margin) ||
        (x0 > vp.width + margin && x1 > vp.width + margin && x2 > vp.width + margin)
      )
        return;
      this.candidates++;
      if (Math.abs(li) < 25) {
        for (let s = Math.floor((a0 - d) / 10); s <= Math.floor((a1 - d) / 10); s++) {
          if (s >= 0 && 2 * s + 1 < this.occupied.length)
            this.occupied[2 * s + (side > 0 ? 1 : 0)] = 1;
        }
      }
      let p = this.#pool[used];
      if (!p) {
        p = { b, a0, a1, li, lo, side, depth, level: 0, lod: 0, k };
        this.#pool.push(p);
      }
      used++;
      p.b = b;
      p.a0 = a0;
      p.a1 = a1;
      p.li = li;
      p.lo = lo;
      p.side = side;
      p.depth = depth;
      p.k = k;
      p.level = fogLevel(depth, fogLevels);
      p.lod = depth < limits.windowsM ? 0 : depth < limits.silhouetteM ? 1 : 2;
      this.buildings.push(p);
    });
    if (this.buildings.length > limits.maxBuildings) {
      this.buildings.sort((x, y) => x.depth - y.depth);
      this.buildings.length = limits.maxBuildings;
    }
    // Painter's order: far to near.
    this.buildings.sort((x, y) => y.depth - x.depth);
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
    case 'church':
      return Math.min(b.depthM * 0.6, 9);
    default:
      return 0;
  }
}
