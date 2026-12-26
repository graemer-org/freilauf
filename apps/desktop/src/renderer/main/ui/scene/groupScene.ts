/**
 * Simulated groups in the ride scenes (docs/drafting.md): where their riders are between two
 * samples of the live state, in both views. Pure. All of them together carry one label, which
 * says that they are simulated.
 */
import type { GroupKind, PassingGroupLive } from '../../../../shared/drafting';
import { GROUP_LABEL } from '../../../../shared/drafting';
import { RIGHT_M } from '../../../core/passingGroups';
import { SLOPE_PLAY } from '../scenePlace';
import { crankRate, integrateAngle, wheelRate } from './sceneMath';

export interface GroupSceneRider {
  /** Metres ahead (+) or behind (−) of the rider, and right of the usual line. */
  gapM: number;
  sideM: number;
  crank: number;
  wheel: number;
  /** Which of the jersey colours; the same for the helmet, and which of the skins. */
  jersey: number;
  helmet: number;
  skin: number;
  /** Taller or smaller than the drawn figure. */
  size: number;
}

export interface GroupSceneFrame {
  seq: number;
  kind: GroupKind;
  label: string;
  alpha: number;
  /** The front rider first. */
  riders: GroupSceneRider[];
}

/** The longest a sample is run on (s): it comes four times a second. */
const RUN_ON_S = 0.6;
/** How fast the picture follows a new sample (s). */
const FOLLOW_S = 0.25;
/** The colours of the palette's coats that make a jersey (the third is a grey). */
const JERSEYS = [0, 1, 3] as const;

/** A chain gang rides in one jersey, the others in what they have. */
export function jerseyOf(kind: GroupKind, tone: number, i: number): number {
  const first = Math.floor(tone * JERSEYS.length);
  return JERSEYS[(first + (kind === 'chainGang' ? 0 : i)) % JERSEYS.length]!;
}

/**
 * Who they are, so that nobody is another's double: a skin, a height, and in a chain gang, where
 * the club's jersey is the same for all, a helmet of their own.
 */
export function looksOf(
  kind: GroupKind,
  tone: number,
  i: number,
): Pick<GroupSceneRider, 'jersey' | 'helmet' | 'skin' | 'size'> {
  const jersey = jerseyOf(kind, tone, i);
  const at = i + Math.floor(tone * 7);
  return {
    jersey,
    helmet: kind === 'chainGang' ? HELMETS[at % HELMETS.length]! : jersey,
    skin: SKINS[at % SKINS.length]!,
    size: SIZES[at % SIZES.length]!,
  };
}
const HELMETS = [2, 1, 0, 3] as const;
const SKINS = [0, 1, 0, 2, 1] as const;
const SIZES = [1, 0.94, 1.03, 0.97, 0.92, 1.01] as const;

export const groupLabel = (kind: GroupKind): string => `${GROUP_LABEL[kind]} (simulated)`;

export class GroupSceneState {
  #live: PassingGroupLive | null = null;
  #sampledMs = 0;
  #closingMps = 0;
  #frame: GroupSceneFrame | null = null;

  setLive(group: PassingGroupLive | null | undefined, speedMps: number, nowMs: number): void {
    this.#live = group ?? null;
    this.#sampledMs = nowMs;
    this.#closingMps = group ? group.speedMps - speedMps : 0;
  }

  /** `still`: nothing runs on between two samples (paused, reduced motion). */
  update(nowMs: number, dt: number, still: boolean): GroupSceneFrame | null {
    const g = this.#live;
    if (!g || g.fade <= 0) return (this.#frame = null);
    const before = this.#frame?.seq === g.seq ? this.#frame : null;
    const on = still ? 0 : Math.max(0, Math.min(RUN_ON_S, (nowMs - this.#sampledMs) / 1000));
    const share = still || !before ? 1 : 1 - Math.exp(-dt / FOLLOW_S);
    this.#frame = {
      seq: g.seq,
      kind: g.kind,
      label: groupLabel(g.kind),
      alpha: before ? before.alpha + (g.fade - before.alpha) * share : g.fade,
      riders: g.riders.map((r, i) => {
        const was = before?.riders[i];
        const goal = r.gapM + this.#closingMps * on;
        // Everyone has their own rhythm.
        const step = still ? 0 : dt;
        return {
          gapM: was
            ? was.gapM + this.#closingMps * step * (1 - share) + (goal - was.gapM) * share
            : goal,
          sideM: was ? was.sideM + (r.sideM - was.sideM) * share : r.sideM,
          crank: integrateAngle(was?.crank ?? i * 2.1, -crankRate(84 + ((i * 5) % 9)), step),
          wheel: integrateAngle(was?.wheel ?? 0, wheelRate(g.speedMps), step),
          ...looksOf(g.kind, g.tone, i),
        };
      }),
    };
    return this.#frame;
  }
}

/**
 * Road view: slower riders are overtaken as on a real road. They keep right within the lane, and
 * the rider swings out until there is room between them, however far right they steer. In the
 * picture only.
 */
const KEEP_RIGHT_M = 0.7;
const ROOM_M = 1.35;
/** How far a rider of the group is on the line of those who are overtaken (0 … 1). */
const kept = (sideM: number): number => Math.max(0, Math.min(1, sideM / RIGHT_M));

/** Where a rider of the group is drawn, metres right of the rider's usual line. */
export const drawnSideM = (sideM: number): number => sideM - KEEP_RIGHT_M * kept(sideM);

/** How far the rider swings out to the left, being `offsetM` right of the usual line. */
export function swingOutM(g: GroupSceneFrame | null, offsetM: number): number {
  let swing = 0;
  for (const r of g?.riders ?? []) {
    const near = Math.max(0, Math.min(1, (14 - Math.abs(r.gapM)) / 8));
    const need = Math.max(0, offsetM + ROOM_M - drawnSideM(r.sideM));
    swing = Math.max(swing, need * near * near * (3 - 2 * near) * kept(r.sideM));
  }
  return swing;
}

/** What makes a frame of a group another picture when motion is reduced. */
export const groupKey = (g: GroupSceneFrame | null): string =>
  g ? `${g.seq}|${g.alpha.toFixed(1)}|${g.riders.map((r) => r.gapM.toFixed(1)).join()}` : '';

/** Side view: whoever fades rides out of the picture instead, metres further on; opaque all the way. */
export function rideOutM(gapM: number, alpha: number, edgeM: number): number {
  const out = 1 - Math.max(0, Math.min(1, alpha));
  return (gapM < 0 ? -1 : 1) * out * out * (edgeM + 3);
}

const SLOPE_STEP = 0.04;
/** A side stays taken that long (s) after the last one left it. */
const LINGER_S = 5;

/**
 * Side view: who rides ahead and behind, and how steep the road is drawn, for the cards over the
 * scene (scenePlace.ts `Near`). In steps and with some delay, so that the cards do not move with
 * every gap and every change of the slope.
 */
export class NearState {
  slope = 0;
  /** Of `ahead`, `behind` and `line` (in line with the rider), those that are so. */
  near = '';
  readonly #until = new Map<string, number>();

  update(
    slope: number,
    friends: readonly { gapM: number; onRoad: boolean; ghost?: boolean }[],
    group: GroupSceneFrame | null,
    t: number,
    linger: boolean,
  ): void {
    if (Math.abs(slope - this.slope) > SLOPE_PLAY - 0.002)
      this.slope = Math.round(slope / SLOPE_STEP) * SLOPE_STEP;
    const until = this.#until;
    const seen = (gapM: number): void => {
      if (gapM >= 0) until.set('ahead', t);
      if (gapM <= 0) until.set('behind', t);
    };
    if (!linger) until.clear();
    for (const o of friends) if (o.onRoad && !o.ghost) seen(o.gapM);
    for (const r of group?.riders ?? []) seen(r.gapM);
    if (group) until.set('line', t);
    this.near = ['ahead', 'behind', 'line']
      .filter((k) => t - (until.get(k) ?? -Infinity) <= LINGER_S * 1000)
      .join(' ');
  }
}

/**
 * Side view: metres right of the own rider (as drawn, at the rider's scale) for each rider of
 * the group. Close by the picture is true to scale; further off the group is pulled towards the
 * edge of the view (`edgeM` away), while its riders keep their distances.
 */
export function sidePlaces(riders: readonly { gapM: number }[], edgeM: number): number[] {
  const near = 3;
  const pull = (gap: number): number => {
    const g = Math.abs(gap);
    const room = Math.max(0.5, edgeM - near);
    return (
      Math.sign(gap) * (g <= near ? g : near + room * (1 - Math.exp(-(g - near) / (2 * room))))
    );
  };
  const nearest = riders.reduce((a, r) => (Math.abs(r.gapM) < Math.abs(a) ? r.gapM : a), Infinity);
  if (!Number.isFinite(nearest)) return [];
  const at = pull(nearest);
  return riders.map((r) => at + (r.gapM - nearest));
}
