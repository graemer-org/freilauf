/**
 * Turning off at a junction (docs/rendering.md). A track's heading is smoothed when a route is
 * built, so a corner reads as a bend some 70 m long. Where the route's surroundings say that
 * there is a junction, this module takes the corner out of the heading again and puts a real one
 * in: straight up to the junction, round it in a few metres, straight on along the new road.
 *
 * It is a view of the route only. Distance, gradient, speed and every position along the route
 * stay as they are; all that changes is the direction in which the road is laid out:
 *
 *   heading(s) = bend(s) + turn(s)
 *
 * `bend` is the track's own heading without the corners, `turn` the corners as arcs. Both are
 * continuous, and outside the corners their sum is the track's heading again (give or take a whole
 * turn after a turnaround). A route without surroundings, or without a turn at a junction, has no
 * RoadShape and is laid out as ever.
 *
 * Where the route turns round and comes back along the same road (turnarounds in the route
 * package) the smoothed heading would draw a loop. There the turn is a `back`: on the spot, always
 * to the left, across to the other lane. It needs no surroundings. The road goes straight on beyond
 * it, and the way back lies exactly on the way there (RoadStrip draws each piece of it once).
 */
import {
  type JunctionArm,
  type RouteTrack,
  type SceneryJunction,
  turnarounds,
} from '@freilauf/routes';
import { createTrackPoint, lapTurn, sampleTrack } from './routeSample';

const DEG = Math.PI / 180;

export const TURNS = {
  /** A change of direction smaller than this stays a bend. */
  minDeg: 25,
  /** Radius of the road's centre line round a corner (m). */
  radiusM: 5,
  /** The smoothed corner is looked for this far before and after the junction (m). */
  windowMinM: 15,
  windowMaxM: 35,
  /** Radius of the way into and out of a roundabout (m). */
  filletM: 8,
  ringMinM: 9,
  ringMaxM: 30,
  /** The view turns over this many seconds of riding, within limits (m). */
  paceS: 1.4,
  paceMinM: 10,
  paceMaxM: 24,
  /** Turning right round: radius of the centre line (m), and how much longer the view takes. */
  backRadiusM: 0.03,
  backPace: 1.5,
  /** How far the road is drawn on beyond the place (m). */
  aheadM: 300,
} as const;

/** One way off a junction as it is, seen from above. */
export interface PlanArm {
  /** Direction from the middle, radians from the direction of arrival, + right. */
  angle: number;
  halfM: number;
  lengthM: number;
  /** The road the rider comes along or goes on along: drawn as the road itself. */
  own: 'in' | 'out' | null;
  major: boolean;
  /** The ridden road itself, going on where the route turns round. */
  ahead?: boolean;
  /** Its course when it bends, from the middle on (plan frame, relative to the middle). */
  course?: readonly { x: number; z: number }[];
}

/** Distance of a point to a stretch of line. */
export function distanceTo(
  x: number,
  y: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
  return Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
}

/** The point `u` metres out along a road off the junction and `across` to its right. */
export function armPoint(a: PlanArm, u: number, across: number): { x: number; z: number } {
  const c = a.course;
  if (!c || c.length < 3 || u <= 0)
    return {
      x: Math.sin(a.angle) * u + Math.cos(a.angle) * across,
      z: Math.cos(a.angle) * u - Math.sin(a.angle) * across,
    };
  const heading = (i: number): number => Math.atan2(c[i]!.x - c[i - 1]!.x, c[i]!.z - c[i - 1]!.z);
  let i = 1;
  let rest = u;
  let len = Math.hypot(c[1]!.x - c[0]!.x, c[1]!.z - c[0]!.z);
  while (rest > len + 1e-6 && i < c.length - 1) {
    rest -= len;
    i++;
    len = Math.hypot(c[i]!.x - c[i - 1]!.x, c[i]!.z - c[i - 1]!.z);
  }
  const h = heading(i);
  let sin = Math.sin(h);
  let cos = Math.cos(h);
  const p = { x: c[i - 1]!.x + sin * rest, z: c[i - 1]!.z + cos * rest };
  // In a bend both sides end at the same line, half-way between their directions.
  if (Math.abs(rest - len) < 1e-6 && i < c.length - 1) {
    const h1 = heading(i + 1);
    const half = wrapAngle(h1 - h) / 2;
    const wide = 1 / Math.max(0.5, Math.cos(half));
    sin = Math.sin(h + half) * wide;
    cos = Math.cos(h + half) * wide;
  }
  return { x: p.x + cos * across, z: p.z - sin * across };
}

/** How far out along its course a road off the junction bends (m). */
export function armBends(a: PlanArm): number[] {
  const out: number[] = [];
  let u = 0;
  for (let i = 1; i < (a.course?.length ?? 0) - 1; i++) {
    const [p, q] = [a.course![i - 1]!, a.course![i]!];
    u += Math.hypot(q.x - p.x, q.z - p.z);
    out.push(u);
  }
  return out;
}

export interface Ring {
  radiusM: number;
  /** Traffic keeps left there: the ring is ridden clockwise. */
  clockwise: boolean;
  /** Its middle, in the plan's frame. */
  x: number;
  z: number;
}

export interface Turn {
  kind: 'corner' | 'ring' | 'back';
  /** Route distance of its middle. */
  atM: number;
  /** The stretch whose smoothed heading it replaces. */
  fromM: number;
  toM: number;
  /** The change of direction, radians, + right. */
  angle: number;
  /** The same as the track has it: what is taken out of its heading. */
  trackAngle: number;
  /** Heading along the turn, piecewise linear: route distance, radians since its start. */
  knots: readonly (readonly [number, number])[];
  junction: SceneryJunction;
  /**
   * The junction from above: x right, z ahead, origin where the first arc begins, looking along
   * the direction of arrival.
   */
  arms: readonly PlanArm[];
  /** Where the roads meet (corner) or the middle of the ring. */
  px: number;
  pz: number;
  ring: Ring | null;
  /** Sum of the angles of the turns before it, as laid out and as the track has them. */
  before: number;
  trackBefore: number;
  /** Junctions of the surroundings at the same place, which it stands for. */
  absorbs?: readonly SceneryJunction[];
}

/** Whether a turn draws this junction. */
export const drawsJunction = (t: Turn, j: SceneryJunction): boolean =>
  t.junction === j || (t.absorbs?.includes(j) ?? false);

const arcStart = (t: Turn): number => t.knots[0]![0];
const arcEnd = (t: Turn): number => t.knots[t.knots.length - 1]![0];

/** Heading of the arcs at route distance s, 0 before the turn and its angle after it. */
export function profileAt(t: Turn, s: number): number {
  const k = t.knots;
  if (s <= k[0]![0]) return 0;
  for (let i = 1; i < k.length; i++) {
    const [s1, h1] = k[i]!;
    if (s < s1) {
      const [s0, h0] = k[i - 1]!;
      return h0 + ((h1 - h0) * (s - s0)) / (s1 - s0);
    }
  }
  return t.angle;
}

/** The integral of profileAt from the start of the arcs to s. */
function profileArea(t: Turn, s: number): number {
  const k = t.knots;
  if (s <= k[0]![0]) return 0;
  let area = 0;
  for (let i = 1; i < k.length; i++) {
    const [s0, h0] = k[i - 1]!;
    const [s1, h1] = k[i]!;
    const e = Math.min(s, s1);
    const he = h0 + ((h1 - h0) * (e - s0)) / (s1 - s0);
    area += ((h0 + he) / 2) * (e - s0);
    if (s <= s1) return area;
  }
  return area + (s - k[k.length - 1]![0]) * t.angle;
}

/** A corner: one arc, centred on `atM`. */
function cornerKnots(
  atM: number,
  angle: number,
  radiusM: number = TURNS.radiusM,
): [number, number][] {
  const half = (Math.abs(angle) * radiusM) / 2;
  return [
    [atM - half, 0],
    [atM + half, angle],
  ];
}

/**
 * Through a roundabout: off to the right on to the ring, round it, off to the right again (the
 * mirror image where traffic keeps left). Null when the way round is too short to be told from a
 * plain corner.
 */
function ringKnots(
  midM: number,
  angle: number,
  exitM: number,
  clockwise: boolean,
): { knots: [number, number][]; radiusM: number } | null {
  const side = clockwise ? -1 : 1;
  const round = Math.PI - side * angle;
  if (round < 0.5) return null;
  const R = Math.min(TURNS.ringMaxM, Math.max(TURNS.ringMinM, exitM / round));
  const f = TURNS.filletM;
  const a = Math.asin(f / (R + f));
  const arc = round - 2 * a;
  if (arc < 0.15) return null;
  const off = Math.PI / 2 - a;
  const total = 2 * f * off + R * arc;
  const s0 = midM - total / 2;
  return {
    radiusM: R,
    knots: [
      [s0, 0],
      [s0 + f * off, side * off],
      [s0 + f * off + R * arc, side * (off - arc)],
      [s0 + total, angle],
    ],
  };
}

/** Position in the plan at route distance s (origin and direction of the first arc's start). */
export function planPoint(t: Turn, s: number): { x: number; z: number; heading: number } {
  const s0 = arcStart(t);
  if (s <= s0) return { x: 0, z: s - s0, heading: 0 };
  const end = Math.min(s, arcEnd(t));
  const n = Math.max(1, Math.ceil((end - s0) / 0.5));
  const step = (end - s0) / n;
  let x = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    const h = profileAt(t, s0 + (i + 0.5) * step);
    x += Math.sin(h) * step;
    z += Math.cos(h) * step;
  }
  if (s > end) {
    x += Math.sin(t.angle) * (s - end);
    z += Math.cos(t.angle) * (s - end);
  }
  return { x, z, heading: profileAt(t, s) };
}

/** `fromM`: how far from the middle it begins (the radius of a ring). */
function planArms(j: SceneryJunction, angle: number, ownHalfM: number, fromM: number): PlanArm[] {
  const arms: PlanArm[] = [
    { angle: Math.PI, halfM: ownHalfM, lengthM: 60, own: 'in', major: true },
    { angle, halfM: ownHalfM, lengthM: 60, own: 'out', major: true },
  ];
  for (const a of j.arms) {
    if (a.continues) continue;
    const base = a.bearingDeg * DEG;
    let at = base;
    let course: { x: number; z: number }[] | undefined;
    if (a.bends) {
      const pts = a.bends.map(({ u, v }) => ({
        x: u * Math.sin(base) + v * Math.cos(base),
        z: u * Math.cos(base) - v * Math.sin(base),
      }));
      at = Math.atan2(pts[0]!.x, pts[0]!.z);
      const [ox, oz] = [Math.sin(at) * fromM, Math.cos(at) * fromM];
      course = [{ x: 0, z: 0 }, ...pts.map((q) => ({ x: q.x + ox, z: q.z + oz }))];
    }
    // Never on top of another way off: such an arm is the same road, mapped twice.
    if (arms.some((b) => Math.abs(wrapAngle(b.angle - at)) < 20 * DEG)) continue;
    arms.push({
      angle: at,
      halfM: armHalf(a),
      lengthM: Math.max(14, a.lengthM + (course ? fromM : 0)),
      own: null,
      major: j.major,
      ...(course ? { course } : {}),
    });
  }
  return arms;
}

const armHalf = (a: JunctionArm): number => Math.min(6, Math.max(1.5, a.widthM / 2));

export function wrapAngle(a: number): number {
  let v = a % (2 * Math.PI);
  if (v > Math.PI) v -= 2 * Math.PI;
  if (v < -Math.PI) v += 2 * Math.PI;
  return v;
}

/** Traffic keeps left at a roundabout ridden straight through with a detour to the left. */
function bulgesLeft(track: RouteTrack, j: SceneryJunction): boolean {
  if (Math.abs(j.turnDeg) > 45) return false;
  const p = createTrackPoint();
  const at = (s: number): { x: number; y: number } => {
    const q = sampleTrack(track, s, p);
    return { x: q.x, y: q.y };
  };
  const a = at(j.alongM - 10);
  const b = at(j.alongM + j.exitM + 10);
  const m = at(j.alongM + j.exitM / 2);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 5) return false;
  // Distance of the middle to the right of the chord (x east, y north).
  const right = ((m.x - a.x) * (b.y - a.y) - (m.y - a.y) * (b.x - a.x)) / len;
  return right < -3;
}

/** The turnarounds of a route as turns; `junctions` near one are drawn as part of it. */
function buildBacks(
  track: RouteTrack,
  junctions: readonly SceneryJunction[],
  ownHalfM: number,
): Turn[] {
  const total = (track.count - 1) * track.stepM;
  const p = createTrackPoint();
  const h = (s: number): number => sampleTrack(track, s, p).headingRad;
  return turnarounds(track).map(({ atM, halfM }): Turn => {
    const near = junctions.filter(
      (j) =>
        j.kind !== 'roundabout' &&
        Math.min(Math.abs(j.alongM - atM), Math.abs(j.alongM + total - atM)) < 12,
    );
    const real = near.find((j) => j.alongM <= atM) ?? near[0];
    const junction: SceneryJunction = real ?? {
      alongM: atM,
      kind: 'fork',
      turnDeg: 180,
      exitM: 0,
      major: true,
      name: '',
      arms: [],
    };
    const others = planArms(junction, Math.PI, ownHalfM, 0).filter(
      (a) => a.own !== 'out' && Math.abs(wrapAngle(a.angle)) > 25 * DEG,
    );
    const angle = -Math.PI;
    return {
      kind: 'back',
      atM,
      fromM: atM - halfM,
      toM: atM + halfM,
      angle,
      trackAngle: h(atM + halfM) - h(atM - halfM),
      knots: cornerKnots(atM, angle, TURNS.backRadiusM),
      junction,
      arms: [
        ...others,
        { angle: 0, halfM: ownHalfM, lengthM: TURNS.aheadM, own: null, major: true, ahead: true },
      ],
      px: 0,
      pz: 0,
      ring: null,
      before: 0,
      trackBefore: 0,
      absorbs: near,
    };
  });
}

/**
 * The turns of a route, in order: right round where it comes back the same way, and at the
 * junctions of its surroundings. [] when there are none.
 */
export function buildTurns(
  track: RouteTrack,
  junctions: readonly SceneryJunction[] | null,
  ownHalfM: number,
): Turn[] {
  const backs = buildBacks(track, junctions ?? [], ownHalfM);
  if (!junctions || junctions.length === 0) return inOrder(backs);
  const total = (track.count - 1) * track.stepM;
  const p = createTrackPoint();
  const h = (s: number): number => sampleTrack(track, s, p).headingRad;
  const bendiness = (s: number): number => Math.abs(h(s + 5) - h(s - 5));
  /** Distance of a stretch from the nearest turnaround (also that at the start of a loop). */
  const offBacks = (from: number, to: number): number =>
    Math.min(
      Infinity,
      ...backs.flatMap((b) =>
        [0, track.loop ? total : 0].map((lap) => Math.max(b.fromM - lap - to, from - b.toM + lap)),
      ),
    );
  const wanted = junctions.filter(
    (j) =>
      offBacks(j.alongM, j.alongM + j.exitM) > 0 &&
      ((j.kind === 'roundabout' && j.exitM > 12) ||
        (j.kind !== 'roundabout' && Math.abs(j.turnDeg) >= TURNS.minDeg)),
  );
  const clockwise =
    wanted.filter((j) => j.kind === 'roundabout' && bulgesLeft(track, j)).length >
    wanted.filter((j) => j.kind === 'roundabout' && Math.abs(j.turnDeg) <= 45).length / 2;
  const out: Turn[] = [];
  wanted.forEach((j, i) => {
    const start = j.alongM;
    const end = j.alongM + (j.kind === 'roundabout' ? j.exitM : 0);
    const prev = out[out.length - 1];
    const next = wanted[i + 1];
    // Up to half-way to the next turn, and never past the ends of the route.
    const roomIn = Math.min(TURNS.windowMaxM, start, prev ? start - prev.toM : Infinity);
    const roomOut = Math.min(
      TURNS.windowMaxM,
      total - end,
      next ? (next.alongM - end) / 2 : Infinity,
    );
    if (roomIn < TURNS.windowMinM || roomOut < TURNS.windowMinM) return;
    // The window ends where the road runs straightest: a bend next to the corner stays a bend.
    const edge = (at: number, dir: 1 | -1, room: number): number => {
      let best = at + dir * room;
      let least = bendiness(best) - 0.02;
      for (let w = TURNS.windowMinM; w < room; w += 2.5) {
        const b = bendiness(at + dir * w);
        if (b < least) {
          least = b;
          best = at + dir * w;
        }
      }
      return best;
    };
    const fromM = edge(start, -1, roomIn);
    const toM = edge(end, 1, roomOut);
    if (offBacks(fromM, toM) < 0) return;
    const h0 = h(fromM);
    const angle = h(toM) - h0;
    if (Math.abs(wrapAngle(angle - j.turnDeg * DEG)) > 50 * DEG) return;

    let kind: Turn['kind'] = 'corner';
    let atM = (start + end) / 2;
    let knots: [number, number][];
    let radius = 0;
    const ring = j.kind === 'roundabout' ? ringKnots(atM, angle, j.exitM, clockwise) : null;
    if (ring) {
      kind = 'ring';
      knots = ring.knots;
      radius = ring.radiusM;
      if (knots[0]![0] < fromM || knots[3]![0] > toM) return;
    } else {
      if (Math.abs(angle) < TURNS.minDeg * DEG) return;
      // A road that bends all along is no corner: a smoothed one turns fastest in its middle.
      let peak = 0;
      let mid = Number.NaN;
      for (let s = fromM; s <= toM; s += 2.5) {
        peak = Math.max(peak, bendiness(s) / 10);
        if (Number.isNaN(mid) && (h(s) - h0) / angle >= 0.5) mid = s;
      }
      if (peak < (0.5 * Math.abs(angle)) / 29) return;
      if (Number.isFinite(mid)) atM = mid;
      knots = cornerKnots(atM, angle);
    }
    const turn: Turn = {
      kind,
      atM,
      fromM,
      toM,
      angle,
      trackAngle: angle,
      knots,
      junction: j,
      arms: planArms(j, angle, ownHalfM, radius),
      px: 0,
      pz: 0,
      ring: null,
      before: 0,
      trackBefore: 0,
    };
    if (ring) {
      const q = planPoint(turn, knots[1]![0]);
      const side = clockwise ? -1 : 1;
      // The middle lies to the left of the ring's own direction (right where traffic keeps left).
      turn.px = q.x - side * Math.cos(q.heading) * radius;
      turn.pz = q.z + side * Math.sin(q.heading) * radius;
      turn.ring = { radiusM: radius, clockwise, x: turn.px, z: turn.pz };
    } else {
      // Where the old and the new direction cross; a turn right round has no such point.
      turn.pz = Math.min(12, TURNS.radiusM * Math.tan(Math.min(1.3, Math.abs(angle) / 2)));
    }
    out.push(turn);
  });
  return inOrder([...out, ...backs]);
}

function inOrder(turns: Turn[]): Turn[] {
  turns.sort((a, b) => a.atM - b.atM);
  let before = 0;
  let trackBefore = 0;
  for (const t of turns) {
    t.before = before;
    t.trackBefore = trackBefore;
    before += t.angle;
    trackBefore += t.trackAngle;
  }
  return turns;
}

/** Where a rider is while turning round. */
export interface TurningRound {
  turn: Turn;
  shiftM: number;
  /** Before the turnaround, as opposed to on the way back. */
  before: boolean;
  /** How far the rider is from it (m, along the road). */
  offM: number;
}

/** How far before and after a turnaround the rider's place is smoothed, beyond half the pace (m). */
const ROUND_M = 3;

/** The layout of a road with turns at its junctions. */
export class RoadShape {
  readonly turns: readonly Turn[];
  private readonly track: RouteTrack;
  private readonly total: number;
  private readonly perLap: number;
  private readonly trackPerLap: number;
  /** Where a lap of turns begins: 0, or behind the turnaround across the start of a loop. */
  private readonly origin: number;
  private readonly p = createTrackPoint();

  private constructor(track: RouteTrack, turns: readonly Turn[]) {
    this.track = track;
    this.turns = turns;
    this.total = (track.count - 1) * track.stepM;
    const last = turns[turns.length - 1]!;
    this.perLap = last.before + last.angle;
    this.trackPerLap = last.trackBefore + last.trackAngle;
    this.origin = track.loop && last.kind === 'back' ? Math.max(0, last.toM - this.total) : 0;
  }

  /** The shape of a route, or null when it neither turns at a known junction nor turns round. */
  static of(
    track: RouteTrack,
    junctions: readonly SceneryJunction[] | null | undefined,
    ownHalfM: number,
  ): RoadShape | null {
    const turns = buildTurns(track, junctions ?? null, ownHalfM);
    return turns.length > 0 ? new RoadShape(track, turns) : null;
  }

  private lapOf(s: number): number {
    if (!this.track.loop || this.total <= 0) return 0;
    const lap = Math.floor((s - this.origin) / this.total);
    // A loop turned round at its start: the ride begins on the way out, having turned.
    return this.origin > 0 ? Math.max(0, lap) : lap;
  }

  /** Index of the last turn whose window begins at or before `s` (route distance), or −1. */
  private lastBefore(s: number): number {
    let lo = -1;
    let hi = this.turns.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.turns[mid]!.fromM <= s) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Heading without the turns (radians, unwrapped). */
  bendAt(s: number): number {
    if (s < this.origin) return sampleTrack(this.track, this.origin, this.p).headingRad;
    const lap = this.lapOf(s);
    const at = s - lap * this.total;
    const i = this.lastBefore(at);
    const laps = lap * this.trackPerLap;
    if (i < 0) return sampleTrack(this.track, s, this.p).headingRad - laps;
    const t = this.turns[i]!;
    if (at < t.toM) {
      const from = sampleTrack(this.track, t.fromM, this.p).headingRad;
      return from + lap * lapTurn(this.track) - t.trackBefore - laps;
    }
    return sampleTrack(this.track, s, this.p).headingRad - t.trackBefore - t.trackAngle - laps;
  }

  /** What the turns have added to the heading up to `s`. */
  turnAt(s: number): number {
    const lap = this.lapOf(s);
    const at = s - lap * this.total;
    const i = this.lastBefore(at);
    if (i < 0) return lap * this.perLap;
    const t = this.turns[i]!;
    return lap * this.perLap + t.before + profileAt(t, at);
  }

  /** Whether `s` lies on the first metres of a loop that is turned round at its start. */
  setsOutAt(s: number): boolean {
    return s < this.origin;
  }

  /** The turnaround the rider is at, with a view that turns over `paceM`; null elsewhere. */
  turningRound(d: number, paceM: number): TurningRound | null {
    const h = paceM / 2;
    let found: TurningRound | null = null;
    this.forEachIn(d - 1, d + 1, (turn, shiftM) => {
      const u = d - turn.atM - shiftM;
      if (turn.kind !== 'back' || Math.abs(u) >= h + ROUND_M) return;
      // Slowing down along the road, over to the other lane, and away again.
      const offM = Math.abs(u) < h ? (u * u) / (2 * h) + h / 2 : Math.abs(u);
      found = { turn, shiftM, before: u < 0, offM };
    });
    return found;
  }

  /** The first turnaround that is not behind `d`, or null when it is further than `rangeM`. */
  nextBack(d: number, rangeM: number): { turn: Turn; atM: number } | null {
    let found: { turn: Turn; atM: number } | null = null;
    this.forEachIn(d, d + rangeM, (turn, shift) => {
      const atM = turn.atM + shift;
      if (turn.kind === 'back' && !found && atM >= d && atM <= d + rangeM) found = { turn, atM };
    });
    return found;
  }

  /** Mean of turnAt over [from, to], exact. */
  meanTurn(from: number, to: number): number {
    if (to - from < 1e-6) return this.turnAt(from);
    return (this.areaTo(to) - this.areaTo(from)) / (to - from);
  }

  private areaTo(s: number): number {
    const lap = this.lapOf(s);
    const at = s - lap * this.total;
    let area = 0;
    for (const t of this.turns) {
      if (t.fromM > at) break;
      area += profileArea(t, at);
    }
    // Whole laps (from where a lap of turns begins): each adds its own turns to everything after it.
    if (lap !== 0) {
      let one = 0;
      for (const t of this.turns) one += profileArea(t, this.origin + this.total);
      area +=
        lap * one + this.perLap * (this.total * ((lap * (lap - 1)) / 2) + lap * (at - this.origin));
    }
    return area;
  }

  /** Heading as laid out. */
  headingAt(s: number): number {
    return this.bendAt(s) + this.turnAt(s);
  }

  /** Calls `fn` for the turns whose windows meet [from, to], with the shift to that lap. */
  forEachIn(from: number, to: number, fn: (t: Turn, shiftM: number) => void): void {
    const first = this.lapOf(from);
    const last = this.track.loop ? this.lapOf(to) : 0;
    for (let lap = first; lap <= last; lap++) {
      const shift = lap * this.total;
      for (const t of this.turns) if (t.toM + shift >= from && t.fromM + shift <= to) fn(t, shift);
    }
  }
}

/** Over how many metres the view turns at a speed. */
export const paceFor = (speedMps: number): number =>
  Math.min(TURNS.paceMaxM, Math.max(TURNS.paceMinM, Math.max(0, speedMps) * TURNS.paceS));

/**
 * The direction the turns add to the camera at `d`: the turns themselves, averaged over `paceM`
 * metres around a point just ahead. It starts to turn shortly before the rider does and is done
 * shortly after; for a corner it only ever turns one way.
 */
export const cameraTurn = (shape: RoadShape, d: number, paceM: number): number =>
  shape.meanTurn(d + 1.5 - paceM / 2, d + 1.5 + paceM / 2);

/**
 * Keeps the pace of the view constant through a turn: a rider who slows down or stops in the
 * middle of it does not turn the view by that.
 */
export class TurnPace {
  private pace = TURNS.paceMinM as number;

  at(shape: RoadShape, d: number, speedMps: number): number {
    let turning = false;
    const reach = (TURNS.paceMaxM * TURNS.backPace) / 2 + 2;
    let back = 1;
    shape.forEachIn(d - 60, d + 60, (t, shift) => {
      if (t.kind === 'back') back = TURNS.backPace;
      if (d > arcStart(t) + shift - reach && d < arcEnd(t) + shift + reach) turning = true;
    });
    if (!turning) this.pace = paceFor(speedMps) * back;
    return this.pace;
  }

  /** After a jump along the route. */
  reset(speedMps: number): void {
    this.pace = paceFor(speedMps);
  }
}

/** Route distances at which the strip needs a boundary so that the arcs are round. */
export function arcBoundaries(t: Turn, shiftM: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < t.knots.length; i++) {
    const [s0, h0] = t.knots[i - 1]!;
    const [s1, h1] = t.knots[i]!;
    const n = Math.max(2, Math.ceil(Math.abs(h1 - h0) / 0.2));
    for (let j = 0; j < n; j++) out.push(shiftM + s0 + ((s1 - s0) * j) / n);
  }
  out.push(shiftM + arcEnd(t));
  return out;
}

/**
 * How far to the side the land beside the road at `s` reaches before it is the land beside the
 * road on the other side of the turn: on the inside of a corner the two share it along the
 * line that halves the angle. Infinity on the outside.
 */
export function insideReach(t: Turn, s: number, side: 1 | -1): number {
  // Turning right round, both sides are those of one straight road.
  if (t.kind === 'back') return Infinity;
  if (Math.abs(t.angle) < 20 * DEG || t.angle > 0 !== side > 0) return Infinity;
  const half = Math.max(0.05, (Math.PI - Math.min(Math.PI, Math.abs(t.angle))) / 2);
  return Math.max(0, Math.abs(s - t.atM)) * Math.tan(half);
}

/** Position in the plan of a point `lateralM` right of the road at `s`. */
export function planOffset(t: Turn, s: number, lateralM: number): { x: number; z: number } {
  const q = planPoint(t, s);
  return { x: q.x + Math.cos(q.heading) * lateralM, z: q.z - Math.sin(q.heading) * lateralM };
}

/**
 * Whether something at `s`, `lateralM`, with `marginM` around it stands on a road of the
 * junction (or inside its ring); its own road beside it does not count, that is what
 * `lateralM` is for.
 */
export function onJunction(t: Turn, s: number, lateralM: number, marginM: number): boolean {
  const q = planOffset(t, s, lateralM);
  return onPlan(t, q.x, q.z, marginM, s < t.atM ? 'in' : 'out');
}

/** The same for a point of the plan; `except`: the road that does not count. */
export function onPlan(
  t: Turn,
  x: number,
  z: number,
  marginM: number,
  except: 'in' | 'out' | null = null,
): boolean {
  const dx = x - t.px;
  const dz = z - t.pz;
  if (t.ring && Math.hypot(dx, dz) < t.ring.radiusM + 3.4 + marginM) return true;
  for (const a of t.arms) {
    if (a.own && (a.own === except || t.kind === 'back')) continue;
    if (a.course) {
      for (let i = 1; i < a.course.length; i++) {
        const [p, r] = [a.course[i - 1]!, a.course[i]!];
        if (distanceTo(dx, dz, p.x, p.z, r.x, r.z) < a.halfM + marginM) return true;
      }
      continue;
    }
    const along = dx * Math.sin(a.angle) + dz * Math.cos(a.angle);
    const across = dx * Math.cos(a.angle) - dz * Math.sin(a.angle);
    if (along > -a.halfM && along < a.lengthM && Math.abs(across) < a.halfM + marginM) return true;
  }
  return false;
}
