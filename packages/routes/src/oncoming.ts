/**
 * Who comes the other way (docs/rendering.md, "Oncoming riders"): on a road that is ridden back
 * after a turnaround, a rider on the one leg is somewhere on the other leg too, riding towards
 * whoever is there. Every turnaround knows how far its road is ridden back, and which places of
 * the two legs are the same; a route that merely crosses itself has none.
 */
import { roadMatch, roadPlaceAt } from './roads';
import { TURNAROUND, type Turnaround, turnarounds } from './turnaround';
import type { RouteTrack } from './types';

/** Distances along the legs, from the turnaround (m). */
const STEP_M = 10;
/** The same place is looked for this far either side of where the last ones have it (m). */
const SLIP_M = 8;
/** The legs may lose each other for this long (a recording that wanders off) (m). */
const LOST_M = 60;
/** On the same way of the map the recordings may be this far apart (m). */
const MAPPED_M = 45;
/** More height than this between the legs is no drift: two roads (m). */
const HEIGHT_M = 30;
/** How many turnarounds may lie between two riders who meet: laps of an out-and-back. */
const MOST_TURNS = 8;

/** A turnaround with the road it is ridden back on. */
interface Retrace extends Turnaround {
  /** `outM[i]`: how far before the turnaround the place lies that is `i · STEP_M` after it. */
  outM: readonly number[];
}

const cache = new WeakMap<
  RouteTrack,
  { of: readonly Turnaround[]; retraces: readonly Retrace[] }
>();

function retraces(track: RouteTrack): readonly Retrace[] {
  const of = turnarounds(track);
  let known = cache.get(track);
  if (known?.of !== of) {
    known = { of, retraces: of.map((t) => ({ ...t, outM: retrace(track, t) })) };
    cache.set(track, known);
  }
  return known.retraces;
}

function retrace(track: RouteTrack, { atM, halfM }: Turnaround): number[] {
  const n = track.count;
  const total = (n - 1) * track.stepM;
  const room = track.loop ? total / 2 : Math.min(atM, total - atM);
  const at = (arr: readonly number[], s: number): number => {
    const f = (track.loop ? s - Math.floor(s / total) * total : s) / track.stepM;
    const i = Math.min(n - 2, Math.max(0, Math.floor(f)));
    return arr[i]! + (arr[i + 1]! - arr[i]!) * Math.min(1, Math.max(0, f - i));
  };
  const mapped = roadMatch(track) !== null;
  const out = [0];
  let good = 0;
  for (let i = 1; i * STEP_M <= room; i++) {
    const u = i * STEP_M;
    const guess = out[i - 1]! + STEP_M;
    // Round the turn itself the recording does what it likes: one leg mirrors the other.
    if (u <= halfM) {
      out.push(u);
      good = i;
      continue;
    }
    const x = at(track.x, atM + u);
    const y = at(track.y, atM + u);
    let best = guess;
    let near = Infinity;
    const apart = (v: number): number =>
      Math.hypot(at(track.x, atM - v) - x, at(track.y, atM - v) - y);
    for (let v = guess - SLIP_M; v <= guess + SLIP_M; v += 2) {
      if (v > room) break;
      const d = apart(v);
      // As far on as the other leg, unless another place is clearly nearer.
      if (d < near - 0.05 || (d < near + 0.05 && Math.abs(v - guess) < Math.abs(best - guess))) {
        near = d;
        best = v;
      }
    }
    const a = mapped ? roadPlaceAt(track, atM + u) : null;
    const b = mapped ? roadPlaceAt(track, atM - best) : null;
    const way = a && b && a.wayId === b.wayId ? a.direction === -b.direction : null;
    const same =
      way !== false &&
      near <= (way ? MAPPED_M : TURNAROUND.nearM) &&
      Math.abs(at(track.elevationM, atM + u) - at(track.elevationM, atM - best)) <= HEIGHT_M;
    if (same) good = i;
    else if (u - good * STEP_M > LOST_M) break;
    out.push(same ? best : Math.min(guess, room));
  }
  return out.slice(0, good + 1);
}

/** `v` as a place on the other leg, both from the turnaround; null where that leg is elsewhere. */
function mirrored(t: Retrace, v: number, after: boolean): number | null {
  const { outM } = t;
  const last = outM.length - 1;
  if (after) {
    if (v > last * STEP_M) return null;
    const i = Math.min(Math.max(0, last - 1), Math.floor(v / STEP_M));
    return last === 0 ? null : outM[i]! + (outM[i + 1]! - outM[i]!) * (v / STEP_M - i);
  }
  if (last === 0 || v > outM[last]!) return null;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (outM[mid]! <= v) lo = mid;
    else hi = mid;
  }
  const span = outM[hi]! - outM[lo]!;
  return (lo + (span > 0 ? (v - outM[lo]!) / span : 0)) * STEP_M;
}

export interface Oncoming {
  /** How far ahead on the rider's own leg the other one is (m); < 0: just passed. */
  aheadM: number;
  /** From the other rider to the turnaround they have behind them, or (`turned` false) ahead (m). */
  otherTurnM: number;
  /** They have turned round and the rider has not; false: the other way about. */
  turned: boolean;
  /** From the rider to the nearest turnaround (m). */
  ownTurnM: number;
}

/**
 * Whether the rider at `otherM` comes towards the one at `meM` on the same stretch of road, and
 * where: null when they do not, or are more than `behindM` past. Both are route distances that
 * count on over laps.
 */
export function oncoming(
  track: RouteTrack,
  meM: number,
  otherM: number,
  behindM = 0,
): Oncoming | null {
  if (!Number.isFinite(meM) || !Number.isFinite(otherM)) return null;
  const turns = retraces(track);
  if (turns.length === 0) return null;
  const total = (track.count - 1) * track.stepM;
  const next = (s: number): { t: Retrace; atM: number } | null => edge(s, 1);
  const last = (s: number): { t: Retrace; atM: number } | null => edge(s, -1);
  /** The nearest turnaround after `s` (`way` 1), or at or before it (−1). */
  const edge = (s: number, way: 1 | -1): { t: Retrace; atM: number } | null => {
    let found: { t: Retrace; atM: number } | null = null;
    const lap = track.loop ? Math.floor(s / total) : 0;
    for (const k of track.loop ? [lap - 1, lap, lap + 1] : [0])
      for (const t of turns) {
        const atM = t.atM + k * total;
        if (way > 0 ? atM <= s : atM > s) continue;
        if (!found || (way > 0 ? atM < found.atM : atM > found.atM)) found = { t, atM };
      }
    return found;
  };
  const from = last(meM)?.atM ?? -Infinity;
  const to = next(meM)?.atM ?? Infinity;
  const meet = (start: number): Oncoming | null => {
    let at = start;
    let first: { otherTurnM: number; turned: boolean } | null = null;
    for (let flips = 0; flips <= MOST_TURNS; flips++) {
      if (at > from && at <= to) {
        const aheadM = at - meM;
        // An even number of turns between them: the same way again, a lap ahead or behind.
        if (flips % 2 === 0 || !first || aheadM < -behindM) return null;
        return { aheadM, ...first, ownTurnM: Math.min(meM - from, to - meM) };
      }
      const turned = at > to;
      // Back over the turnaround nearest to them, on to the leg before (or after) it.
      const e = turned ? last(at - 1e-9) : next(at);
      if (!e) return null;
      const u = Math.abs(at - e.atM);
      const m = mirrored(e.t, u, turned);
      if (m === null) return null;
      first ??= { otherTurnM: u, turned };
      at = turned ? e.atM - m : e.atM + m;
    }
    return null;
  };
  if (!track.loop) return meet(otherM);
  // Laps lie on top of each other: from wherever on the lap they are nearest.
  const gap = otherM - meM;
  const near = meM + gap - Math.round(gap / total) * total;
  return meet(near) ?? meet(near > meM ? near - total : near + total);
}
