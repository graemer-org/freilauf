/**
 * Turnarounds: where a route turns round and rides the road it came along back (docs/routes.md).
 * Two rules find them. Where the track lies on mapped roads (roads.ts) the map tells: the same
 * way, ridden back in the other direction, whatever the recording did at the far end. Everywhere
 * else the track alone has to do, which is the rest of this note.
 *
 * Found on the prepared track, so routes imported long ago have them too, and distances, heights
 * and gradients stay as they are: a turnaround is only a hint for whoever draws the route.
 *
 * At a turnaround the track after it is the mirror image in time of the track before it. So with
 * the same distance `u` before and after it one is at the same place, at the same height, for as
 * long as the road is ridden back. The legs of a hairpin on a mountain road run apart or lie at
 * different heights, and are not found.
 */
import { type RoadMatch, roadMatch, roadPlaceAt, type RoadPlace } from './roads';
import type { RouteTrack } from './types';

export const TURNAROUND = {
  /** The way back runs this near the way out (m): the other lane, the drift of a GPS. */
  nearM: 18,
  /** Legs that run apart (or together) by more than this over the stretch are two roads (m). */
  spreadM: 10,
  /** And so are legs that differ in height by more than this (m). */
  heightM: 6,
  /** Turning takes up to this much road each way: how far out the legs must be together (m). */
  openM: 40,
  /** The road must be ridden back for this long, or for `leastM` up to the end of the route. */
  retraceM: 130,
  leastM: 80,
} as const;

export interface Turnaround {
  /** Route distance of the far point; on a loop turned round at its start: the lap's length. */
  atM: number;
  /** The turn itself, with the stretch over which the track's heading is smoothed: ± this (m). */
  halfM: number;
}

/** The track's heading is smoothed when it is prepared; a turn reaches this far each way (m). */
const SMOOTHED_M = 30;
const STEP_M = 10;

/** A turn that is this much longer by the map than by the track took the rider off the road (m). */
const WIDER_M = 15;

/** The rule on mapped roads (m). */
const ROADS = {
  /** Between leaving the road at the far end and coming back to it, at most this much track ... */
  excursionM: 150,
  /** ... and never further away than this. */
  awayM: 45,
  /** The same place on a way, as the track has it going out and coming back. */
  sameM: 7,
  /** The legs may slip against each other by this much, and a share of the way from the turn. */
  slipM: 12,
  slipShare: 0.2,
  /** Share of the places on the way back that must be on the way out as well. */
  share: 0.75,
  /** The turn reaches on for at most this, until the headings are opposite to within so much. */
  settleM: 90,
  settledRad: 0.15,
  /** More height than this between the legs is no drift: two roads, one of them not mapped. */
  heightM: 30,
} as const;

const cache = new WeakMap<RouteTrack, { match: RoadMatch | null; turns: readonly Turnaround[] }>();

/**
 * The turnarounds of a route, in order (worked out once per track, and again when the track gets
 * to know its roads, `setRoads`).
 */
export function turnarounds(track: RouteTrack): readonly Turnaround[] {
  const match = roadMatch(track);
  let t = cache.get(track);
  if (!t || t.match !== match) {
    const gps = gpsTurnarounds(track);
    t = { match, turns: match ? combine(track, gps, onRoads(track)) : gps };
    cache.set(track, t);
  }
  return t.turns;
}

/**
 * Both rules together. The track's own place for a turnaround stays when both know it, unless the
 * map shows that the turn began before (into a driveway and out again: the track alone sees only
 * its end). It also keeps those the map has no ways for, but not two legs of one way: that is a
 * hairpin.
 */
function combine(
  track: RouteTrack,
  gps: readonly Turnaround[],
  roads: readonly Turnaround[],
): Turnaround[] {
  const total = (track.count - 1) * track.stepM;
  const real = gps.filter(
    ({ atM }) =>
      ![60, 80, 100].every((u) => {
        const a = roadPlaceAt(track, atM - u);
        const b = roadPlaceAt(track, atM + u);
        return a && b && a.wayId === b.wayId && a.direction === b.direction;
      }),
  );
  const gap = (a: number, b: number): number => {
    const d = Math.abs(a - b);
    return track.loop ? Math.min(d % total, total - (d % total)) : d;
  };
  const same = (a: Turnaround, b: Turnaround): boolean => gap(a.atM, b.atM) < a.halfM + b.halfM;
  const kept = real.filter((g) => !roads.some((r) => same(g, r) && r.halfM > g.halfM + WIDER_M));
  const added = roads.filter((r) => !kept.some((g) => same(g, r)));
  return [...kept, ...added].sort((p, q) => p.atM - q.atM);
}

/** Turnarounds by the map: the same way ridden back. */
function onRoads(track: RouteTrack): Turnaround[] {
  const n = Math.min(track.count, track.x.length, track.y.length);
  const step = track.stepM;
  const total = (n - 1) * step;
  if (n < 3 || !(total >= 2 * TURNAROUND.leastM)) return [];
  const wrap = (s: number): number => (track.loop ? s - Math.floor(s / total) * total : s);
  const at = (arr: readonly number[], s: number): number => {
    const f = Math.min(total, Math.max(0, wrap(s))) / step;
    const i = Math.min(n - 2, Math.floor(f));
    return arr[i]! + (arr[i + 1]! - arr[i]!) * (f - i);
  };
  /** How far from opposite the headings are `h` before and after a place. */
  const swing = (m: number, h: number): number => {
    const d = at(track.headingRad, m + h) - at(track.headingRad, m - h);
    return Math.abs(Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) - Math.PI);
  };
  const away = (a: number, b: number): number =>
    Math.hypot(at(track.x, a) - at(track.x, b), at(track.y, a) - at(track.y, b));
  const back = (a: RoadPlace | null, b: RoadPlace | null, within: number): boolean =>
    !!a &&
    !!b &&
    a.wayId === b.wayId &&
    a.direction !== b.direction &&
    Math.abs(a.s - b.s) <= within;

  /** The turnaround between two route distances at one place, or null. */
  const between = (i: number, j: number): Turnaround | null => {
    const room = track.loop ? total / 2 : Math.min(i, total - j);
    const reach = Math.min(TURNAROUND.retraceM, room);
    if (reach < TURNAROUND.leastM) return null;
    for (let m = i + step; m < j; m += step) if (away(i, m) > ROADS.awayM) return null;
    let slip = 0;
    let hits = 0;
    let steps = 0;
    /** Where the legs begin to make way along the road: the turn lies between. */
    let turn: Turnaround | null = null;
    let last: { a: number; b: number; p: RoadPlace } = { a: i, b: j, p: roadPlaceAt(track, j)! };
    let moving = 0;
    for (let u = step; u <= reach + 1e-6; u += step) {
      steps++;
      const b = j + u;
      const p = roadPlaceAt(track, b);
      if (!p) continue;
      const most = ROADS.slipM + ROADS.slipShare * u;
      let a = Number.NaN;
      let least: number = ROADS.sameM;
      for (let o = -most; o <= most; o += 2) {
        const q = roadPlaceAt(track, i - u - o);
        if (!back(q, p, ROADS.sameM)) continue;
        const off = Math.abs(q!.s - p.s) + Math.abs(o - slip) * 0.01;
        if (off < least) [least, a] = [off, i - u - o];
      }
      if (Number.isNaN(a)) continue;
      if (Math.abs(at(track.elevationM, a) - at(track.elevationM, b)) > ROADS.heightM) return null;
      slip = i - u - a;
      hits++;
      const made = p.wayId !== last.p.wayId || Math.abs(p.s - last.p.s) > 0.6 * (b - last.b);
      if (!made) moving = 0;
      else if (moving++ === 0) {
        const halfM = SMOOTHED_M + Math.max(0, (last.b - last.a) / 2);
        turn = { atM: (a + b) / 2, halfM: Math.min(halfM, room + (j - i) / 2) };
      }
      last = { a, b, p };
    }
    if (!turn || hits < ROADS.share * steps) return null;
    // Up to where the recording is back in line with the road: what is left of the swing after
    // the turn would be a bend.
    const { atM } = turn;
    const most = Math.min(turn.halfM + ROADS.settleM, room + (j - i) / 2);
    let halfM = turn.halfM;
    let least = Infinity;
    for (let h = turn.halfM; h <= most + 1e-6 && least > ROADS.settledRad; h += 5) {
      // For a while, not just in passing: a track that overshoots swings back.
      const off = Math.max(swing(atM, h), swing(atM, h + 10), swing(atM, h + 20));
      if (off < least) [least, halfM] = [off, h];
    }
    return { atM, halfM };
  };

  const found: Turnaround[] = [];
  let free = -Infinity;
  for (let k = 1; k < n; k++) {
    const j = k * step;
    const p = j > free ? roadPlaceAt(track, j) : null;
    if (!p) continue;
    for (let i = j - step; i >= j - ROADS.excursionM && (track.loop || i >= 0); i -= step) {
      if (!back(roadPlaceAt(track, i), p, step)) continue;
      const t = between(i, j);
      if (!t) continue;
      const atM = track.loop && t.atM - t.halfM < 0 ? t.atM + total : t.atM;
      free = t.atM + t.halfM;
      if (found.every((f) => Math.abs(f.atM - atM) >= f.halfM + t.halfM))
        found.push({ atM, halfM: t.halfM });
      break;
    }
  }
  return found;
}

/** Turnarounds by the track alone: what there is where no map data is. */
export function gpsTurnarounds(track: RouteTrack): Turnaround[] {
  const n = Math.min(track.count, track.x.length, track.y.length, track.elevationM.length);
  const total = (n - 1) * track.stepM;
  if (n < 3 || !(total >= 2 * TURNAROUND.leastM)) return [];
  const at = (arr: readonly number[], s: number): number => {
    const d = track.loop ? s - Math.floor(s / total) * total : Math.min(total, Math.max(0, s));
    const i = Math.min(n - 2, Math.floor(d / track.stepM));
    return arr[i]! + (arr[i + 1]! - arr[i]!) * (d / track.stepM - i);
  };
  const apart = (m: number, u: number): number =>
    Math.hypot(at(track.x, m - u) - at(track.x, m + u), at(track.y, m - u) - at(track.y, m + u));
  // The stretch looked at: shorter near the ends of a route, and never round a whole loop.
  const reach = (m: number): number =>
    Math.min(TURNAROUND.retraceM, track.loop ? total / 2 - 1 : Math.min(m, total - m));
  /** Mean distance of the legs; Infinity when they are not one road. */
  const legs = (m: number): number => {
    const r = reach(m);
    if (r < TURNAROUND.leastM) return Infinity;
    let sum = 0;
    let count = 0;
    let least = Infinity;
    let most = 0;
    for (let u = TURNAROUND.openM; u <= r + 1e-6; u += STEP_M) {
      const d = apart(m, u);
      least = Math.min(least, d);
      most = Math.max(most, d);
      if (d > TURNAROUND.nearM || most - least > TURNAROUND.spreadM) return Infinity;
      if (Math.abs(at(track.elevationM, m - u) - at(track.elevationM, m + u)) > TURNAROUND.heightM)
        return Infinity;
      sum += d;
      count++;
    }
    return sum / count;
  };

  const found: (Turnaround & { gap: number })[] = [];
  const every = Math.min(5, track.stepM / 2);
  const last = track.loop ? total - every / 2 : total - TURNAROUND.leastM;
  for (let m = track.loop ? 0 : TURNAROUND.leastM; m <= last; m += every) {
    let gap = legs(m);
    if (gap === Infinity) continue;
    // The far point lies between the samples: where the legs lie on each other best.
    let best = m;
    for (let q = m - every; q <= m + every; q += 0.5) {
      const g = legs(q);
      if (g < gap - 1e-9) {
        gap = g;
        best = q;
      }
    }
    // How far the turn itself opens: from there on the legs are together.
    let open = 0;
    for (let u = 2; u < TURNAROUND.openM; u += 2) if (apart(best, u) > gap + 3) open = u;
    const next = { atM: best, halfM: Math.min(reach(best), SMOOTHED_M + open), gap };
    const prev = found[found.length - 1];
    if (prev && next.atM - prev.atM < prev.halfM + next.halfM) {
      if (next.gap < prev.gap - 1e-9) found[found.length - 1] = next;
    } else found.push(next);
  }
  // On a loop the first and the last may be the same place.
  const [a, b] = [found[0], found[found.length - 1]];
  if (track.loop && a && b && a !== b && a.atM + total - b.atM < a.halfM + b.halfM) {
    if (a.gap < b.gap) found.pop();
    else found.shift();
  }
  // A turnaround whose window reaches past the start of a loop belongs to the end of the lap.
  return found
    .map(({ atM, halfM }) => ({
      atM: track.loop && atM - halfM < 0 ? atM + total : atM,
      halfM,
    }))
    .sort((p, q) => p.atM - q.atM);
}

/** Over the last metres of a turn the map's line goes from between the legs back to them. */
const BLEND_M = 20;

const lines = new WeakMap<
  RouteTrack,
  { of: readonly Turnaround[]; line: { x: readonly number[]; y: readonly number[] } }
>();

/**
 * The track's line for a map: as it is, but where it turns round the way there and the way back
 * are one line, without the small loop a track may have there.
 */
export function mapLine(track: RouteTrack): { x: readonly number[]; y: readonly number[] } {
  const turns = turnarounds(track);
  const known = lines.get(track);
  if (known?.of === turns) return known.line;
  let line: { x: readonly number[]; y: readonly number[] } = track;
  if (turns.length > 0) {
    const n = track.count;
    const total = (n - 1) * track.stepM;
    const x = [...track.x];
    const y = [...track.y];
    const at = (arr: readonly number[], s: number): number => {
      const f = (track.loop ? s - Math.floor(s / total) * total : s) / track.stepM;
      const i = Math.min(n - 2, Math.max(0, Math.floor(f)));
      return arr[i]! + (arr[i + 1]! - arr[i]!) * (f - i);
    };
    for (const { atM, halfM } of turns)
      for (let i = Math.ceil((atM - halfM) / track.stepM); i * track.stepM < atM + halfM; i++) {
        const k = track.loop ? i % (n - 1) : i;
        const u = i * track.stepM - atM;
        const w = Math.min(1, (halfM - Math.abs(u)) / BLEND_M) / 2;
        x[k] = track.x[k]! + (at(track.x, atM - u) - track.x[k]!) * w;
        y[k] = track.y[k]! + (at(track.y, atM - u) - track.y[k]!) * w;
      }
    if (track.loop) {
      x[n - 1] = x[0]!;
      y[n - 1] = y[0]!;
    }
    line = { x, y };
  }
  lines.set(track, { of: turns, line });
  return line;
}
