/**
 * What the scenes add to the surroundings of a route to bring it to life (docs/rendering.md):
 * bodies for its sights, water where it passes under the road, plates, street furniture, parked
 * and moving cars, people on cycle paths, animals and birds. Pure and deterministic, unit-tested.
 *
 * Trees, hedges, sights, water and furniture come from the map (packages/routes
 * sceneryDetails.ts). Cars, people, animals and birds are made up, from seeds of the route: the
 * same road has the same herds, and at the same moment the same traffic.
 */
import {
  lowerBound,
  type RiddenRoad,
  type RouteTrack,
  type SceneryBuilding,
  type SceneryModel,
  type SceneryRoad,
  type SceneryStretch,
  type SightKind,
  turnarounds,
} from '@freilauf/routes';
import type { SceneryDensity, ScenerySettings } from '../../../../shared/contract';
import { ROAD } from './roadMath';
import { ramp } from './roadOrder';
import { clearSideRoads, houseOnRoad } from './clearRoads';
import { placeArms, type PlacedArm, roadUnder } from './roadScenery';
import { drawsJunction, type RoadShape } from './roadTurns';
import { curvatureAt, gradeAt } from './routeSample';
import { hash01 } from './sceneMath';

export interface LifeOptions {
  trees: boolean;
  sights: boolean;
  street: boolean;
  traffic: boolean;
  animals: boolean;
  density: SceneryDensity;
}

export function lifeOf(s: ScenerySettings | undefined): LifeOptions {
  return {
    trees: s?.trees !== false,
    sights: s?.sights !== false,
    street: s?.street !== false,
    traffic: s?.traffic !== false,
    animals: s?.animals !== false,
    density: s?.density ?? 'normal',
  };
}
export const lifeKey = (o: LifeOptions): string =>
  `${o.density}${[o.trees, o.sights, o.street, o.traffic, o.animals].map(Number).join('')}`;

/** What each choice of "Amount of detail" means: hard limits per frame, and how often. */
export const AMOUNT: Record<
  SceneryDensity,
  { trees: number; pieces: number; people: number; sightGapM: number; often: number }
> = {
  low: { trees: 40, pieces: 40, people: 3, sightGapM: 400, often: 0.5 },
  normal: { trees: 90, pieces: 90, people: 6, sightGapM: 0, often: 1 },
  high: { trees: 160, pieces: 150, people: 9, sightGapM: 0, often: 1.7 },
};

/** Something that stands in the place of a sight: ordered, culled and hidden like a house. */
export interface SightBuilding extends SceneryBuilding {
  sight?: SightKind;
}

/** Length along the road, depth, height (m) and how it is drawn when nothing else is known. */
const BODIES: Partial<
  Record<SightKind, Pick<SceneryBuilding, 'lengthM' | 'depthM' | 'heightM' | 'kind'>>
> = {
  church: { lengthM: 20, depthM: 11, heightM: 8, kind: 'church' },
  chapel: { lengthM: 8, depthM: 6, heightM: 4, kind: 'church' },
  castle: { lengthM: 26, depthM: 20, heightM: 17, kind: 'industrial' },
  ruin: { lengthM: 16, depthM: 12, heightM: 8, kind: 'industrial' },
  tower: { lengthM: 6, depthM: 6, heightM: 20, kind: 'industrial' },
  windmill: { lengthM: 8, depthM: 8, heightM: 15, kind: 'industrial' },
  watermill: { lengthM: 13, depthM: 9, heightM: 6, kind: 'house' },
  station: { lengthM: 28, depthM: 10, heightM: 7, kind: 'house' },
};
/** Nearer than this the route leads through the sight: a plate, but no body in the way (m). */
const THROUGH_M = 9;

export interface Plate {
  atM: number;
  side: 1 | -1;
  name: string;
}
export type PropKind =
  'bench' | 'cross' | 'shrine' | 'bus_stop' | 'lamp' | 'fountain' | 'viewpoint' | 'summit';
export interface Prop {
  kind: PropKind;
  atM: number;
  lat: number;
}
export interface Parked {
  atM: number;
  side: 1 | -1;
  tone: number;
}
export type Species = 'cow' | 'sheep' | 'horse';
export interface Animal {
  species: Species;
  atM: number;
  lat: number;
  /** 0 … 1: which way it faces, grazing or not, how dark. */
  seed: number;
}
/** Something long and low that runs along the road. */
export interface Edging {
  kind: 'hedge' | 'guard_rail' | 'vines';
  fromM: number;
  toM: number;
  lat: number;
}

export interface LifePlan {
  /** The surroundings with the bodies of the sights, crossing water and its bridges. */
  model: SceneryModel;
  plates: Plate[];
  props: Prop[];
  parked: Parked[];
  animals: Animal[];
  edgings: Edging[];
  /** Water that crosses, as strips beside the road: nothing stands there. */
  waters: PlacedArm[];
}

const EDGE = ROAD.halfWidthM;
const BUILT_UP = new Set(['residential']);

const hits = (b: SceneryBuilding, alongM: number, lat: number, halfA: number, halfB: number) =>
  Math.abs(b.alongM - alongM) < b.lengthM / 2 + halfA &&
  Math.abs(b.offsetM - lat) < b.depthM / 2 + halfB;

/** The number a route's made-up life is drawn from. */
export function seedOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 100_003;
  return h;
}

/** Works out, once per route, surroundings and settings, everything that has a place. */
export function planLife(
  track: RouteTrack,
  source: SceneryModel,
  shape: RoadShape | null,
  o: LifeOptions,
): LifePlan {
  const total = source.totalDistanceM;
  const seed = seedOf(source.routeId);
  const amount = AMOUNT[o.density];
  const details = source.details;
  const arms = (source.junctions ?? [])
    .filter((j) => !shape?.turns.some((t) => drawsJunction(t, j)))
    .flatMap((j) => placeArms(j, j.alongM));
  // The side roads come first: whatever stands on one gives way.
  let buildings: readonly SightBuilding[] = clearSideRoads(source.buildings, arms, shape);
  let water = source.water;
  let structures = source.structures;
  const plates: Plate[] = [];
  const props: Prop[] = [];
  const waters: PlacedArm[] = [];

  const near = (from: number, to: number): SightBuilding[] =>
    buildings.slice(
      lowerBound(buildings, from, (b) => b.alongM),
      lowerBound(buildings, to, (b) => b.alongM),
    );
  const freeForBody = (b: SceneryBuilding): boolean => {
    const li = Math.abs(b.offsetM) - b.depthM / 2;
    for (const e of [-0.5, -0.25, 0, 0.25, 0.5])
      for (const out of [li, li + b.depthM / 2, li + b.depthM])
        if (roadUnder(arms, shape, b.alongM + e * b.lengthM, Math.sign(b.offsetM) * out, 1.5))
          return false;
    return !houseOnRoad(b, arms, shape);
  };

  if (o.sights && details) {
    const bodies: SightBuilding[] = [];
    let last = -Infinity;
    for (const s of details.sights) {
      const isWater = s.kind === 'river' || s.kind === 'stream';
      if (isWater) {
        const half = Math.min(60, Math.max(3, s.widthM)) / 2;
        const from = s.alongM - half;
        const to = s.alongM + half;
        // On a bridge or in a tunnel already: a railing is enough once.
        const over = structures.find((x) => x.fromM < to + 4 && x.toM > from - 4);
        if (over?.kind === 'tunnel') continue;
        if (!over)
          structures = [
            ...structures,
            { kind: 'bridge', fromM: Math.max(0, from - 1.5), toM: Math.min(total, to + 1.5) },
          ];
        for (const side of [-1, 1] as const) {
          waters.push({
            atM: s.alongM,
            side,
            slope: 0,
            halfM: half,
            reachM: 60,
            major: false,
          });
          if (water.some((w) => w.side === side && w.fromM < to && w.toM > from && w.nearM < 25))
            continue; // mapped as an area as well
          // It ends for the eye at the first house in its way.
          const houses = near(from - 60, to + 60).filter(
            (b) => b.offsetM > 0 === side > 0 && hits(b, s.alongM, b.offsetM, half + 1, 0),
          );
          const until = Math.min(60, ...houses.map((b) => Math.abs(b.offsetM) - b.depthM / 2 - 1));
          if (until > EDGE + ROAD.vergeM + 1)
            water = [
              ...water,
              {
                kind: s.kind === 'river' ? 'river' : 'stream',
                side,
                fromM: from,
                toM: to,
                nearM: 0,
                farM: until,
              } satisfies SceneryStretch<string> as SceneryModel['water'][number],
            ];
        }
      }
      const room = s.alongM - last >= amount.sightGapM;
      if (room) last = s.alongM;
      const side: 1 | -1 = s.offsetM < 0 ? -1 : 1;
      if (s.name && room)
        plates.push({
          atM: Math.max(0, s.alongM - (isWater ? s.widthM / 2 + 5 : 6)),
          side: isWater ? 1 : side,
          name: s.name,
        });
      if (!room || Math.abs(s.offsetM) < (s.kind === 'viewpoint' ? 0 : THROUGH_M)) continue;
      if (s.kind === 'viewpoint')
        props.push({
          kind: 'viewpoint',
          atM: s.alongM,
          lat: side * Math.max(5.2, Math.abs(s.offsetM)),
        });
      if (s.kind === 'peak')
        props.push({
          kind: 'summit',
          atM: s.alongM,
          lat: side * Math.min(45, Math.abs(s.offsetM)),
        });
      const body = BODIES[s.kind];
      if (!body) continue;
      // The house itself is in the map: that is the church, or the mill.
      const own = near(s.alongM - 40, s.alongM + 40);
      if (
        body.kind === 'church' &&
        own.some((b) => b.kind === 'church' && hits(b, s.alongM, s.offsetM, 25, 25))
      )
        continue;
      for (const [along, out] of [
        [0, 0],
        [0, 10],
        [14, 0],
        [-14, 0],
        [0, 22],
      ] as const) {
        const b: SightBuilding = {
          ...body,
          sight: s.kind,
          alongM: s.alongM + along,
          offsetM: side * (Math.max(body.depthM / 2 + 8, Math.abs(s.offsetM)) + out),
        };
        if (b.alongM < 0 || b.alongM > total || !freeForBody(b)) continue;
        if (bodies.some((c) => hits(c, b.alongM, b.offsetM, b.lengthM / 2, b.depthM / 2))) continue;
        if (
          waters.some(
            (w) => w.side === side && Math.abs(w.atM - b.alongM) < w.halfM + b.lengthM / 2 + 1,
          )
        )
          continue;
        bodies.push(b);
        break;
      }
    }
    if (bodies.length > 0) {
      const rest = buildings.filter(
        (b) =>
          !bodies.some((c) => hits(b, c.alongM, c.offsetM, c.lengthM / 2 + 1, c.depthM / 2 + 1)),
      );
      buildings = [...rest, ...bodies].sort((a, b) => a.alongM - b.alongM);
    }
    water = water === source.water ? water : [...water].sort((a, b) => a.fromM - b.fromM);
    structures =
      structures === source.structures
        ? structures
        : [...structures].sort((a, b) => a.fromM - b.fromM);
  }

  const coverAt = (s: number, side: number, kinds: ReadonlySet<string>, nearM: number) =>
    source.ground.some(
      (g) => g.side === side && kinds.has(g.kind) && g.fromM <= s && g.toM >= s && g.nearM < nearM,
    );
  const roads = details?.roads ?? [];
  const edgings: Edging[] = [];

  if (o.trees && details)
    for (const l of details.lines)
      if (l.kind === 'hedge')
        edgings.push({
          kind: 'hedge',
          fromM: l.fromM,
          toM: l.toM,
          lat: l.side * Math.max(EDGE + 1.6, l.nearM),
        });
  if (o.trees)
    for (const g of source.ground)
      if (g.kind === 'vineyard')
        for (let i = 0; i < 4; i++) {
          const lat = Math.max(EDGE + ROAD.vergeM + 0.8, g.nearM + 0.8) + i * 2.6;
          if (lat < g.farM)
            edgings.push({ kind: 'vines', fromM: g.fromM, toM: g.toM, lat: g.side * lat });
        }
  if (o.street && details) {
    for (const f of details.furniture) {
      if (o.density === 'low' && f.kind === 'bench') continue;
      props.push({ kind: f.kind, atM: f.alongM, lat: propLat(f.kind, f.offsetM) });
    }
    const lamps = details.furniture.filter((f) => f.kind === 'lamp');
    for (const r of roads) {
      if (!r.lit) continue;
      const step = o.density === 'low' ? 80 : 40;
      for (let i = Math.ceil(r.fromM / step); i * step < r.toM; i++) {
        const at = i * step;
        const k = lowerBound(lamps, at - 60, (f) => f.alongM);
        if (lamps[k] && lamps[k].alongM < at + 60) continue;
        props.push({ kind: 'lamp', atM: at, lat: propLat('lamp', i % 2 ? 1 : -1) });
      }
    }
    for (const l of details.lines)
      if (l.kind === 'guard_rail')
        edgings.push({ kind: 'guard_rail', fromM: l.fromM, toM: l.toM, lat: l.side * RAIL_M });
    edgings.push(
      ...bendRails(
        track,
        source,
        (s) => coverAt(s, 1, BUILT_UP, 30) || coverAt(s, -1, BUILT_UP, 30),
      ),
    );
  }
  edgings.sort((a, b) => a.fromM - b.fromM);

  const parked: Parked[] = [];
  if (o.traffic) {
    const homes = source.ground.filter((g) => BUILT_UP.has(g.kind) && g.nearM < 30);
    for (const g of homes)
      for (let i = Math.ceil(g.fromM / 44); i * 44 < g.toM; i++) {
        const key = i * 2 + (g.side > 0 ? 1 : 0);
        if (hash01(key, seed + 1) > 0.32 * amount.often) continue;
        const atM = i * 44 + hash01(key, seed + 2) * 20;
        const road = roadAt(roads, atM);
        if (!road || !PARKING.has(road.kind)) continue;
        if (source.roadFeatures.some((x) => Math.abs(x.alongM - atM) < 14)) continue;
        parked.push({ atM, side: g.side, tone: hash01(key, seed + 3) });
      }
  }

  const animals: Animal[] = [];
  if (o.animals)
    for (const g of source.ground) {
      if (g.kind !== 'meadow' && g.kind !== 'farmland') continue;
      if (g.nearM > 35 || g.farM - Math.max(6, g.nearM) < 10) continue;
      for (let i = Math.ceil(g.fromM / 130); i * 130 + 20 < g.toM; i++) {
        const key = i * 2 + (g.side > 0 ? 1 : 0);
        const often = (g.kind === 'meadow' ? 0.5 : 0.06) * amount.often;
        if (hash01(key, seed + 11) > often) continue;
        const pick = hash01(key, seed + 12);
        const species: Species = pick < 0.5 ? 'cow' : pick < 0.8 ? 'sheep' : 'horse';
        const n = species === 'horse' ? 2 : 3 + Math.floor(hash01(key, seed + 13) * 4);
        const inner = Math.max(EDGE + 6, g.nearM + 3);
        const room = Math.min(26, g.farM - 2 - inner);
        for (let k = 0; k < n; k++) {
          const r = key * 8 + k;
          const atM = i * 130 + 6 + ((k + hash01(r, seed + 14) * 0.7) / n) * 34;
          if (atM > g.toM - 2) continue;
          animals.push({
            species,
            atM,
            lat: g.side * (inner + hash01(r, seed + 15) * room),
            seed: hash01(r, seed + 16),
          });
        }
      }
    }

  return {
    model:
      buildings === source.buildings && water === source.water && structures === source.structures
        ? source
        : { ...source, buildings: [...buildings], water, structures },
    plates,
    props,
    parked,
    animals,
    edgings,
    waters,
  };
}

/** Where a guard rail stands (m from the centre). */
const RAIL_M = EDGE + 1.05;

/** How much room each thing at the road takes: half along it, half across (m). */
export const PROP_SIZE: Record<PropKind, { along: number; across: number }> = {
  bench: { along: 0.95, across: 0.4 },
  cross: { along: 0.5, across: 0.6 },
  shrine: { along: 0.6, across: 0.6 },
  bus_stop: { along: 1.9, across: 0.8 },
  lamp: { along: 0.3, across: 0.2 },
  fountain: { along: 1.3, across: 1.3 },
  viewpoint: { along: 0.6, across: 0.6 },
  summit: { along: 1.6, across: 1.6 },
};
const propLat = (kind: PropKind, offsetM: number): number =>
  (offsetM < 0 ? -1 : 1) *
  Math.max(EDGE + 0.75 + PROP_SIZE[kind].across, Math.min(12, Math.abs(offsetM)));

/**
 * Rails nobody mapped, where they nearly always are: on the outside of a tight bend of a steep
 * road, outside of towns.
 */
function bendRails(track: RouteTrack, m: SceneryModel, builtUp: (s: number) => boolean): Edging[] {
  const mapped = m.details!.lines.filter((l) => l.kind === 'guard_rail');
  const out: Edging[] = [];
  const total = (track.count - 1) * track.stepM;
  const step = 10;
  const back = turnarounds(track);
  let open: Edging | null = null;
  for (let s = step; s < total; s += step) {
    const c = curvatureAt(track, s, 16);
    const tight = Math.abs(c) > 1 / 70 && Math.abs(gradeAt(track, s - 15, 30)) >= 4;
    const lat = c > 0 ? -RAIL_M : RAIL_M;
    if (
      !tight ||
      builtUp(s) ||
      // Where the route turns round, the road itself runs straight.
      back.some((t) => Math.abs(s - t.atM) < t.halfM || s < t.atM + t.halfM - total) ||
      mapped.some((l) => l.side > 0 === lat > 0 && l.fromM < s + 20 && l.toM > s - 20)
    ) {
      open = null;
      continue;
    }
    if (open && open.lat === lat) open.toM = s + step;
    else {
      open = { kind: 'guard_rail', fromM: s - step, toM: s + step, lat };
      out.push(open);
    }
  }
  return out;
}

// ─────────── what moves ───────────

const PARKING: ReadonlySet<RiddenRoad> = new Set<RiddenRoad>([
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
]);

/** One oncoming car per this many metres of road, by its class. None on what is missing here. */
const CAR_EVERY_M: Partial<Record<RiddenRoad, number>> = {
  trunk: 330,
  primary: 380,
  secondary: 600,
  tertiary: 1000,
  unclassified: 1800,
  residential: 2200,
  living_street: 4000,
};
/** The same for people where no cars go. */
const PEOPLE_EVERY_M: Partial<Record<RiddenRoad, number>> = {
  cycleway: 700,
  path: 900,
  track: 1800,
};

export type MoverKind = 'car' | 'cyclist' | 'walker';
export interface Mover {
  kind: MoverKind;
  /** The same as long as it is about. */
  id: string;
  /** Route distance as the rider's (counted on over laps). */
  atM: number;
  lat: number;
  alpha: number;
  /** 0 … 1: colour. */
  tone: number;
}

/**
 * How it all moves: towards the rider at a steady speed, so that where something is follows
 * from the clock alone. Cars keep to the middle of the oncoming lane; the rider and everybody in
 * their group stay on the other side of the centre line (roadMath.ts).
 */
export const MOVING: Record<
  MoverKind,
  { mps: number; slotM: number; lat: number; halfAlongM: number; halfAcrossM: number }
> = {
  car: { mps: 12, slotM: 240, lat: -1.62, halfAlongM: 2.1, halfAcrossM: 0.88 },
  cyclist: { mps: 5.5, slotM: 220, lat: -1.6, halfAlongM: 0.9, halfAcrossM: 0.35 },
  walker: { mps: 1.2, slotM: 180, lat: -2.45, halfAlongM: 0.3, halfAcrossM: 0.3 },
};

export function roadAt(roads: readonly SceneryRoad[], m: number): SceneryRoad | null {
  const r = roads[lowerBound(roads, m + 1e-6, (x) => x.fromM) - 1];
  return r && m <= r.toM ? r : null;
}

/** Comes and goes over this distance where its kind of road begins and ends (m). */
const FADE_M = 30;

/** Everything on the move between `from` and `to` (route distance over laps) at `timeS`. */
export function moversIn(
  m: Pick<SceneryModel, 'routeId' | 'loop' | 'totalDistanceM' | 'details'>,
  shape: RoadShape | null,
  density: SceneryDensity,
  from: number,
  to: number,
  timeS: number,
): Mover[] {
  const roads = m.details?.roads ?? [];
  if (roads.length === 0) return [];
  const total = m.totalDistanceM;
  const often = AMOUNT[density].often;
  const out: Mover[] = [];
  for (const kind of ['car', 'cyclist', 'walker'] as const) {
    const how = MOVING[kind];
    const seed = seedOf(m.routeId) + (kind === 'car' ? 100 : kind === 'cyclist' ? 200 : 300);
    const every = kind === 'car' ? CAR_EVERY_M : PEOPLE_EVERY_M;
    const gone = how.mps * timeS;
    const last = Math.floor((to + gone) / how.slotM);
    for (let i = Math.floor((from + gone) / how.slotM) - 1; i <= last; i++) {
      const at = (i + 0.7 * hash01(i, seed)) * how.slotM - gone;
      if (at < from || at > to) continue;
      const rare = hash01(i, seed + 1);
      const there = (s: number): boolean => {
        if (!m.loop && (s < 0 || s > total)) return false;
        const road = roadAt(roads, m.loop && total > 0 ? s - Math.floor(s / total) * total : s);
        const gap = road && !(kind === 'car' && road.oneway) ? every[road.kind] : undefined;
        return gap !== undefined && rare < Math.min(0.9, (how.slotM / gap) * often);
      };
      if (!there(at)) continue;
      // How far on its road goes, either way.
      let clear = FADE_M;
      const free = (d: number): boolean => there(at - d) && there(at + d);
      for (let d = 5; d <= FADE_M; d += 5) {
        if (free(d)) continue;
        let lo = d - 5;
        clear = d;
        for (let n = 0; n < 6; n++) {
          const mid = (lo + clear) / 2;
          if (free(mid)) lo = mid;
          else clear = mid;
        }
        break;
      }
      let alpha = clear / FADE_M;
      // Where the route turns off, the traffic goes straight on.
      shape?.forEachIn(at - 60, at + 60, (t, shift) => {
        alpha = Math.min(alpha, ramp(Math.abs(at - t.atM - shift), 18, 45));
      });
      if (alpha <= 0.02) continue;
      out.push({
        kind,
        id: `${kind}-${i}`,
        atM: at,
        lat: how.lat,
        alpha,
        tone: hash01(i, seed + 2),
      });
    }
  }
  return out;
}

/** A few birds crossing the sky now and then: how far across it they are (0 … 1), or null. */
export function flockAt(
  routeId: string,
  timeS: number,
  density: SceneryDensity,
): { across: number; up: number; n: number; left: boolean; seed: number } | null {
  const windowS = 45;
  const i = Math.floor(timeS / windowS);
  const seed = seedOf(routeId) + 400;
  if (hash01(i, seed) > 0.35 * AMOUNT[density].often) return null;
  return {
    across: timeS / windowS - i,
    up: hash01(i, seed + 1),
    n: 3 + Math.floor(hash01(i, seed + 2) * 5),
    left: hash01(i, seed + 3) < 0.5,
    seed: i,
  };
}
