/**
 * Other riders who come the other way on a road that is ridden back after a turnaround
 * (docs/rendering.md, "Oncoming riders"): where they are between two samples, and on the rider's
 * own leg. Who is oncoming is decided by the route package (`oncoming`). Pure.
 */
import { oncoming, type Oncoming, type RouteTrack } from '@freilauf/routes';
import { otherLateralM, ROAD } from './roadMath';
import { clamp01, ramp } from './roadOrder';
import { groupOffset, type PlacedRider, SCENE_GROUP_RANGE_M } from './sceneMath';

/** A rider on the same route, as the last sample has them. */
export interface SampledRider {
  id: string;
  /** Route distance, counted on over laps (m). */
  distanceM: number;
  speedMps: number;
}

/** They are in the picture until they are this far past the rider (m): the lens is behind them. */
export const PAST_M = 4.6;
/** Further off than this a new sample is a jump (m). */
const SNAP_M = 25;
const RUN_ON_S = 1;
const FOLLOW_S = 0.5;

/** Everybody who comes the other way, by id; two riders close in at the speed of both. */
export class OncomingRiders {
  #sampled: readonly SampledRider[] = [];
  #sampledMs = 0;
  readonly #at = new Map<string, number>();

  setLive(riders: readonly SampledRider[], nowMs: number): void {
    this.#sampled = riders;
    this.#sampledMs = nowMs;
    for (const id of [...this.#at.keys()])
      if (!riders.some((r) => r.id === id)) this.#at.delete(id);
  }

  /** `still`: nothing runs on between two samples (paused, reduced motion). */
  update(
    track: RouteTrack | null,
    meM: number,
    nowMs: number,
    dt: number,
    still: boolean,
    pastM = PAST_M,
  ): ReadonlyMap<string, Oncoming> {
    const on = still ? 0 : Math.max(0, Math.min(RUN_ON_S, (nowMs - this.#sampledMs) / 1000));
    const found = new Map<string, Oncoming>();
    for (const r of this.#sampled) {
      const goal = r.distanceM + r.speedMps * on;
      let at = this.#at.get(r.id);
      if (at === undefined || still || Math.abs(goal - at) > SNAP_M) at = goal;
      else {
        at += r.speedMps * dt;
        at += (goal - at) * (1 - Math.exp(-dt / FOLLOW_S));
      }
      this.#at.set(r.id, at);
      const o = track ? oncoming(track, meM, at, pastM) : null;
      if (o) found.set(r.id, o);
    }
    return found;
  }
}

/** What makes another picture of them when motion is reduced. */
export const oncomingKey = (found: ReadonlyMap<string, Oncoming>): string =>
  [...found].map(([id, o]) => `${id}@${Math.round(o.aheadM)}`).join(' ');

/** Turning round takes them this much road: over to the other lane (m). */
const ACROSS_M = 7;

/**
 * Road view: metres right of the middle of the road. They keep to their own right, which is the
 * left of the picture; whoever has just turned is on the way over from the rider's lane.
 */
export function oncomingLateralM(id: string, o: Oncoming): number {
  const spread = (otherLateralM(id) - ROAD.riderBaseM) * 0.6;
  const lane = -(ROAD.riderBaseM + 0.15 + spread);
  if (!o.turned) return lane;
  const over = ramp(o.otherTurnM, 0, ACROSS_M);
  return otherLateralM(id) + (lane - otherLateralM(id)) * over;
}

/** Just turned round, they are still seen from the side, riding across the road. */
export const ridesAcross = (o: Oncoming): boolean => o.turned && o.otherTurnM < ACROSS_M * 0.7;

/**
 * Road view: nobody is drawn on the other lane while the rider is turning on to it, and they come
 * (and go) over the last metres before.
 */
export const oncomingAlpha = (o: Oncoming): number => ramp(o.ownTurnM, 21, 27);

/** Side view: once past, they leave the picture over this distance (m). */
export const SIDE_PAST_M = 16;

/**
 * Side view: the riders as placed there, those who come the other way where they are met. They
 * come in over the right edge, and out over the left one. They are drawn first, being furthest away.
 */
export function withOncoming(
  placed: readonly PlacedRider[],
  found: ReadonlyMap<string, Oncoming>,
): readonly PlacedRider[] {
  if (found.size === 0) return placed;
  return placed
    .map((p): PlacedRider => {
      const o = found.get(p.id);
      if (!o) return p;
      const { aheadM } = o;
      return {
        ...p,
        gapM: aheadM,
        offset: groupOffset(aheadM),
        onRoad: aheadM <= SCENE_GROUP_RANGE_M && aheadM > -SIDE_PAST_M,
        oncoming: {
          facing: o.turned ? 1 - 2 * ramp(o.otherTurnM, 0, ACROSS_M) : -1,
          outM: clamp01(-aheadM / SIDE_PAST_M) ** 2,
          // The rider has just turned: they ride into the picture instead of standing in it.
          inM: o.turned ? 0 : (1 - ramp(o.ownTurnM, 0, 25)) ** 2,
        },
      };
    })
    .sort(
      (a, b) => Number(!!b.oncoming) - Number(!!a.oncoming) || Math.abs(b.gapM) - Math.abs(a.gapM),
    );
}
