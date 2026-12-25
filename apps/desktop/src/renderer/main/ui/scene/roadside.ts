/**
 * Who stands where beside the road (docs/rendering.md): every fixed object reserves its place
 * once for the whole route, so that no two of them stand in each other, on a side road or in a
 * house. Pure and deterministic: the same route and surroundings give the same roadside, however
 * and wherever the rider comes to it.
 */
import {
  forEachBuildingIn,
  type SceneryModel,
  type SceneryPlace,
  type SceneryRoadFeature,
} from '@freilauf/routes';
import { ROAD } from './roadMath';
import type { GradeSign } from './routeSample';
import { placeArms, type PlacedArm } from './roadScenery';
import { insideReach, onJunction, type RoadShape } from './roadTurns';

/**
 * Objects by who yields to whom, the first never moves. A new kind of object gets a line here
 * (and a request in `Roadside`).
 */
export const PRIORITY = {
  light: 0,
  warning: 1,
  town: 2,
  grade: 3,
  street: 4,
  item: 5,
  post: 6,
  tree: 7,
} as const;
export type RoadsideKind = keyof typeof PRIORITY;

/** A place asked for: a box of road, in metres along and across it. */
export interface SlotRequest {
  id: string;
  priority: number;
  atM: number;
  /** Metres right of the road's centre. */
  lat: number;
  halfAlongM: number;
  halfAcrossM: number;
  /** Where else it could go, in order: metres along, metres further out, on the other side. */
  shifts?: readonly { along?: number; out?: number; across?: boolean }[];
}

export interface Slot {
  id: string;
  atM: number;
  lat: number;
  halfAlongM: number;
  halfAcrossM: number;
}

const meets = (a: Slot, b: Slot): boolean =>
  Math.abs(a.atM - b.atM) < a.halfAlongM + b.halfAlongM &&
  Math.abs(a.lat - b.lat) < a.halfAcrossM + b.halfAcrossM;

/**
 * Gives out the places: by priority, then along the road, then by id. Each request gets its own
 * place, or the first of its alternatives that is free, or none. `blocked` says where nothing
 * can stand at all.
 */
export function allocate(
  requests: readonly SlotRequest[],
  blocked: (slot: Slot) => boolean = () => false,
): Map<string, Slot> {
  const out = new Map<string, Slot>();
  const taken: Slot[][] = [];
  const cell = 40;
  const near = (s: Slot): Slot[] => {
    const list: Slot[] = [];
    const i = Math.floor(s.atM / cell);
    for (let c = i - 1; c <= i + 1; c++) if (c >= 0 && taken[c]) list.push(...taken[c]!);
    return list;
  };
  const sorted = [...requests].sort(
    (a, b) => a.priority - b.priority || a.atM - b.atM || (a.id < b.id ? -1 : 1),
  );
  for (const r of sorted) {
    for (const shift of [{}, ...(r.shifts ?? [])] as NonNullable<SlotRequest['shifts']>) {
      const lat = r.lat + Math.sign(r.lat) * (shift.out ?? 0);
      const slot: Slot = {
        id: r.id,
        atM: Math.max(0, r.atM + (shift.along ?? 0)),
        lat: shift.across ? -lat : lat,
        halfAlongM: r.halfAlongM,
        halfAcrossM: r.halfAcrossM,
      };
      if (blocked(slot) || near(slot).some((t) => meets(t, slot))) continue;
      out.set(r.id, slot);
      (taken[Math.max(0, Math.floor(slot.atM / cell))] ??= []).push(slot);
      break;
    }
  }
  return out;
}

export type RoadsideObject = { atM: number; lat: number; halfAcrossM: number } & (
  | { kind: 'light'; feature: SceneryRoadFeature }
  | { kind: 'warning'; warning: 'level_crossing' | 'roundabout' }
  | { kind: 'town'; place: SceneryPlace }
  | { kind: 'grade'; sign: GradeSign }
  | { kind: 'street'; name: string }
  | { kind: 'post' }
);

/** Text on a sign, in metres of height (a little larger than life). */
export const TEXT_M = { town: 0.5, grade: 0.42, street: 0.3 } as const;
/** Roughly, the width of a character for its height. */
const CHAR = 0.6;
export const plateHalfM = (text: string, textM: number): number =>
  (text.length * CHAR * textM) / 2 + textM * 0.6;

const EDGE = ROAD.halfWidthM;
const POST_EVERY_M = 50;

/** Index of the first at or beyond `m`, in a list ordered along the route. */
function firstAt(list: readonly { atM: number }[], m: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.atM < m) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The fixed objects of a route, each at its place, and what is free beside them. */
export class Roadside {
  /** In order along the route. */
  readonly objects: readonly RoadsideObject[];
  private readonly slots: Slot[];
  private readonly arms: PlacedArm[] = [];
  private readonly trees = new Map<number, boolean>();
  readonly #model: SceneryModel | null;
  readonly #shape: RoadShape | null;
  readonly #total: number;
  readonly #loop: boolean;

  constructor(
    totalM: number,
    loop: boolean,
    signs: readonly GradeSign[],
    model: SceneryModel | null,
    shape: RoadShape | null,
  ) {
    this.#model = model;
    this.#shape = shape;
    this.#total = totalM;
    this.#loop = loop;
    const requests: SlotRequest[] = [];
    const objects = new Map<string, RoadsideObject>();
    const ask = (
      kind: Exclude<RoadsideKind, 'item' | 'tree'>,
      n: number,
      r: Omit<SlotRequest, 'id' | 'priority'>,
      object: Record<string, unknown>,
    ): void => {
      const id = `${kind}-${n}`;
      requests.push({ id, priority: PRIORITY[kind], ...r });
      objects.set(id, {
        kind,
        atM: r.atM,
        lat: r.lat,
        halfAcrossM: r.halfAcrossM,
        ...object,
      } as RoadsideObject);
    };
    const turning = new Set(shape?.turns.map((t) => t.junction) ?? []);
    for (const j of model?.junctions ?? [])
      if (!turning.has(j)) this.arms.push(...placeArms(j, j.alongM));

    model?.roadFeatures.forEach((f, i) => {
      if (f.kind === 'signals')
        ask(
          'light',
          i,
          { atM: f.alongM, lat: EDGE + 0.8, halfAlongM: 3, halfAcrossM: 0.4 },
          { feature: f },
        );
      else if (f.kind !== 'crossing')
        ask(
          'warning',
          i,
          {
            atM: f.alongM,
            lat: EDGE + 0.9,
            halfAlongM: 3,
            halfAcrossM: 0.55,
            shifts: [{ along: -7 }, { out: 1.2 }, { along: -14 }],
          },
          { warning: f.kind },
        );
    });
    const away = [{ along: -8 }, { along: 8 }, { along: -16 }, { out: 1.5 }, { along: 16 }];
    model?.places.forEach((p, i) => {
      const half = plateHalfM(p.name, TEXT_M.town);
      ask(
        'town',
        i,
        {
          atM: p.alongM,
          lat: EDGE + 0.7 + half,
          halfAlongM: 4,
          halfAcrossM: half,
          shifts: [...away, { along: -24 }, { along: 24 }],
        },
        { place: p },
      );
    });
    signs.forEach((g, i) => {
      ask(
        'grade',
        i,
        {
          atM: g.atM,
          lat: EDGE + 0.4 + plateHalfM('+10 %', TEXT_M.grade),
          halfAlongM: 4,
          halfAcrossM: plateHalfM('+10 %', TEXT_M.grade),
          shifts: away,
        },
        { sign: g },
      );
    });
    (model?.junctions ?? []).forEach((j, i) => {
      if (!j.name || j.kind === 'roundabout') return;
      const side = j.arms.filter((a) => !a.continues);
      const arm = side.find((a) => a.angleDeg > 0) ?? side[0];
      if (!arm) return;
      const half = plateHalfM(j.name, TEXT_M.street);
      const turn = shape?.turns.find((t) => t.junction === j);
      // At the corner behind the side road; after a turn, opposite where the rider comes from.
      const sign = turn ? (turn.angle > 0 ? -1 : 1) : arm.angleDeg > 0 ? 1 : -1;
      const base = turn ? turn.atM + 10 : j.alongM + arm.widthM / 2 + 3;
      ask(
        'street',
        i,
        {
          atM: base,
          lat: sign * (EDGE + 0.8 + half),
          halfAlongM: 3,
          halfAcrossM: half,
          shifts: [
            { along: 4 },
            { out: 1.5 },
            { across: true },
            { along: 8 },
            { along: 4, across: true },
            { along: -18 },
            { along: -18, across: true },
          ],
        },
        { name: j.name },
      );
    });
    for (let i = 0; i * POST_EVERY_M <= totalM; i++)
      for (const s of [-1, 1])
        ask(
          'post',
          i * 2 + (s > 0 ? 1 : 0),
          { atM: i * POST_EVERY_M, lat: s * (EDGE + 0.55), halfAlongM: 0.5, halfAcrossM: 0.15 },
          {},
        );

    const placed = allocate(requests, (s) => this.blockedAt(s));
    this.slots = [...placed.values()].sort((a, b) => a.atM - b.atM);
    this.objects = this.slots.map((s) => {
      const o = objects.get(s.id)!;
      return { ...o, atM: s.atM, lat: s.lat };
    });
  }

  private around(from: number, to: number, test: (s: Slot) => boolean): boolean {
    for (let i = firstAt(this.slots, from); i < this.slots.length && this.slots[i]!.atM <= to; i++)
      if (test(this.slots[i]!)) return true;
    return false;
  }

  /** On a side road, on a road of a junction, or in a house. */
  private blockedAt(s: Slot): boolean {
    const fixed = s.id.startsWith('light');
    // A traffic light belongs at the junction: only a road under its foot moves it.
    return (
      this.onRoad(s.atM, s.lat, fixed ? 0 : s.halfAcrossM + 0.3) || (!fixed && this.inHouse(s))
    );
  }

  /** Calls `fn` for the objects in [from, to], with their distance there (over laps on a loop). */
  forEachIn(from: number, to: number, fn: (o: RoadsideObject, at: number) => void): void {
    const lap = this.#loop ? this.#total : 0;
    const first = lap > 0 ? Math.floor(from / lap) : 0;
    const last = lap > 0 ? Math.floor(to / lap) : 0;
    for (let n = Math.max(0, first); n <= last; n++) {
      const shift = n * lap;
      for (let i = firstAt(this.objects, from - shift); i < this.objects.length; i++) {
        const o = this.objects[i]!;
        if (o.atM + shift > to) break;
        // The end of a lap is the beginning of the next one.
        if (lap > 0 && o.atM >= lap) break;
        fn(o, o.atM + shift);
      }
    }
  }

  private onRoad(atM: number, lat: number, marginM: number): boolean {
    const away = Math.abs(lat);
    for (let i = firstAt(this.arms, atM - 160); i < this.arms.length; i++) {
      const a = this.arms[i]!;
      if (a.atM > atM + 160) break;
      if (
        a.side > 0 === lat > 0 &&
        away <= a.reachM &&
        Math.abs(atM - a.atM - a.slope * away) < a.halfM + marginM
      )
        return true;
    }
    for (const t of this.#shape?.turns ?? []) {
      if (atM < t.atM - 120 || atM > t.atM + 120) continue;
      if (onJunction(t, atM, lat, marginM)) return true;
      if (away > insideReach(t, atM, lat > 0 ? 1 : -1)) return true;
    }
    return false;
  }

  private inHouse(s: {
    atM: number;
    lat: number;
    halfAcrossM: number;
    halfAlongM: number;
  }): boolean {
    const m = this.#model;
    if (!m) return false;
    let hit = false;
    forEachBuildingIn(m, s.atM - 60, s.atM + 60, (b, shift) => {
      if (
        Math.abs(b.alongM + shift - s.atM) < b.lengthM / 2 + Math.min(1, s.halfAlongM) &&
        Math.abs(b.offsetM - s.lat) < b.depthM / 2 + s.halfAcrossM
      )
        hit = true;
    });
    return hit;
  }

  /**
   * Whether a tree can stand there: not on a road, not in a house, not in another object, and not
   * in front of a sign or a traffic light. Remembered under `key` (its place never changes).
   */
  treeFits(key: number, atM: number, lat: number, crownM: number): boolean {
    let ok = this.trees.get(key);
    if (ok === undefined) {
      ok =
        !this.onRoad(atM, lat, crownM + 0.5) &&
        !this.inHouse({ atM, lat, halfAlongM: 1, halfAcrossM: crownM }) &&
        !this.around(
          atM - 10,
          atM + 45,
          (s) =>
            !s.id.startsWith('post') &&
            s.lat > 0 === lat > 0 &&
            atM > s.atM - 45 &&
            atM < s.atM + s.halfAlongM &&
            Math.abs(lat) < Math.abs(s.lat) + s.halfAcrossM + crownM + 4,
        );
      this.trees.set(key, ok);
    }
    return ok;
  }

  /** The first free place at `atM` going outwards from `lat`, for an item of the moment. */
  freeBeside(atM: number, lat: number, halfAcrossM: number): number {
    for (let out = 0; out <= 4; out += 0.5) {
      const l = lat + Math.sign(lat) * out;
      const slot: Slot = { id: 'item', atM, lat: l, halfAlongM: 0.6, halfAcrossM };
      const hit = this.around(
        atM - 5,
        atM + 5,
        (s) =>
          Math.abs(s.atM - atM) < Math.min(1, s.halfAlongM) + 0.6 &&
          Math.abs(s.lat - l) < s.halfAcrossM + halfAcrossM,
      );
      if (!hit && !this.onRoad(slot.atM, l, 0.2)) return l;
    }
    return lat;
  }
}
