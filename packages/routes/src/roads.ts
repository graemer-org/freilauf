/**
 * The track on the mapped roads (docs/routes.md, "On the mapped roads"): which way of the map each
 * stretch of a route runs along, and in which direction. It changes nothing about the route; its
 * distances, heights and gradients stay those of the track.
 *
 * Every sample of the track has candidates: the nearest places on the ways within `REACH_M`, each
 * ridden either way, and "on no way". A forward pass keeps the cheapest chain of candidates
 * (Viterbi): being far from a way and across it costs a little at every sample, leaving a way
 * costs once, more where the two ways do not meet. So a cycle path beside the road, or a side
 * street passed by, does not get hold of a few samples in between.
 */
import { project, type Projection } from './geo';
import { routeXY } from './overpass';
import { ROAD_CLASSES, type SceneryWay, WAY_KINDS, type WayKind } from './scenery';
import type { RouteTrack } from './types';

/** A stretch of the route along one way, without turning round on it. */
export interface RoadStretch {
  fromM: number;
  toM: number;
  wayId: number;
  /** +1: in the order of the way's points, −1: against it. */
  direction: 1 | -1;
  /** Distance along the way (m from its first point) at `fromM` and `toM`. */
  fromS: number;
  toS: number;
}

/** A place on a mapped way, and the direction it is ridden in there. */
export interface RoadPlace {
  wayId: number;
  s: number;
  direction: 1 | -1;
}

/** A way in the track's own frame (`x`/`y` of RouteTrack), for its shape. */
export interface RoadWay {
  id: number;
  kind: WayKind;
  name: string;
  x: readonly number[];
  y: readonly number[];
  /** Distance along the way at each point. */
  s: readonly number[];
  /** Its last point is its first one; `s` starts over there. */
  closed: boolean;
}

export interface RoadMatch {
  /** In route order; what lies between two stretches is on no mapped way. */
  stretches: readonly RoadStretch[];
  /** The ways ridden, by id. */
  ways: ReadonlyMap<number, RoadWay>;
}

/** Ways further from the track than this are not the ridden one (m). */
const REACH_M = 25;
/** Costs. At the distance `SIGMA_M` a sample costs 1/2. */
const SIGMA_M = 10;
/** A sample ridden against the candidate's direction costs twice this, one across it once. */
const HEADING_COST = 1;
/** A path is a little less likely than a road just as near. */
const PATH_COST = 0.08;
/** On no way: per sample, and for leaving the ways or coming back to them. */
const OFF_COST = 2.5;
const OFF_ON_COST = 4;
/** Turning round on a way; going on along another one that meets it, or one that does not. */
const ROUND_COST = 3;
const NEXT_COST = 1;
const JUMP_COST = 7;
/** Progress along the ways that differs from the track's costs 1 per this much (m). */
const SLIP_M = 5;
const MAX_CANDIDATES = 12;
const CELL_M = 50;
const SPLIT_M = 25;

const wrap = (v: number, n: number): number => ((v % n) + n) % n;

function layOut(proj: Projection, w: SceneryWay): RoadWay {
  const x: number[] = [];
  const y: number[] = [];
  const s: number[] = [];
  for (const p of w.points) {
    const q = project(proj, p.lat, p.lon);
    const k = x.length - 1;
    s.push(k < 0 ? 0 : s[k]! + Math.hypot(q.x - x[k]!, q.y - y[k]!));
    x.push(q.x);
    y.push(q.y);
  }
  const k = x.length - 1;
  return {
    id: w.id,
    kind: w.kind,
    name: w.name,
    x,
    y,
    s,
    closed: k > 2 && x[0] === x[k] && y[0] === y[k],
  };
}

interface Candidate {
  way: number;
  s: number;
  x: number;
  y: number;
  /** Direction of the way there. */
  ux: number;
  uy: number;
  d: number;
}

class Ways {
  readonly ways: RoadWay[];
  readonly #grid = new Map<string, number[]>();
  /** Segments: way and index of the first point. */
  readonly #segWay: number[] = [];
  readonly #segAt: number[] = [];
  /** Where two ways meet: pairs of positions, by "way,way". */
  readonly #meets = new Map<number, Map<number, [number, number][]>>();

  constructor(proj: Projection, list: readonly SceneryWay[]) {
    this.ways = list.map((w) => layOut(proj, w));
    const nodes = new Map<string, { way: number; s: number }[]>();
    list.forEach((w, way) => {
      const r = this.ways[way]!;
      for (let i = 0; i < r.x.length; i++) {
        const key = `${w.points[i]!.lat},${w.points[i]!.lon}`;
        const at = nodes.get(key);
        if (at) at.push({ way, s: r.s[i]! });
        else nodes.set(key, [{ way, s: r.s[i]! }]);
        if (i === 0) continue;
        const seg = this.#segWay.length;
        this.#segWay.push(way);
        this.#segAt.push(i - 1);
        const n = Math.max(1, Math.ceil((r.s[i]! - r.s[i - 1]!) / SPLIT_M));
        for (let k = 0; k <= n; k++) {
          const cx = Math.floor((r.x[i - 1]! + ((r.x[i]! - r.x[i - 1]!) * k) / n) / CELL_M);
          const cy = Math.floor((r.y[i - 1]! + ((r.y[i]! - r.y[i - 1]!) * k) / n) / CELL_M);
          const cell = this.#grid.get(`${cx},${cy}`);
          if (!cell) this.#grid.set(`${cx},${cy}`, [seg]);
          else if (cell[cell.length - 1] !== seg) cell.push(seg);
        }
      }
    });
    for (const at of nodes.values())
      for (const a of at)
        for (const b of at) {
          if (a.way === b.way) continue;
          let of = this.#meets.get(a.way);
          if (!of) this.#meets.set(a.way, (of = new Map()));
          const pairs = of.get(b.way);
          if (pairs) pairs.push([a.s, b.s]);
          else of.set(b.way, [[a.s, b.s]]);
        }
  }

  meets(a: number, b: number): readonly [number, number][] {
    return this.#meets.get(a)?.get(b) ?? [];
  }

  /** The places nearest to a point, one for each time a way comes near it. */
  near(px: number, py: number): Candidate[] {
    const r = REACH_M + SPLIT_M / 2;
    const segs = new Set<number>();
    for (let cx = Math.floor((px - r) / CELL_M); cx <= Math.floor((px + r) / CELL_M); cx++)
      for (let cy = Math.floor((py - r) / CELL_M); cy <= Math.floor((py + r) / CELL_M); cy++)
        for (const seg of this.#grid.get(`${cx},${cy}`) ?? []) segs.add(seg);
    if (segs.size === 0) return [];
    const hits: (Candidate & { seg: number })[] = [];
    for (const seg of [...segs].sort((a, b) => a - b)) {
      const way = this.#segWay[seg]!;
      const i = this.#segAt[seg]!;
      const w = this.ways[way]!;
      const dx = w.x[i + 1]! - w.x[i]!;
      const dy = w.y[i + 1]! - w.y[i]!;
      const len = w.s[i + 1]! - w.s[i]!;
      if (!(len > 1e-6)) continue;
      const t = Math.max(0, Math.min(1, ((px - w.x[i]!) * dx + (py - w.y[i]!) * dy) / (len * len)));
      const x = w.x[i]! + dx * t;
      const y = w.y[i]! + dy * t;
      const d = Math.hypot(px - x, py - y);
      if (d <= REACH_M)
        hits.push({ way, s: w.s[i]! + len * t, x, y, ux: dx / len, uy: dy / len, d, seg });
    }
    // Along a way the distance falls and rises: each low is one candidate.
    const out = hits.filter((h, k) => {
      const a = hits[k - 1];
      const b = hits[k + 1];
      const before = a && a.way === h.way && h.s - a.s < 2 * REACH_M ? a.d : Infinity;
      const after = b && b.way === h.way && b.s - h.s < 2 * REACH_M ? b.d : Infinity;
      return h.d < before - 1e-9 && h.d <= after + 1e-9;
    });
    return out.length > MAX_CANDIDATES
      ? out.sort((a, b) => a.d - b.d).slice(0, MAX_CANDIDATES)
      : out;
  }
}

interface Matched extends RoadMatch {
  /** Per stretch: where it is along its way, at increasing route distances. */
  knots: readonly { m: number[]; s: number[] }[];
}

const NO_MATCH: Matched = { stretches: [], ways: new Map(), knots: [] };

function match(track: RouteTrack, list: readonly SceneryWay[]): Matched {
  const n = track.count;
  if (n < 2 || list.length === 0) return NO_MATCH;
  const { proj, x, y } = routeXY(track);
  const net = new Ways(proj, list);

  // States of a sample: 0 is "on no way", 1 + 2c and 2 + 2c candidate c ridden along and against.
  const cands: Candidate[][] = [];
  const from: Int16Array[] = [];
  let cost = new Float64Array(0);
  for (let k = 0; k < n; k++) {
    const list = net.near(x[k]!, y[k]!);
    const a = Math.max(0, k - 1);
    const b = Math.min(n - 1, k + 1);
    const hx = x[b]! - x[a]!;
    const hy = y[b]! - y[a]!;
    const h = Math.hypot(hx, hy) || 1;
    const next = new Float64Array(1 + 2 * list.length);
    const back = new Int16Array(next.length);
    const prev = cands[k - 1] ?? [];
    const walked = k > 0 ? Math.hypot(x[k]! - x[k - 1]!, y[k]! - y[k - 1]!) : 0;
    // From every state at once: what each way may be reached for by a jump or from off the ways.
    let any = 0;
    let least = Infinity;
    for (let q = 0; q < cost.length; q++)
      if (cost[q]! < least) {
        least = cost[q]!;
        any = q;
      }
    if (k > 0) {
      const stay = cost[0]!;
      const leave = least + OFF_ON_COST;
      back[0] = stay <= leave ? 0 : any;
      next[0] = Math.min(stay, leave) + OFF_COST;
    } else next[0] = OFF_COST;
    for (let c = 0; c < list.length; c++) {
      const to = list[c]!;
      const w = net.ways[to.way]!;
      const len = w.s[w.s.length - 1]!;
      const path = WAY_KINDS.indexOf(w.kind) >= ROAD_CLASSES.length ? PATH_COST : 0;
      const cos = (hx * to.ux + hy * to.uy) / h;
      const near = (to.d * to.d) / (2 * SIGMA_M * SIGMA_M) + path;
      for (let dir: 1 | -1 = 1, t = 0; t < 2; t++, dir = -1) {
        const q = 1 + 2 * c + t;
        let best = k > 0 ? cost[0]! + OFF_ON_COST : 0;
        let by = 0;
        for (let p = 0; k > 0 && p < prev.length; p++) {
          const at = prev[p]!;
          const ends = at.way === to.way ? null : net.meets(at.way, to.way);
          for (let pt = 0; pt < 2; pt++) {
            const pq = 1 + 2 * p + pt;
            const had = cost[pq]!;
            if (had >= best) continue;
            const pdir = pt === 0 ? 1 : -1;
            let step: number;
            if (!ends) {
              let along = (to.s - at.s) * dir;
              if (w.closed) {
                along = wrap(along, len);
                if (along > len / 2) along -= len;
              }
              if (pdir === dir)
                step = Math.abs(along - walked) / SLIP_M + (along < -2 ? 1 - along / SLIP_M : 0);
              else step = ROUND_COST + Math.max(0, Math.abs(along) - walked) / SLIP_M;
            } else if (ends.length > 0) {
              step = Infinity;
              const of = net.ways[at.way]!;
              const atLen = of.s[of.s.length - 1]!;
              for (const [s0, s1] of ends) {
                let out = (s0 - at.s) * pdir;
                let on = (to.s - s1) * dir;
                // The first point of a closed way is its last one too.
                if (of.closed && out < -atLen / 2) out += atLen;
                if (w.closed && on < -len / 2) on += len;
                const slip = Math.abs(Math.abs(out) + Math.abs(on) - walked);
                const wrong = Math.max(0, -out - 5) + Math.max(0, -on - 5);
                step = Math.min(step, NEXT_COST + (slip + 2 * wrong) / SLIP_M);
              }
              step = Math.min(step, JUMP_COST + Math.hypot(to.x - at.x, to.y - at.y) / SLIP_M);
            } else
              step =
                JUMP_COST + Math.max(0, Math.hypot(to.x - at.x, to.y - at.y) - walked) / SLIP_M;
            if (had + step < best) {
              best = had + step;
              by = pq;
            }
          }
        }
        back[q] = by;
        next[q] = best + near + HEADING_COST * (1 - cos * dir);
      }
    }
    // Only differences matter.
    let low = Infinity;
    for (const v of next) low = Math.min(low, v);
    for (let q = 0; q < next.length; q++) next[q] = next[q]! - low;
    cost = next;
    cands.push(list);
    from.push(back);
  }

  const states = new Int16Array(n);
  let q = 0;
  for (let i = 1; i < cost.length; i++) if (cost[i]! < cost[q]!) q = i;
  for (let k = n - 1; k >= 0; k--) {
    states[k] = q;
    q = from[k]![q]!;
  }
  return stretchesOf(track, net, cands, states);
}

function stretchesOf(
  track: RouteTrack,
  net: Ways,
  cands: readonly Candidate[][],
  states: Int16Array,
): Matched {
  const step = track.stepM;
  const stretches: RoadStretch[] = [];
  const knots: { m: number[]; s: number[] }[] = [];
  const ways = new Map<number, RoadWay>();
  let way = -1;
  let dir: 1 | -1 = 1;
  let open: { m: number[]; s: number[] } | null = null;
  const close = (): void => {
    if (!open) return;
    const { m, s } = open;
    if (m.length > 1)
      stretches.push({
        fromM: m[0]!,
        toM: m[m.length - 1]!,
        wayId: net.ways[way]!.id,
        direction: dir,
        fromS: s[0]!,
        toS: s[s.length - 1]!,
      });
    if (m.length > 1) {
      knots.push(open);
      ways.set(net.ways[way]!.id, net.ways[way]!);
    }
    open = null;
  };
  const add = (k: { m: number[]; s: number[] }, m: number, s: number): void => {
    // The track may wobble back a little; the place on the road does not.
    const last = k.s[k.s.length - 1];
    k.m.push(m);
    k.s.push(last === undefined ? s : dir > 0 ? Math.max(last, s) : Math.min(last, s));
  };
  for (let k = 0; k < states.length; k++) {
    const q = states[k]!;
    if (q === 0) {
      close();
      continue;
    }
    const c = cands[k]![(q - 1) >> 1]!;
    const d: 1 | -1 = q % 2 === 1 ? 1 : -1;
    const at = k * step;
    const w = net.ways[c.way]!;
    const len = w.s[w.s.length - 1]!;
    const was = open as { m: number[]; s: number[] } | null;
    const had = was ? was.s[was.s.length - 1]! : 0;
    // Once round a closed way: a new stretch begins at its first point.
    const over = was && w.closed && c.way === way && d === dir && (c.s - had) * d < -len / 2;
    if (!was || c.way !== way || d !== dir || over) {
      let begin: [number, number] | null = null;
      if (was) {
        // Where the one ends and the other begins: at the node they share, else half-way.
        let cut = at - step / 2;
        let ends: [number, number] = [had, c.s];
        if (over) ends = d > 0 ? [len, 0] : [0, len];
        else if (c.way !== way) {
          let least = Infinity;
          for (const [s0, s1] of net.meets(way, c.way)) {
            const far = Math.abs(s0 - had) + Math.abs(s1 - c.s);
            if (far < least && far < 4 * step) {
              least = far;
              ends = [s0, s1];
              cut = at - step * (far > 1e-6 ? Math.abs(s1 - c.s) / far : 0.5);
            }
          }
        } else {
          const far = dir > 0 ? Math.max(had, c.s) : Math.min(had, c.s);
          ends = [far, far];
        }
        cut = Math.max(was.m[was.m.length - 1]!, cut);
        add(was, cut, ends[0]);
        begin = [cut, ends[1]];
      }
      close();
      way = c.way;
      dir = d;
      open = { m: [], s: [] };
      if (begin) add(open, ...begin);
    }
    add(open!, at, c.s);
  }
  close();
  return { stretches, ways, knots };
}

/** How a track runs along `ways` (pure; `roadMatch` is the one a track is known by). */
export function matchRoads(track: RouteTrack, ways: readonly SceneryWay[]): RoadMatch {
  return match(track, ways);
}

/**
 * The ways of a list that the track is ridden on. They are enough to match it again: the cheapest
 * chain runs over them, and no other way makes a better one.
 */
export function riddenWays(track: RouteTrack, ways: readonly SceneryWay[]): SceneryWay[] {
  const { ways: ridden } = match(track, ways);
  return ways.filter((w) => ridden.has(w.id));
}

const known = new WeakMap<RouteTrack, { of: readonly SceneryWay[]; match: Matched }>();

/**
 * Tells a track the ways it may run on (those stored with its surroundings; null: none are
 * known). From then on `roadMatch`, `roadPlaceAt` and `turnarounds` of this track know them.
 */
export function setRoads(track: RouteTrack, ways: readonly SceneryWay[] | null): void {
  if (!ways || ways.length === 0) known.delete(track);
  else if (known.get(track)?.of !== ways) known.set(track, { of: ways, match: match(track, ways) });
}

/** The track on the mapped roads; null when its surroundings are not there, or hold no ways. */
export const roadMatch = (track: RouteTrack): RoadMatch | null => known.get(track)?.match ?? null;

/**
 * The place on a mapped way at a route distance (wrapped on a loop), or null where the track is
 * on none. The same place ridden the other way has the same `wayId` and `s`, and the other
 * `direction`.
 */
export function roadPlaceAt(track: RouteTrack, distanceM: number): RoadPlace | null {
  const m = known.get(track)?.match;
  if (!m) return null;
  const total = (track.count - 1) * track.stepM;
  const d = track.loop ? wrap(distanceM, total) : distanceM;
  const i = lastAtOrBefore(m.stretches.length, (k) => m.stretches[k]!.fromM, d);
  const on = m.stretches[i];
  if (!on || d > on.toM) return null;
  const { m: at, s } = m.knots[i]!;
  const k = Math.min(
    at.length - 2,
    lastAtOrBefore(at.length, (q) => at[q]!, d),
  );
  const span = at[k + 1]! - at[k]!;
  const f = span > 0 ? (d - at[k]!) / span : 1;
  return { wayId: on.wayId, s: s[k]! + (s[k + 1]! - s[k]!) * f, direction: on.direction };
}

function lastAtOrBefore(n: number, key: (k: number) => number, v: number): number {
  let lo = -1;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (key(mid) <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}
