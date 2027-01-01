/**
 * What stands beside a road that is ridden back after a turnaround (docs/routes.md). Building the
 * surroundings puts a thing once per stretch of road it can be seen from, and near a turnaround
 * the way there and the way back are one stretch: a house would be there on the way out and gone
 * on the way back. Here it gets its place on the other way too, on the other side of the road.
 * Done on the finished model, so surroundings stored by older versions gain from it as well.
 */
import { headingAt, pointAt } from './query';
import { lowerBound, type SceneryModel } from './scenery';
import { type Turnaround, turnarounds } from './turnaround';
import type { RouteTrack } from './types';

/** Up to this far from a turnaround (m): twice the furthest thing beside the road, and more. */
const REACH_M = 480;
/** The road is ridden back as long as both ways are this near (m). */
const SAME_ROAD_M = 20;
/** Nearer than this to the turnaround a thing is seen from both ways (m). */
const HERE_M = 6;
/** Something of the same kind this near is the thing itself (m). */
const SAME_M = 10;

interface Placed {
  alongM: number;
  offsetM: number;
  kind: string;
}

const cache = new WeakMap<SceneryModel, { of: readonly Turnaround[]; model: SceneryModel }>();

/** The surroundings with everything near a turnaround on both ways; the same object if it was. */
export function bothWays(model: SceneryModel, track: RouteTrack): SceneryModel {
  const of = turnarounds(track);
  let out = cache.get(model);
  if (out?.of !== of) {
    const backs = of.map((t) => ({ t, reachM: ridden(track, t) }));
    out = { of, model: backs.length > 0 ? complete(model, track, backs) : model };
    cache.set(model, out);
  }
  return out.model;
}

/** How far the road is ridden back. */
function ridden(track: RouteTrack, { atM, halfM }: Turnaround): number {
  const room = track.loop ? track.totalDistanceM / 2 : Math.min(atM, track.totalDistanceM - atM);
  let u = 0;
  while (u < Math.min(REACH_M, room)) {
    const a = pointAt(track, atM - u);
    const b = pointAt(track, atM + u);
    if (u > Math.max(40, halfM) && Math.hypot(a.x - b.x, a.y - b.y) > SAME_ROAD_M) break;
    u += 10;
  }
  return Math.min(u, room);
}

function complete(
  model: SceneryModel,
  track: RouteTrack,
  backs: { t: Turnaround; reachM: number }[],
): SceneryModel {
  const total = track.totalDistanceM;
  // Unit vector to the right of the road, off the metres where the track's heading swings round.
  const frame = (t: Turnaround, u: number) => {
    const p = pointAt(track, t.atM + u);
    const h = headingAt(track, t.atM + Math.sign(u) * Math.max(Math.abs(u), t.halfM));
    return { x: p.x, y: p.y, rx: Math.cos(h), ry: -Math.sin(h) };
  };
  const wrap = (s: number): number => (track.loop ? ((s % total) + total) % total : s);
  const mirrored = <T extends Placed>(list: readonly T[], halfM: (t: T) => number): T[] => {
    const added: T[] = [];
    for (const { t, reachM } of backs)
      for (const o of list) {
        let u = o.alongM - t.atM;
        if (track.loop) u -= Math.round(u / total) * total;
        if (Math.abs(u) < HERE_M || Math.abs(u) > reachM) continue;
        const a = frame(t, u);
        const b = frame(t, -u);
        const x = a.x + a.rx * o.offsetM - b.x;
        const y = a.y + a.ry * o.offsetM - b.y;
        // Never nearer to the road than it is on the way it was found on.
        const side = o.offsetM < 0 ? 1 : -1;
        const across = side * (x * b.rx + y * b.ry);
        const offsetM = side * Math.max(across, Math.min(Math.abs(o.offsetM), 6 + halfM(o)));
        const alongM = wrap(t.atM - u);
        const there = (q: Placed): boolean =>
          q.kind === o.kind &&
          Math.abs(q.alongM - alongM) < SAME_M &&
          Math.abs(q.offsetM - offsetM) < SAME_M;
        const first = lowerBound(list, alongM - SAME_M, (q) => q.alongM);
        let found = added.some(there);
        for (let i = first; !found && i < list.length; i++) {
          if (list[i]!.alongM > alongM + SAME_M) break;
          found = there(list[i]!);
        }
        if (!found) added.push({ ...o, alongM, offsetM });
      }
    return added.length > 0
      ? [...list, ...added].sort((p, q) => p.alongM - q.alongM)
      : (list as T[]);
  };
  const point = (): number => 0;
  const d = model.details;
  return {
    ...model,
    buildings: mirrored(model.buildings, (b) => b.depthM / 2),
    details: d && {
      ...d,
      trees: mirrored(d.trees, point),
      sights: mirrored(d.sights, point),
      furniture: mirrored(d.furniture, point),
    },
  };
}
