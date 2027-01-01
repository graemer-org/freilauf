/**
 * The direction the road is drawn in (docs/routes.md, "On the mapped roads"). A recording wobbles,
 * and its heading is smoothed when the route is prepared, so a straight road sways in it and a
 * hairpin is a wide bend. Where the track lies on mapped roads (roads.ts) their shape is known:
 * there the heading comes from the way, at the place the track has reached on it. Elsewhere it is
 * the track's own.
 *
 * Only whoever draws the road asks for it. Distances, heights and gradients, and the heading the
 * wind is worked out with, stay those of the track.
 *
 * Worked out once per track and its roads, at evenly spaced distances; a lookup is one index.
 */
import { headingAt } from './query';
import { type RoadMatch, roadMatch } from './roads';
import type { RouteTrack } from './types';

export const DRAWN = {
  /** Distance between the values, at most (m). */
  everyM: 2.5,
  /**
   * A way is a line with corners. Each corner becomes an arc that stays within about this of it
   * (m), reaches `reachM` at most and half-way to the next corner either side, and has the radius
   * `radiusM` at least where there is room for it (m).
   */
  offM: 1.5,
  reachM: 40,
  radiusM: 6,
  /** What is left of corners close to each other: Gaussian, standard deviation (m). */
  sigmaM: 3,
  /** Going over from the track's heading to that of a way, and back (m). */
  joinM: 25,
  /** Between two ways at most this far apart along the route the track's heading is left out (m). */
  gapM: 30,
  /** Ways followed for less than this are left out (m). */
  leastM: 30,
  /** How the place on the way follows the track: its wobble along the road is averaged out (m). */
  paceM: 50,
} as const;

export interface DrawnHeadings {
  /** Distance between the values (m); the last one is at the route's length. */
  stepM: number;
  /** Heading at each of them: radians, 0 = north, clockwise, unwrapped. */
  rad: Float64Array;
  /** What a lap adds to it: whole turns, 0 on a point-to-point route. */
  lapTurn: number;
}

const TAU = 2 * Math.PI;
/** How far a way is followed beyond the part that is ridden (m). */
const BEYOND_M = 40;
/** Cells of a way's heading (m). */
const CELL_M = 1;
/** A corner sharper than this between two ways is turning round: the track tells to which side. */
const ROUND_RAD = 2.8;

const wrapRad = (a: number): number => a - TAU * Math.round(a / TAU);
const smoothstep = (t: number): number => {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
};

/** Ways that follow one another without a gap, as one line in the direction of riding. */
interface Chain {
  /** The stretch of the route it covers, as indices of the values. */
  from: number;
  to: number;
  /** Heading at any index; beyond its ends as the way goes on there. */
  at: (i: number) => number;
}

type Point = [x: number, y: number];

/** The points of a way from `a` to `b` (m along it, either way round). */
function part(
  w: { x: readonly number[]; y: readonly number[]; s: readonly number[] },
  a: number,
  b: number,
): Point[] {
  // prettier-ignore
  const point = (s: number): Point => {
    let lo = 0;
    let hi = w.s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (w.s[mid]! <= s) lo = mid;
      else hi = mid;
    }
    const len = w.s[hi]! - w.s[lo]!;
    const t = len > 0 ? Math.max(0, Math.min(1, (s - w.s[lo]!) / len)) : 0;
    return [w.x[lo]! + (w.x[hi]! - w.x[lo]!) * t, w.y[lo]! + (w.y[hi]! - w.y[lo]!) * t];
  };
  const inner: Point[] = [];
  const [least, most] = a < b ? [a, b] : [b, a];
  for (let i = 0; i < w.s.length; i++)
    if (w.s[i]! > least + 1e-6 && w.s[i]! < most - 1e-6) inner.push([w.x[i]!, w.y[i]!]);
  return [point(a), ...(a < b ? inner : inner.reverse()), point(b)];
}

/** Heading along a line at every `CELL_M`, its corners rounded; starts `lead` m before the line's 0. */
function lineHeadings(points: readonly Point[]): Float64Array {
  const seg: { len: number; h: number }[] = [];
  let [x, y] = points[0]!;
  for (const [px, py] of points) {
    const len = Math.hypot(px - x, py - y);
    // Rounded coordinates give very short pieces any direction.
    if (len < 0.3) continue;
    seg.push({ len, h: Math.atan2(px - x, py - y) });
    [x, y] = [px, py];
  }
  const total = seg.reduce((sum, s) => sum + s.len, 0);
  const n = Math.max(1, Math.ceil(total / CELL_M)) + 1;
  const out = new Float64Array(n);
  if (seg.length === 0) return out;
  // What each corner adds, spread over its arc.
  let s = 0;
  for (let i = 1; i < seg.length; i++) {
    const [a, b] = [seg[i - 1]!, seg[i]!];
    s += a.len;
    const turn = wrapRad(b.h - a.h);
    const sharp = Math.abs(turn);
    if (sharp < 1e-9) continue;
    const least = (DRAWN.radiusM * sharp) / 2;
    const wide = Math.min(DRAWN.reachM, Math.max((4 * DRAWN.offM) / sharp, least));
    // The same on both sides, so that a bend of many short pieces does not begin on the straight.
    const reach = Math.min(wide, Math.max(least, Math.min(a.len, b.len) / 2));
    const from = s - Math.min(reach, a.len / 2);
    const to = s + Math.min(reach, b.len / 2);
    for (let k = Math.max(0, Math.floor(from / CELL_M)); k < n; k++) {
      const c0 = Math.max(from, (k - 0.5) * CELL_M);
      const c1 = Math.min(to, (k + 0.5) * CELL_M);
      if (c1 > c0) out[k]! += (turn * (c1 - c0)) / (to - from);
      else if (c0 >= to) break;
    }
  }
  let h = seg[0]!.h;
  for (let k = 0; k < n; k++) {
    // At the middle of the cell half of its turn is made.
    const turn = out[k]!;
    out[k] = h + turn / 2;
    h += turn;
  }
  const reach = Math.ceil((3 * DRAWN.sigmaM) / CELL_M);
  const weight = Array.from({ length: 2 * reach + 1 }, (_, i) =>
    Math.exp(-0.5 * (((i - reach) * CELL_M) / DRAWN.sigmaM) ** 2),
  );
  const all = weight.reduce((a, b) => a + b, 0);
  return out.map((_, k) => {
    let sum = 0;
    for (let i = -reach; i <= reach; i++)
      sum += weight[i + reach]! * out[Math.max(0, Math.min(n - 1, k + i))]!;
    return sum / all;
  });
}

/** Mean over ± `half` values, less near the ends so that these stay and a straight line too. */
function even(v: Float64Array, half: number): Float64Array {
  const n = v.length;
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i]! + v[i]!;
  return v.map((_, i) => {
    const w = Math.min(half, i, n - 1 - i);
    return (sum[i + w + 1]! - sum[i - w]!) / (2 * w + 1);
  });
}

function chainsOf(match: RoadMatch, step: number, count: number): Chain[] {
  const { stretches, knots, ways } = match;
  const out: Chain[] = [];
  for (let first = 0; first < stretches.length;) {
    const line: Point[] = [];
    const m: number[] = [];
    const s: number[] = [];
    let length = 0;
    let end = first;
    /** The direction the line arrives in. */
    let heads: number | null = null;
    for (; end < stretches.length; end++) {
      const on = stretches[end]!;
      const way = ways.get(on.wayId)!;
      const points = part(way, on.fromS, on.toS);
      const k = line.length;
      const dirs = points
        .slice(1)
        .flatMap(([x, y], i) =>
          Math.hypot(x - points[i]![0], y - points[i]![1]) < 0.3
            ? []
            : [Math.atan2(x - points[i]![0], y - points[i]![1])],
        );
      if (end > first) {
        const was = stretches[end - 1]!;
        const [b, c] = [line[k - 1]!, points[0]!];
        if (on.fromM - was.toM > step || Math.hypot(b[0] - c[0], b[1] - c[1]) > 1) break;
        if (was.wayId === on.wayId && was.direction !== on.direction) break;
        if (heads !== null && dirs.length > 0 && Math.abs(wrapRad(dirs[0]! - heads)) > ROUND_RAD)
          break;
      }
      heads = dirs[dirs.length - 1] ?? heads;
      line.push(...(k > 0 ? points.slice(1) : points));
      const at = knots[end]!;
      at.m.forEach((v, i) => {
        m.push(v);
        s.push(length + Math.abs(at.s[i]! - on.fromS));
      });
      length += Math.abs(on.toS - on.fromS);
    }
    const [on, off] = [stretches[first]!, stretches[end - 1]!];
    first = end;
    const from = Math.ceil(on.fromM / step - 1e-6);
    const to = Math.min(count, Math.floor(off.toM / step + 1e-6));
    if ((to - from) * step < DRAWN.leastM || length < 5) continue;

    // The ways go on beyond the stretch: a bend there begins on it.
    const ends = (way: number, at: number, dir: number): Point[] => {
      const w = ways.get(way)!;
      const len = w.s[w.s.length - 1]!;
      const to = Math.max(0, Math.min(len, at + dir * BEYOND_M));
      return w.closed || Math.abs(to - at) < 0.3 ? [] : part(w, at, to);
    };
    const before = ends(on.wayId, on.fromS, -on.direction).reverse();
    const after = ends(off.wayId, off.toS, off.direction);
    const lead = before.reduce(
      (sum, p, i) => (i ? sum + Math.hypot(p[0] - before[i - 1]![0], p[1] - before[i - 1]![1]) : 0),
      0,
    );
    const heading = lineHeadings([...before, ...line, ...after]);

    // The place on the line at each value: in step with the track, without its wobble.
    let place: Float64Array = new Float64Array(to - from + 1);
    let k = 0;
    for (let i = from; i <= to; i++) {
      const d = i * step;
      while (k < m.length - 2 && m[k + 1]! <= d) k++;
      const span = m[k + 1]! - m[k]!;
      const t = span > 0 ? Math.max(0, Math.min(1, (d - m[k]!) / span)) : 1;
      place[i - from] = s[k]! + (s[k + 1]! - s[k]!) * t;
    }
    const half = Math.round(DRAWN.paceM / 2 / step);
    place = even(even(place, half), half);
    const at = (i: number): number => {
      const on = Math.max(from, Math.min(to, i));
      const f = (lead + place[on - from]! + (i - on) * step) / CELL_M;
      const q = Math.max(0, Math.min(heading.length - 1, f));
      const c = Math.min(heading.length - 2, Math.floor(q));
      return heading[c]! + (heading[c + 1]! - heading[c]!) * (q - c);
    };
    out.push({ from, to, at });
  }
  return out;
}

const middle = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1]!;

function draw(track: RouteTrack, match: RoadMatch): DrawnHeadings | null {
  const sub = Math.max(1, Math.ceil(track.stepM / DRAWN.everyM));
  const step = track.stepM / sub;
  const last = (track.count - 1) * sub;
  const chains = chainsOf(match, step, last);
  if (chains.length === 0) return null;

  const h = track.headingRad;
  const own = (i: number): number => {
    const k = Math.min(track.count - 2, Math.floor(i / sub));
    return h[k]! + (h[k + 1]! - h[k]!) * (i / sub - k);
  };
  const rad = new Float64Array(last + 1);
  const join = Math.round(DRAWN.joinM / step);
  // A heading is known up to whole turns: each part goes on from the one before it. The track may
  // count a turn more than the road does, when it makes a small loop of its own.
  let turns = 0;
  let done = 0;
  let prev: Chain | null = null;
  let prevAt: (i: number) => number = own;
  /** Two ways in a row, with hardly anything between them. */
  const meets = (a: Chain | null, b: Chain | undefined): boolean =>
    !!a && !!b && (b.from - a.to) * step <= DRAWN.gapM;
  for (const [k, c] of chains.entries()) {
    const near = Math.min(c.to - c.from, Math.round(100 / step));
    const off = (start: number): number =>
      middle(Array.from({ length: near + 1 }, (_, k) => c.at(start + k) - own(start + k)));
    const add = TAU * Math.round((turns - off(c.from)) / TAU);
    const at = (i: number): number => c.at(i) + add;
    const was = turns;
    for (let i = done; i <= c.to; i++) rad[i] = i < c.from ? own(i) + was : at(i);
    const half = (c.to - c.from) >> 1;
    if (prev && meets(prev, c)) {
      const mid = (prev.to + c.from) / 2;
      const lo = Math.max(
        (prev.from + prev.to) >> 1,
        Math.floor(Math.min(prev.to, mid - join / 2)),
      );
      const hi = Math.min(c.from + half, Math.ceil(Math.max(c.from, mid + join / 2)));
      for (let i = lo; i <= hi; i++) {
        const w = smoothstep((i - lo) / (hi - lo));
        rad[i] = prevAt(i) * (1 - w) + at(i) * w;
      }
    } else if (c.from > 0)
      for (let i = c.from; i < c.from + Math.min(join, half); i++) {
        const w = smoothstep((i - c.from) / Math.min(join, half));
        rad[i] = (own(i) + was) * (1 - w) + at(i) * w;
      }
    turns = TAU * Math.round((off(c.to - near) + add) / TAU);
    if (c.to < last && !meets(c, chains[k + 1])) {
      const len = Math.min(join, half);
      for (let i = c.to - len + 1; i <= c.to; i++) {
        const w = smoothstep((c.to - i) / len);
        rad[i] = (own(i) + turns) * (1 - w) + at(i) * w;
      }
    }
    done = c.to + 1;
    prev = c;
    prevAt = at;
  }
  for (let i = done; i <= last; i++) rad[i] = own(i) + turns;

  let lapTurn = 0;
  if (track.loop) {
    const lap = rad[last]! - rad[0]!;
    lapTurn = TAU * Math.round(lap / TAU);
    // The start is the end of the lap before: the two meet half-way.
    const off = (lap - lapTurn) / 2;
    for (let i = 0; i < Math.min(join, last / 2); i++) {
      const w = 1 - smoothstep(i / join);
      rad[i]! += off * w;
      rad[last - i]! -= off * w;
    }
  }
  return { stepM: step, rad, lapTurn };
}

const cache = new WeakMap<RouteTrack, { of: RoadMatch; drawn: DrawnHeadings | null }>();

/** The headings a route is drawn with, or null where that is the track's own all along. */
export function drawnHeadings(track: RouteTrack): DrawnHeadings | null {
  const match = roadMatch(track);
  if (!match) return null;
  let c = cache.get(track);
  if (c?.of !== match) {
    c = { of: match, drawn: draw(track, match) };
    cache.set(track, c);
  }
  return c.drawn;
}

/**
 * The heading to draw the road with at a route distance (`headingAt` is the track's own): radians,
 * unwrapped, going on counting over the laps of a loop.
 */
export function drawnHeadingAt(track: RouteTrack, distanceM: number): number {
  const d = drawnHeadings(track);
  if (!d) return headingAt(track, distanceM);
  const last = d.rad.length - 1;
  let f = (Number.isFinite(distanceM) ? distanceM : 0) / d.stepM;
  const lap = track.loop ? Math.floor(f / last) : 0;
  f = Math.max(0, Math.min(last, f - lap * last));
  const i = Math.min(last - 1, Math.floor(f));
  return d.rad[i]! + (d.rad[i + 1]! - d.rad[i]!) * (f - i) + lap * d.lapTurn;
}
