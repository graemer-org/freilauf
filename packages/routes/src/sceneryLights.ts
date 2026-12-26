/**
 * Which of the mapped traffic lights a rider on the route really faces (docs/adr/0019, "Traffic
 * lights"). The map has one node per approach, stop line and pedestrian crossing, for every road
 * near the route; the rider meets one light per intersection of the road under the wheels.
 *
 * 1. `RiddenWays` says which mapped way the route follows at a place: the road, or a cycle path
 *    beside it. Only lights on that way count.
 * 2. Lights are gathered at the junctions of that way: one light stands for all of them.
 * 3. A light for pedestrians between junctions is a crossing, not a traffic light.
 */
import type { OsmTags } from './overpass';
import { SIGNAL_GAP_M, type SceneryRoadFeature } from './scenery';

/** How far a way may be from the route to be the one ridden on (m): GPS is not exact. */
const WAY_REACH_M = 14;
const WAY_ANGLE_DEG = 35;
/** A way this much further off than the nearest one (m) is another one beside it. */
const SAME_WAY_M = 2.5;
/** Where the mapped data gives no way at all, it counts as this far off (m). */
const NO_WAY_M = 20;
/** Riding against a one-way road (m added to its distance): more likely the other carriageway. */
const WRONG_WAY_M = 5;
/** Grid of the ways (m). */
const CELL_M = 25;

/** A signal node lies this near to the route when it is on the ridden way (m). */
const NODE_REACH_M = 12;
/** A signalled junction takes in the lights this far before and behind it (m along the route). */
const BEFORE_M = 70;
const BEHIND_M = 40;
/** The same for a junction that no light in its middle or on its other roads confirms. */
const GUESS_BEFORE_M = 60;
const GUESS_BEHIND_M = 30;
/** Lights on the roads that cross, this far from the junction, belong to it (m). */
const ARM_M = 25;
/** Lights for pedestrians on the ridden road this near to a junction may be a part of it (m). */
const PED_M = 30;
/** A stop line this near to a pedestrian light is that one's (m). */
const STOP_LINE_M = 15;
/** The light stands this far before the junction (m). */
const STANDS_BEFORE_M = 8;
/** No pedestrian light is shown as a crossing this near to a traffic light (m). */
const PED_CLEAR_M = 45;

/**
 * - signals: a traffic light; - both: one that is also tagged as a crossing; - ped: a crossing
 *   with a light; null: neither.
 */
export function lightKind(t: OsmTags): 'signals' | 'both' | 'ped' | null {
  const crossing = !!t.crossing && t.crossing !== 'no';
  if (t.highway === 'traffic_signals') return crossing ? 'both' : 'signals';
  const lit = t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes';
  return lit ? 'ped' : null;
}

export interface LightNode {
  kind: 'signals' | 'both' | 'ped' | 'crossing';
  x: number;
  y: number;
  /** Node identity (sceneryBuild.ts): which ways it lies on. */
  key: string;
  /** Whom it is for, seen along its way: 1 forward, −1 backward, 0 not said. */
  facing: -1 | 0 | 1;
}

export interface Way {
  /** A cycle path, track or the like instead of a road. */
  path: boolean;
  /** How much less likely it is to be ridden than a road at the same distance (m). */
  penaltyM: number;
  /** 1: one way as drawn, −1: against it, 0: both ways. */
  oneway: -1 | 0 | 1;
  pts: { x: number; y: number }[];
  keys: string[];
}

/** A junction of the ridden road with others, before any thinning. */
export interface LightJunction {
  /** Where the route comes to it. */
  alongM: number;
  /** Its most important other road (0 = largest). */
  rank: number;
  keys: ReadonlySet<string>;
}

/** What the lights need of the route (SceneryBuilder has it). */
export interface RouteGeometry {
  totalM: number;
  loop: boolean;
  passes(x: number, y: number, radius: number): { alongM: number }[];
  /** Position and direction (unit vector) of the route. */
  at(alongM: number): { x: number; y: number; ux: number; uy: number };
}

interface Fit {
  score: number;
  /** Direction of the way as drawn, seen from the route: 1 the same, −1 against it. */
  along: -1 | 1;
}

/** Which mapped way the route follows. */
export class RiddenWays {
  readonly #geo: RouteGeometry;
  readonly #cells = new Map<string, { way: Way; i: number }[]>();
  readonly #fits = new Map<number, Map<Way, Fit>>();
  readonly #paths = new Map<number, boolean>();

  constructor(geo: RouteGeometry, ways: readonly Way[]) {
    this.#geo = geo;
    const c = (v: number): number => Math.floor(v / CELL_M);
    for (const way of ways)
      for (let i = 1; i < way.pts.length; i++) {
        const a = way.pts[i - 1]!;
        const b = way.pts[i]!;
        for (let cx = c(Math.min(a.x, b.x)); cx <= c(Math.max(a.x, b.x)); cx++)
          for (let cy = c(Math.min(a.y, b.y)); cy <= c(Math.max(a.y, b.y)); cy++) {
            const k = `${cx},${cy}`;
            const list = this.#cells.get(k);
            if (list) list.push({ way, i });
            else this.#cells.set(k, [{ way, i }]);
          }
      }
  }

  /** The ways that run along the route at `alongM`, with how badly each fits. */
  #at(alongM: number): Map<Way, Fit> {
    const { totalM, loop } = this.#geo;
    const m = Math.round(
      loop && totalM > 0
        ? ((alongM % totalM) + totalM) % totalM
        : Math.max(0, Math.min(totalM, alongM)),
    );
    let out = this.#fits.get(m);
    if (out) return out;
    out = new Map();
    this.#fits.set(m, out);
    const p = this.#geo.at(m);
    const c = (v: number): number => Math.floor(v / CELL_M);
    for (let cx = c(p.x - WAY_REACH_M); cx <= c(p.x + WAY_REACH_M); cx++)
      for (let cy = c(p.y - WAY_REACH_M); cy <= c(p.y + WAY_REACH_M); cy++)
        for (const { way, i } of this.#cells.get(`${cx},${cy}`) ?? []) {
          const a = way.pts[i - 1]!;
          const b = way.pts[i]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.01) continue;
          const cos = (dx * p.ux + dy * p.uy) / len;
          if (Math.abs(cos) < Math.cos((WAY_ANGLE_DEG * Math.PI) / 180)) continue;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len)));
          const d = Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
          if (d > WAY_REACH_M) continue;
          const along = cos > 0 ? 1 : -1;
          const wrong = way.oneway !== 0 && way.oneway !== along;
          const score = d + way.penaltyM + (wrong ? WRONG_WAY_M : 0);
          const before = out.get(way);
          if (!before || score < before.score) out.set(way, { score, along });
        }
    return out;
  }

  #best(alongM: number, path: boolean): number {
    let best = NO_WAY_M;
    for (const [w, f] of this.#at(alongM)) if (w.path === path) best = Math.min(best, f.score);
    return best;
  }

  /** Whether the route runs on a path beside the roads there, over some distance. */
  onPath(alongM: number): boolean {
    const m = Math.round(alongM);
    let is = this.#paths.get(m);
    if (is === undefined) {
      let road = 0;
      let path = 0;
      for (let d = -30; d <= 30; d += 10) {
        road += this.#best(m + d, false);
        path += this.#best(m + d, true);
      }
      this.#paths.set(m, (is = path < road));
    }
    return is;
  }

  /** How the route follows that way around `alongM`; 0 when it does not. */
  follows(way: Way, alongM: number): -1 | 0 | 1 {
    if (way.path !== this.onPath(alongM)) return 0;
    for (const d of [0, -6, 6, -12, 12]) {
      const fit = this.#at(alongM + d).get(way);
      if (fit && fit.score - this.#best(alongM + d, way.path) <= SAME_WAY_M) return fit.along;
    }
    return 0;
  }
}

const byAlong = (a: { alongM: number }, b: { alongM: number }): number => a.alongM - b.alongM;

/** The traffic lights and crossings on the ridden way, in order along the route. */
export function placeLights(
  geo: RouteGeometry,
  ways: readonly Way[],
  nodes: readonly LightNode[],
  junctions: readonly LightJunction[],
  /** On the route's own bridge or in its tunnel, what is mapped nearby is above or below. */
  onStructure: (alongM: number) => boolean,
): SceneryRoadFeature[] {
  if (nodes.length === 0) return [];
  const ridden = new RiddenWays(geo, ways);
  const byKey = new Map<string, Way[]>();
  for (const w of ways)
    for (const k of new Set(w.keys)) {
      const list = byKey.get(k);
      if (list) list.push(w);
      else byKey.set(k, [w]);
    }
  /** The lights at a node (a zebra crossing is none). */
  const litAt = new Map<string, LightNode[]>();
  for (const n of nodes)
    if (n.kind !== 'crossing') litAt.set(n.key, [...(litAt.get(n.key) ?? []), n]);
  /** Distance along the route from a to b, the short way round on a loop. */
  const ahead = (a: number, b: number): number => {
    if (!geo.loop || geo.totalM <= 0) return b - a;
    const d = (((b - a) % geo.totalM) + geo.totalM) % geo.totalM;
    return d > geo.totalM / 2 ? d - geo.totalM : d;
  };
  const passesOf = (n: { x: number; y: number }, reach: number): number[] =>
    geo
      .passes(n.x, n.y, reach)
      .map((p) => p.alongM)
      .filter((m) => !onStructure(m));
  /** Lights on `way` within ARM_M of a node of it, other than that node, with the distance. */
  const near = (way: Way, key: string): { n: LightNode; d: number }[] => {
    const at = way.pts[way.keys.indexOf(key)]!;
    return way.keys.flatMap((k, i) => {
      const q = way.pts[i]!;
      const d = Math.hypot(q.x - at.x, q.y - at.y);
      return k === key || d > ARM_M ? [] : (litAt.get(k) ?? []).map((n) => ({ n, d }));
    });
  };

  // Rank 0: at a junction; 1: on its own.
  const lights: { alongM: number; rank: number }[] = [];
  const signals: { alongM: number; facing: -1 | 0 | 1 }[] = [];
  const peds: { alongM: number }[] = [];
  const crossings: { alongM: number }[] = [];
  for (const n of nodes) {
    const on = byKey.get(n.key);
    if (n.kind === 'crossing') {
      // One on no known way is near enough to be believed.
      for (const alongM of passesOf(n, 8))
        if (!on || on.some((w) => ridden.follows(w, alongM))) crossings.push({ alongM });
      continue;
    }
    if (!on) continue;
    for (const alongM of passesOf(n, NODE_REACH_M)) {
      const way = on.map((w) => ridden.follows(w, alongM)).find((d) => d !== 0);
      if (!way) continue;
      if (n.kind === 'signals') signals.push({ alongM, facing: (n.facing * way) as -1 | 0 | 1 });
      else peds.push({ alongM });
    }
  }

  // Where the ridden path crosses a road at grade: a light when that road has one there.
  for (const path of ways) {
    if (!path.path) continue;
    path.keys.forEach((key, i) => {
      const roads = (byKey.get(key) ?? []).filter((w) => !w.path);
      const lit =
        roads.length > 0 &&
        (litAt.has(key) ||
          roads.some((r) => near(r, key).some(({ n, d }) => n.kind !== 'ped' || d <= 8)));
      if (!lit) return;
      for (const alongM of passesOf(path.pts[i]!, NODE_REACH_M)) {
        if (!ridden.follows(path, alongM)) continue;
        const { ux, uy } = geo.at(alongM);
        const across = roads.some((r) => {
          const k = r.keys.indexOf(key);
          const a = r.pts[Math.max(0, k - 1)]!;
          const b = r.pts[Math.min(r.pts.length - 1, k + 1)]!;
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          return Math.abs((b.x - a.x) * ux + (b.y - a.y) * uy) / len < Math.SQRT1_2;
        });
        if (across) lights.push({ alongM: alongM - STANDS_BEFORE_M, rank: 0 });
      }
    });
  }

  // The junctions of the ridden road, and which of them surely have lights.
  const crossed = junctions.filter(
    (j) =>
      !ridden.onPath(j.alongM) &&
      [...j.keys].some((k) => (byKey.get(k) ?? []).some((w) => ridden.follows(w, j.alongM))),
  );
  const signalled = new Set<LightJunction>();
  for (const j of crossed) {
    let ped = false;
    for (const key of j.keys) {
      if (litAt.has(key)) signalled.add(j);
      for (const w of byKey.get(key) ?? []) {
        if (w.path || ridden.follows(w, j.alongM)) continue;
        for (const { n } of near(w, key)) {
          if (n.kind === 'ped') ped = true;
          else signalled.add(j);
        }
      }
    }
    // Pedestrian lights on both roads: the whole junction has lights.
    if (ped && peds.some((p) => Math.abs(ahead(p.alongM, j.alongM)) <= PED_M)) signalled.add(j);
  }
  /** The junction a light belongs to: ahead of it, or just behind it. */
  const junctionOf = (
    s: { alongM: number; facing: -1 | 0 | 1 },
    list: readonly LightJunction[],
    before: number,
    behind: number,
    byRank: boolean,
  ): LightJunction | null => {
    let best: LightJunction | null = null;
    let bestCost = Infinity;
    for (const j of list) {
      const d = ahead(s.alongM, j.alongM);
      // One for the other direction stands behind its junction, one for the rider before it.
      if (d > (s.facing < 0 ? 3 : before) || d < (s.facing > 0 ? -3 : -behind)) continue;
      const cost = Math.abs(d) + (byRank ? j.rank * 1000 : 0);
      if (cost < bestCost) [best, bestCost] = [j, cost];
    }
    return best;
  };
  const sure = [...signalled];
  for (const s of signals.sort(byAlong)) {
    if (ridden.onPath(s.alongM)) {
      lights.push({ alongM: s.alongM, rank: 1 });
      continue;
    }
    if (junctionOf(s, sure, BEFORE_M, BEHIND_M, false)) continue;
    if (peds.some((p) => Math.abs(ahead(s.alongM, p.alongM)) <= STOP_LINE_M)) continue;
    const j = junctionOf(s, crossed, GUESS_BEFORE_M, GUESS_BEHIND_M, true);
    if (j) signalled.add(j);
    else if (s.facing >= 0) lights.push({ alongM: s.alongM, rank: 1 });
  }
  for (const j of signalled) lights.push({ alongM: j.alongM - STANDS_BEFORE_M, rank: 0 });

  const clear = (m: number, list: Iterable<{ alongM: number }>, gap: number): boolean => {
    for (const x of list) if (Math.abs(ahead(m, x.alongM)) < gap) return false;
    return true;
  };
  const kept: { alongM: number }[] = [];
  for (const l of lights.sort((a, b) => a.rank - b.rank || a.alongM - b.alongM))
    if (clear(l.alongM, kept, SIGNAL_GAP_M)) kept.push({ alongM: Math.max(0, l.alongM) });

  const pushed = peds.filter(
    (p) => clear(p.alongM, lights, PED_CLEAR_M) && clear(p.alongM, signalled, BEHIND_M),
  );
  const zebras: { alongM: number }[] = [];
  for (const c of [...crossings, ...pushed].sort(byAlong))
    if (clear(c.alongM, kept, 25) && clear(c.alongM, zebras, 40) && clear(c.alongM, junctions, 6))
      zebras.push(c);
  const as = (kind: 'signals' | 'crossing', list: { alongM: number }[]): SceneryRoadFeature[] =>
    list.map((x) => ({ kind, alongM: Math.round(x.alongM) }));
  return [...as('signals', kept), ...as('crossing', zebras)].sort(byAlong);
}
