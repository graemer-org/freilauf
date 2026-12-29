/**
 * Turnarounds: where a route turns round and rides the road it came along back (docs/routes.md).
 * Found on the prepared track, so routes imported long ago have them too, and distances, heights
 * and gradients stay as they are: a turnaround is only a hint for whoever draws the route.
 *
 * At a turnaround the track after it is the mirror image in time of the track before it. So with
 * the same distance `u` before and after it one is at the same place, at the same height, for as
 * long as the road is ridden back. The legs of a hairpin on a mountain road run apart or lie at
 * different heights, and are not found.
 */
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

const cache = new WeakMap<RouteTrack, readonly Turnaround[]>();

/** The turnarounds of a route, in order (worked out once per track). */
export function turnarounds(track: RouteTrack): readonly Turnaround[] {
  let t = cache.get(track);
  if (!t) {
    t = find(track);
    cache.set(track, t);
  }
  return t;
}

function find(track: RouteTrack): Turnaround[] {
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

const lines = new WeakMap<RouteTrack, { x: readonly number[]; y: readonly number[] }>();

/**
 * The track's line for a map: as it is, but where it turns round the way there and the way back
 * are one line, without the small loop a track may have there.
 */
export function mapLine(track: RouteTrack): { x: readonly number[]; y: readonly number[] } {
  const known = lines.get(track);
  if (known) return known;
  let line: { x: readonly number[]; y: readonly number[] } = track;
  const turns = turnarounds(track);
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
  lines.set(track, line);
  return line;
}
