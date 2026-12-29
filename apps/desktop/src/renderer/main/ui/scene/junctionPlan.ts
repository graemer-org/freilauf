/**
 * The ground plan of a junction the route turns off at (docs/rendering.md): its asphalt with
 * rounded corners between the roads, and its kerbs, seen from above in the frame of the turn
 * (roadTurns.ts). Pure; the canvas layer puts it into the picture.
 */
import { ROAD } from './roadMath';
import { armPoint, type PlanArm, planPoint, type Turn } from './roadTurns';

/** A point of the plan; `leg` and `u` tell which road it lies on and how far out (for its height). */
export interface PlanPoint {
  x: number;
  z: number;
  leg: number;
  u: number;
}

export interface PlanLeg {
  arm: PlanArm;
  /** From here on it is a plain straight road (m from the middle). */
  reachM: number;
}

export interface JunctionPlan {
  legs: PlanLeg[];
  /** The asphalt as one area, and the same with its verge. */
  asphalt: PlanPoint[][];
  verge: PlanPoint[][];
  /** Lines along its edge, the asphalt on their right. */
  kerbs: PlanPoint[][];
  /**
   * Its outline as two more sets of areas, one a line's width inside the other: the first in the
   * colour of the line, the second in that of the asphalt again. Null: `kerbs` has it all.
   */
  edge: [PlanPoint[][], PlanPoint[][]] | null;
  /** The middle of a roundabout. */
  island: PlanPoint[] | null;
  /** The part of the ridden road the plan stands for (route distance, in the turn's lap). */
  fromM: number;
  toM: number;
}

/** How far the kerb starts to curve before the corner (m). */
const CUT_M = 4;

const at = (t: Turn, leg: number, a: PlanArm, u: number, across: number): PlanPoint => {
  const q = armPoint(a, u, across);
  return { x: t.px + q.x, z: t.pz + q.z, leg, u };
};

const turnFrom = (a: number, b: number): number => {
  const d = (b - a) % (2 * Math.PI);
  return d <= 1e-6 ? d + 2 * Math.PI : d;
};

function cornerPlan(t: Turn): JunctionPlan {
  const legs: PlanLeg[] = t.arms
    .map((arm) => ({ arm, reachM: 0 }))
    .sort((p, q) => turnFrom(0, p.arm.angle) - turnFrom(0, q.arm.angle));
  const outline = (grow: number, set: boolean): { area: PlanPoint[]; kerbs: PlanPoint[][] } => {
    // Between each road and the next one clockwise: its right edge, the corner, the other's left.
    const corners = legs.map((A, i) => {
      const j = (i + 1) % legs.length;
      const B = legs[j]!;
      const gap = turnFrom(A.arm.angle, B.arm.angle);
      const hA = A.arm.halfM + grow;
      const hB = B.arm.halfM + grow;
      const sin = Math.sin(gap);
      const cos = Math.cos(gap);
      const flat = Math.abs(sin) < 0.12;
      const clamp = (v: number): number => Math.max(-9, Math.min(18, v));
      const tA = flat ? 0 : clamp((hB + hA * cos) / sin);
      const tB = flat ? 0 : clamp((hA + hB * cos) / sin);
      const uA = Math.max(tA + CUT_M, 2.5);
      const uB = Math.max(tB + CUT_M, 2.5);
      if (set) {
        A.reachM = Math.max(A.reachM, uA + 0.5);
        B.reachM = Math.max(B.reachM, uB + 0.5);
      }
      const p0 = at(t, i, A.arm, uA, hA);
      const p2 = at(t, j, B.arm, uB, -hB);
      const pA = at(t, i, A.arm, tA, hA);
      const pB = at(t, j, B.arm, tB, -hB);
      const p1 = { x: (pA.x + pB.x) / 2, z: (pA.z + pB.z) / 2 };
      const line: PlanPoint[] = [p0];
      const n = 7;
      if (!flat)
        for (let k = 1; k < n; k++) {
          const v = k / n;
          const w = 1 - v;
          line.push({
            x: w * w * p0.x + 2 * w * v * p1.x + v * v * p2.x,
            z: w * w * p0.z + 2 * w * v * p1.z + v * v * p2.z,
            leg: v < 0.5 ? i : j,
            u: v < 0.5 ? uA * (1 - 2 * v) : uB * (2 * v - 1),
          });
        }
      line.push(p2);
      return { line, i, j, hA, hB };
    });
    const area: PlanPoint[] = [];
    const kerbs: PlanPoint[][] = [];
    for (const c of corners) {
      const A = legs[c.i]!;
      const B = legs[c.j]!;
      const full = [
        at(t, c.i, A.arm, A.reachM, c.hA),
        ...c.line,
        at(t, c.j, B.arm, B.reachM, -c.hB),
      ];
      area.push(...full);
      kerbs.push(full);
    }
    return { area, kerbs };
  };
  outline(0, true);
  const road = outline(0, false);
  const verge = outline(ROAD.vergeM, false);
  const s0 = t.knots[0]![0];
  const s1 = t.knots[t.knots.length - 1]![0];
  // Turning right round, the way in is the way out.
  const reach = (own: 'in' | 'out'): number =>
    (legs.find((l) => l.arm.own === own) ?? legs.find((l) => l.arm.own === 'in')!).reachM;
  return {
    legs,
    asphalt: [road.area],
    verge: [verge.area],
    edge: null,
    kerbs: road.kerbs,
    island: null,
    fromM: s0 + t.pz - reach('in'),
    toM: s1 - t.pz + reach('out'),
  };
}

/** Radius of the kerb between a road and the ring (m). */
const FILLET_M = 8;

function ringPlan(t: Turn): JunctionPlan {
  const ring = t.ring!;
  const outer = ring.radiusM + 3.4;
  const [s0, sIn, sOut, s1] = t.knots.map((k) => k[0]) as [number, number, number, number];
  const circle = (r: number): PlanPoint[] => {
    const n = 80;
    return Array.from({ length: n + 1 }, (_, i) => {
      const b = (i / n) * 2 * Math.PI;
      return { x: ring.x + Math.sin(b) * r, z: ring.z + Math.cos(b) * r, leg: -1, u: 0 };
    });
  };
  // Where the kerb leaves the straight edge of a road: touching that and the ring.
  const leaves = (halfM: number): number =>
    Math.sqrt(Math.max(1, (outer + FILLET_M) ** 2 - (halfM + FILLET_M) ** 2));
  const legs: PlanLeg[] = t.arms
    .filter((a) => !a.own)
    .map((arm) => ({ arm, reachM: leaves(arm.halfM) }));
  // A road's mouth, grown by `grow`: the kerbs keep their centres, so all outlines are parallel.
  const mouth = (arm: PlanArm, leg: number, grow: number): PlanPoint[] => {
    const u = leaves(arm.halfM);
    const v = arm.halfM + FILLET_M;
    const r = FILLET_M - grow;
    const to = Math.atan2(v, u);
    const side = (sign: number): PlanPoint[] =>
      Array.from({ length: 9 }, (_, i) => {
        // From straight across the road's edge round to the ring's middle.
        const b = ((Math.PI / 2 - to) * i) / 8;
        return at(t, leg, arm, u - Math.sin(b) * r, sign * (v - Math.cos(b) * r));
      });
    const right = side(1);
    const left = side(-1);
    return [...right, at(t, leg, arm, 0, 0), ...left.reverse()];
  };
  // The ridden road on its way in and out.
  const own = (from: number, to: number, grow: number): PlanPoint[] => {
    const side = (lat: number): PlanPoint[] =>
      Array.from({ length: 15 }, (_, i) => {
        const q = planPoint(t, from + ((to - from) * i) / 14);
        return {
          x: q.x + Math.cos(q.heading) * lat,
          z: q.z - Math.sin(q.heading) * lat,
          leg: -1,
          u: 0,
        };
      });
    const h = ROAD.halfWidthM + grow;
    return [...side(h), ...side(-h).reverse()];
  };
  // Everything grown by so much, as shapes that overlap: drawn one after the other in one
  // colour, only their common outline shows.
  const shapes = (grow: number): PlanPoint[][] => [
    circle(outer + grow),
    ...legs.map(({ arm }, i) => mouth(arm, i, grow)),
    ...t.arms.filter((a) => a.own).map((arm) => mouth(arm, -1, grow)),
    own(s0, Math.min(sIn + 2, sOut), grow),
    own(Math.max(sOut - 2, sIn), s1, grow),
  ];
  const inner = circle(ring.radiusM - 3.4);
  // The ridden road begins and ends where its own mouths do.
  const end = planPoint(t, s1);
  const out = (end.x - t.px) * Math.sin(end.heading) + (end.z - t.pz) * Math.cos(end.heading);
  const reach = leaves(ROAD.halfWidthM);
  return {
    legs,
    asphalt: shapes(0),
    verge: shapes(ROAD.vergeM),
    edge: [shapes(-ROAD.edgeInsetM), shapes(-ROAD.edgeInsetM - ROAD.edgeWidthM)],
    kerbs: [[...inner].reverse()],
    island: inner,
    fromM: Math.min(s0, s0 + t.pz - reach),
    toM: Math.max(s1, s1 - out + reach),
  };
}

const plans = new WeakMap<Turn, JunctionPlan>();

/** The plan of a turn (worked out once). */
export function junctionPlan(t: Turn): JunctionPlan {
  let p = plans.get(t);
  if (!p) {
    p = t.ring ? ringPlan(t) : cornerPlan(t);
    plans.set(t, p);
  }
  return p;
}
