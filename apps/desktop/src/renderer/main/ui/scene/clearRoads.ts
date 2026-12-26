/**
 * Houses keep off the side roads (docs/rendering.md). A house is stored as a box in the frame of
 * the ridden road, a little larger than it is when it stands askew, and one mapped at the very
 * edge of the road was moved back from it. So it can end up on a road that leaves the ridden one,
 * which then seems to run into it. Such a house moves aside, gets smaller or goes.
 *
 * Works on what is drawn (placeArms, the plan of a turn), so it also mends surroundings stored by
 * older versions. Pure; done once per route.
 */
import { lowerBound, type SceneryBuilding } from '@freilauf/routes';
import { onArm, type PlacedArm, TURN_REACH_M } from './roadScenery';
import { onJunction, onPlan, planOffset, type RoadShape } from './roadTurns';

/** Free room between a side road and a house (m). */
export const HOUSE_CLEAR_M = 1;
/** A side road and the houses at it reach this far along the ridden road (m). */
const REACH_M = 160;
/** Points of the footprint that are looked at are this far apart at most (m). */
const STEP_M = 2;

/** Whether any part of the house stands on a side road or a road of a junction. */
export function houseOnRoad(
  b: SceneryBuilding,
  arms: readonly PlacedArm[],
  shape: RoadShape | null,
  marginM = HOUSE_CLEAR_M,
): boolean {
  const near: PlacedArm[] = [];
  for (let i = lowerBound(arms, b.alongM - REACH_M, (a) => a.atM); i < arms.length; i++) {
    if (arms[i]!.atM > b.alongM + REACH_M) break;
    near.push(arms[i]!);
  }
  const turns = (shape?.turns ?? []).filter((t) => Math.abs(t.atM - b.alongM) < REACH_M);
  if (near.length === 0 && turns.length === 0) return false;
  // Next to a turn a house is drawn square to its road (SceneryFrame.update).
  const rigid = turns.find((t) => Math.abs(t.atM - b.alongM) < TURN_REACH_M);
  const n = Math.max(1, Math.ceil(b.lengthM / STEP_M));
  const m = Math.max(1, Math.ceil(b.depthM / STEP_M));
  for (let i = 0; i <= n; i++)
    for (let k = 0; k <= m; k++) {
      const e = (i / n - 0.5) * b.lengthM;
      const o = (k / m - 0.5) * b.depthM;
      const s = b.alongM + e;
      const lat = b.offsetM + o;
      if (near.some((a) => onArm(a, s, lat, marginM))) return true;
      if (rigid) {
        const c = planOffset(rigid, b.alongM, b.offsetM);
        const h = b.alongM < rigid.atM ? 0 : rigid.angle;
        const x = c.x + Math.sin(h) * e + Math.cos(h) * o;
        const z = c.z + Math.cos(h) * e - Math.sin(h) * o;
        if (onPlan(rigid, x, z, marginM)) return true;
      }
      if (turns.some((t) => t !== rigid && onJunction(t, s, lat, marginM))) return true;
    }
  return false;
}

/** What to try with a house in the way, the smallest change first. */
const TRIES = [1, 0.8, 0.6]
  .flatMap((scale) =>
    [0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10, 12, -12].flatMap((along) =>
      [0, 3, 6, 9].map((out) => ({ along, out, scale })),
    ),
  )
  .sort((a, b) => cost(a) - cost(b));

function cost(t: { along: number; out: number; scale: number }): number {
  return Math.abs(t.along) + t.out + (1 - t.scale) * 25;
}

const apart = (a: SceneryBuilding, b: SceneryBuilding): boolean =>
  Math.abs(a.alongM - b.alongM) >= (a.lengthM + b.lengthM) / 2 ||
  Math.abs(a.offsetM - b.offsetM) >= (a.depthM + b.depthM) / 2;

/** The houses (sorted by alongM) with none on a side road; the same list when none was. */
export function clearSideRoads<T extends SceneryBuilding>(
  houses: readonly T[],
  arms: readonly PlacedArm[],
  shape: RoadShape | null,
): readonly T[] {
  const inWay = new Set<T>();
  if (arms.length > 0 || shape)
    for (const b of houses) if (houseOnRoad(b, arms, shape)) inWay.add(b);
  if (inWay.size === 0) return houses;
  const out = houses.filter((b) => !inWay.has(b));
  const placed: T[] = [];
  for (const b of inWay) {
    const from = lowerBound(out, b.alongM - 150, (q) => q.alongM);
    const to = lowerBound(out, b.alongM + 150, (q) => q.alongM);
    const others = [...out.slice(from, to), ...placed];
    const side = b.offsetM < 0 ? -1 : 1;
    for (const t of TRIES) {
      const depthM = b.depthM * t.scale;
      // A smaller one keeps the wall that faces the road.
      const offsetM = b.offsetM + side * (t.out - (b.depthM - depthM) / 2);
      const moved: T = {
        ...b,
        alongM: b.alongM + t.along,
        offsetM,
        lengthM: b.lengthM * t.scale,
        depthM,
      };
      // Houses that touch in the map may still do so.
      const crowds = others.some((q) => !apart(moved, q) && apart(b, q));
      if (crowds || houseOnRoad(moved, arms, shape)) continue;
      placed.push(moved);
      break;
    }
  }
  return [...out, ...placed].sort((a, b) => a.alongM - b.alongM);
}
