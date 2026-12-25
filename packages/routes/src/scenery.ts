/**
 * The scenery along a route (buildings, woods and fields, water, town names), as a compact
 * route-relative model: every feature is placed by its distance along the route and its
 * lateral offset from the road (+ right, − left, in the direction of travel), in metres. That
 * is exactly what the ride scenes draw, so nothing has to be projected at ride time, and the
 * model works offline once it is stored next to the route.
 *
 * Built from OpenStreetMap data (sceneryBuild.ts, overpass.ts); docs/adr/0011-osm-scenery.md.
 * Pure: no DOM, no Node APIs. Decoding validates everything (the file is untrusted input).
 */
import { cleanText, utf8ByteLength } from './geo';

export const SCENERY_FORMAT = 'freilauf-scenery';
/**
 * 2 adds junctions, road features, town exits and unloaded stretches; 3 adds the details (trees,
 * hedges, sights, street furniture, the class of the ridden road). Older files are still read,
 * without them.
 */
export const SCENERY_FORMAT_VERSION = 3;
/** Required attribution wherever the data is shown (ODbL). */
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

/** Features are kept up to this far from the road on either side (m). */
export const SCENERY_CORRIDOR_M = 150;
/** Encoded size limit (UTF-8 bytes) of one route's scenery. */
export const MAX_SCENERY_BYTES = 2 * 1024 * 1024;
/** Count limits; beyond them the features farthest from the road are dropped first. */
export const MAX_SCENERY_BUILDINGS = 30_000;
export const MAX_SCENERY_STRETCHES = 20_000;
export const MAX_SCENERY_PLACES = 400;
export const MAX_SCENERY_STRUCTURES = 2_000;
export const MAX_SCENERY_JUNCTIONS = 4_000;
export const MAX_SCENERY_ROAD_FEATURES = 6_000;
export const MAX_SCENERY_TREES = 20_000;
export const MAX_SCENERY_LINES = 8_000;
export const MAX_SCENERY_SIGHTS = 3_000;
export const MAX_SCENERY_FURNITURE = 10_000;
export const MAX_SCENERY_ROADS = 6_000;
/** Longest name on the plate of a sight (characters). */
export const MAX_SIGHT_NAME = 30;
/** Longest road name kept on a junction (characters). */
export const MAX_ROAD_NAME = 28;
/** Roads kept per junction, the one the route goes on along included. */
export const MAX_JUNCTION_ARMS = 5;
/** Stretches longer than this are split (keeps the lookups by distance cheap). */
export const MAX_STRETCH_M = 2_000;
/** Longest place name kept (characters). */
export const MAX_PLACE_NAME = 40;

export const BUILDING_KINDS = [
  'house',
  'apartments',
  'farm',
  'shed',
  'industrial',
  'church',
  'other',
] as const;
export type BuildingKind = (typeof BUILDING_KINDS)[number];

export const GROUND_KINDS = [
  'forest',
  'meadow',
  'farmland',
  'grass',
  'residential',
  'orchard',
  'vineyard',
] as const;
export type GroundKind = (typeof GROUND_KINDS)[number];

export const WATER_KINDS = ['lake', 'river', 'stream'] as const;
export type WaterKind = (typeof WATER_KINDS)[number];

export const PLACE_KINDS = ['city', 'town', 'village', 'hamlet'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

export const STRUCTURE_KINDS = ['bridge', 'tunnel'] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];

/** Roads that make a junction, largest first; tracks, driveways, cycle and foot paths do not. */
export const ROAD_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
] as const;
export type RoadClass = (typeof ROAD_CLASSES)[number];

export const ROAD_FEATURE_KINDS = ['signals', 'crossing', 'level_crossing', 'roundabout'] as const;
export type RoadFeatureKind = (typeof ROAD_FEATURE_KINDS)[number];

/** The layers that add details to the surroundings, each loaded with queries of its own. */
export const DETAIL_LAYERS = ['nature', 'sights', 'street'] as const;
export type DetailLayerId = (typeof DETAIL_LAYERS)[number];

export const TREE_KINDS = ['broad', 'conifer'] as const;
export type TreeKind = (typeof TREE_KINDS)[number];

/** What runs along the road as a line. */
export const LINE_KINDS = ['hedge', 'guard_rail'] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/**
 * River and stream: where the road crosses them; lake: where the road is nearest to its shore.
 * Place: somewhere worth a plate that has no shape of its own.
 */
export const SIGHT_KINDS = [
  'church',
  'chapel',
  'castle',
  'ruin',
  'tower',
  'viewpoint',
  'windmill',
  'watermill',
  'peak',
  'station',
  'lake',
  'river',
  'stream',
  'place',
] as const;
export type SightKind = (typeof SIGHT_KINDS)[number];

export const FURNITURE_KINDS = [
  'bench',
  'cross',
  'shrine',
  'bus_stop',
  'lamp',
  'fountain',
] as const;
export type FurnitureKind = (typeof FURNITURE_KINDS)[number];

/** What the route itself runs on. Cars belong on the road classes only, not on what follows. */
export const RIDDEN_ROADS = [...ROAD_CLASSES, 'service', 'track', 'cycleway', 'path'] as const;
export type RiddenRoad = (typeof RIDDEN_ROADS)[number];

/**
 * A building as a box aligned with the road: centre at `alongM` / `offsetM`, `lengthM` along
 * the road, `depthM` across it, `heightM` to the eaves (pitched roofs add on top).
 */
export interface SceneryBuilding {
  alongM: number;
  offsetM: number;
  lengthM: number;
  depthM: number;
  heightM: number;
  kind: BuildingKind;
}

/** Land cover beside the road over a stretch: from `nearM` to `farM` metres out on `side`. */
export interface SceneryStretch<K extends string> {
  kind: K;
  /** −1 left, +1 right. */
  side: -1 | 1;
  fromM: number;
  toM: number;
  nearM: number;
  farM: number;
}

/** A town sign where the route enters a place, or leaves it (`exit`). */
export interface SceneryPlace {
  name: string;
  kind: PlaceKind;
  /** Where the sign stands (route distance), on the right verge. */
  alongM: number;
  exit?: boolean;
}

/**
 * A road leaving a junction, other than the one the route arrives on (that one is always
 * straight behind: ±180°).
 */
export interface JunctionArm {
  /**
   * Degrees from the direction in which the route arrives, + right, on the roads as they are:
   * 0 = straight on, 90 = a square right turn.
   */
  bearingDeg: number;
  /** The route goes on along this one. At most one per junction; none where the route ends. */
  continues: boolean;
  /**
   * For drawing it beside the ridden road, which the road view rounds off: degrees from the
   * route's direction at the junction itself, + right, kept within 30 … 150.
   */
  angleDeg: number;
  widthM: number;
  /** How far it runs roughly straight (m). */
  lengthM: number;
  /** Null when the route goes on where no road is mapped. */
  road: RoadClass | null;
  name: string;
  ref: string;
}

/**
 * - t: one road ends at another; - crossing: four or more roads; - fork: two of three roads lie
 *   close together; - roundabout: `alongM` is the entry, `exitM` further on the route leaves it.
 */
export const JUNCTION_KINDS = ['t', 'crossing', 'fork', 'roundabout'] as const;
export type JunctionKind = (typeof JUNCTION_KINDS)[number];

/** Where another road meets or crosses the ridden one, at grade. */
export interface SceneryJunction {
  alongM: number;
  kind: JunctionKind;
  /**
   * How much the route itself turns there (degrees, + right), from its direction well before to
   * that well after, not rounded off. For a roundabout: from entry to exit.
   */
  turnDeg: number;
  /** Metres from the entry to the exit of a roundabout; 0 otherwise. */
  exitM: number;
  /** A through road (tertiary and up) is involved, not only local streets. */
  major: boolean;
  /** What a street sign there would say: the other road's name or number, or ''. */
  name: string;
  arms: JunctionArm[];
}

/** Something on the carriageway: traffic lights, a crossing, rails, a roundabout ahead. */
export interface SceneryRoadFeature {
  kind: RoadFeatureKind;
  alongM: number;
}

/** A bridge or tunnel on the route itself. */
export interface SceneryStructure {
  kind: StructureKind;
  fromM: number;
  toM: number;
}

/** A single mapped tree, or one of a row. */
export interface SceneryTree {
  alongM: number;
  offsetM: number;
  kind: TreeKind;
}

/** A sight beside the road. */
export interface ScenerySight {
  kind: SightKind;
  alongM: number;
  offsetM: number;
  /** For its plate; '' for one that is drawn without. */
  name: string;
  /** Width of the water (river, stream); 0 otherwise. */
  widthM: number;
}

export interface SceneryFurniture {
  kind: FurnitureKind;
  alongM: number;
  offsetM: number;
}

/** What the route runs on over a stretch. */
export interface SceneryRoad {
  kind: RiddenRoad;
  fromM: number;
  toM: number;
  /** One way, in the direction of the route: nothing comes towards the rider. */
  oneway: boolean;
  /** Lit at night: there are street lamps, mapped one by one or not. */
  lit: boolean;
}

/** What the detail layers add. Everything sorted by its (first) route distance. */
export interface SceneryDetails {
  /** The layers loaded so far; the lists of the others are empty. */
  layers: DetailLayerId[];
  trees: SceneryTree[];
  lines: SceneryStretch<LineKind>[];
  sights: ScenerySight[];
  furniture: SceneryFurniture[];
  /** Nothing where the ridden road is not known. */
  roads: SceneryRoad[];
}

export interface SceneryModel {
  routeId: string;
  /** The route length the model was built for (a check on load). */
  totalDistanceM: number;
  loop: boolean;
  /** When the data was fetched (ms since 1970). */
  fetchedAt: number;
  corridorM: number;
  attribution: string;
  /** Sorted by alongM. */
  buildings: SceneryBuilding[];
  /** Sorted by fromM. */
  ground: SceneryStretch<GroundKind>[];
  water: SceneryStretch<WaterKind>[];
  places: SceneryPlace[];
  structures: SceneryStructure[];
  /** Sorted by alongM. Null when the file was made without them (version 1, or switched off). */
  junctions: SceneryJunction[] | null;
  roadFeatures: SceneryRoadFeature[];
  /** Stretches (m) the import did not get: nothing is known there. Empty when complete. */
  missing: { fromM: number; toM: number }[];
  /** Null when the file was made without (versions 1 and 2, or not loaded yet). */
  details: SceneryDetails | null;
  /** True when the caps dropped features (a very dense route). */
  truncated: boolean;
}

/** What the Routes tab shows about a route's stored scenery. */
export interface ScenerySummary {
  buildings: number;
  forestM: number;
  waterM: number;
  places: string[];
  /** Null when loaded without junctions. */
  junctions: number | null;
  signals: number;
  trees: number;
  /** Names of the sights. */
  sights: string[];
  /** Detail layers not loaded yet. */
  detailsMissing: DetailLayerId[];
  /** Metres of the route the import did not get (0 = complete). */
  missingM: number;
  totalM: number;
  bytes: number;
  fetchedAt: number;
  truncated: boolean;
}

export const emptyDetails = (): SceneryDetails => ({
  layers: [],
  trees: [],
  lines: [],
  sights: [],
  furniture: [],
  roads: [],
});

export function emptyScenery(routeId: string, totalDistanceM: number, loop: boolean): SceneryModel {
  return {
    routeId,
    totalDistanceM,
    loop,
    fetchedAt: 0,
    corridorM: SCENERY_CORRIDOR_M,
    attribution: OSM_ATTRIBUTION,
    buildings: [],
    ground: [],
    water: [],
    places: [],
    structures: [],
    junctions: null,
    roadFeatures: [],
    missing: [],
    details: null,
    truncated: false,
  };
}

export function sceneryIsEmpty(m: SceneryModel): boolean {
  return (
    m.buildings.length === 0 &&
    m.ground.length === 0 &&
    m.water.length === 0 &&
    m.places.length === 0 &&
    m.structures.length === 0 &&
    (m.junctions?.length ?? 0) === 0 &&
    m.roadFeatures.length === 0 &&
    (!m.details ||
      m.details.trees.length +
        m.details.lines.length +
        m.details.sights.length +
        m.details.furniture.length ===
        0)
  );
}

/** Length of the stretches per side summed (m), e.g. "forest along 3.2 km". */
function stretchLength(list: readonly SceneryStretch<string>[], kind?: string): number {
  let sum = 0;
  for (const s of list) if (!kind || s.kind === kind) sum += s.toM - s.fromM;
  return sum;
}

export function summarizeScenery(m: SceneryModel, bytes: number): ScenerySummary {
  return {
    buildings: m.buildings.length,
    forestM: Math.round(stretchLength(m.ground, 'forest')),
    waterM: Math.round(stretchLength(m.water)),
    places: [...new Set(m.places.map((p) => p.name))].slice(0, 20),
    junctions: m.junctions?.length ?? null,
    signals: m.roadFeatures.filter((x) => x.kind === 'signals').length,
    trees: m.details?.trees.length ?? 0,
    sights: [...new Set((m.details?.sights ?? []).map((x) => x.name).filter(Boolean))].slice(0, 20),
    detailsMissing: DETAIL_LAYERS.filter((id) => !m.details?.layers.includes(id)),
    missingM: m.missing.reduce((n, x) => n + x.toM - x.fromM, 0),
    totalM: m.totalDistanceM,
    bytes,
    fetchedAt: m.fetchedAt,
    truncated: m.truncated,
  };
}

// ───────────── codec ─────────────

const dm = (v: number): number => Math.round(v * 10);
const m1 = (v: number): number => Math.round(v);

/**
 * Encodes a model as compact JSON: buildings as integer tuples in decimetres, stretches in
 * whole metres. A 2000-house town takes ~60 KB.
 */
export function encodeScenery(m: SceneryModel): string {
  const kindIndex = <K extends string>(list: readonly K[], k: K): number => list.indexOf(k);
  return JSON.stringify({
    format: SCENERY_FORMAT,
    version: SCENERY_FORMAT_VERSION,
    routeId: m.routeId,
    totalDistanceM: Math.round(m.totalDistanceM * 10) / 10,
    loop: m.loop,
    fetchedAt: Math.round(m.fetchedAt),
    corridorM: m.corridorM,
    attribution: OSM_ATTRIBUTION,
    truncated: m.truncated,
    b: m.buildings.map((b) => [
      dm(b.alongM),
      dm(b.offsetM),
      dm(b.lengthM),
      dm(b.depthM),
      dm(b.heightM),
      kindIndex(BUILDING_KINDS, b.kind),
    ]),
    g: m.ground.map((s) => [
      kindIndex(GROUND_KINDS, s.kind),
      s.side,
      m1(s.fromM),
      m1(s.toM),
      m1(s.nearM),
      m1(s.farM),
    ]),
    w: m.water.map((s) => [
      kindIndex(WATER_KINDS, s.kind),
      s.side,
      m1(s.fromM),
      m1(s.toM),
      m1(s.nearM),
      m1(s.farM),
    ]),
    p: m.places.map((p) => [
      p.name,
      kindIndex(PLACE_KINDS, p.kind),
      m1(p.alongM),
      ...(p.exit ? [1] : []),
    ]),
    s: m.structures.map((s) => [kindIndex(STRUCTURE_KINDS, s.kind), m1(s.fromM), m1(s.toM)]),
    ...(m.junctions
      ? {
          j: m.junctions.map((j) => [
            m1(j.alongM),
            j.major ? 1 : 0,
            j.name,
            kindIndex(JUNCTION_KINDS, j.kind),
            m1(j.turnDeg),
            m1(j.exitM),
            j.arms.map((a) => [
              m1(a.bearingDeg),
              a.continues ? 1 : 0,
              m1(a.angleDeg),
              dm(a.widthM),
              m1(a.lengthM),
              a.road ? kindIndex(ROAD_CLASSES, a.road) : -1,
              a.name,
              a.ref,
            ]),
          ]),
        }
      : {}),
    x: m.roadFeatures.map((x) => [kindIndex(ROAD_FEATURE_KINDS, x.kind), m1(x.alongM)]),
    m: m.missing.map((r) => [m1(r.fromM), m1(r.toM)]),
    ...(m.details ? { d: encodeDetails(m.details) } : {}),
  });
}

function encodeDetails(d: SceneryDetails): Record<string, unknown> {
  return {
    l: d.layers,
    t: d.trees.map((x) => [dm(x.alongM), dm(x.offsetM), TREE_KINDS.indexOf(x.kind)]),
    h: d.lines.map((s) => [
      LINE_KINDS.indexOf(s.kind),
      s.side,
      m1(s.fromM),
      m1(s.toM),
      m1(s.nearM),
      m1(s.farM),
    ]),
    q: d.sights.map((x) => [
      SIGHT_KINDS.indexOf(x.kind),
      dm(x.alongM),
      dm(x.offsetM),
      dm(x.widthM),
      x.name,
    ]),
    f: d.furniture.map((x) => [FURNITURE_KINDS.indexOf(x.kind), dm(x.alongM), dm(x.offsetM)]),
    r: d.roads.map((x) => [
      RIDDEN_ROADS.indexOf(x.kind),
      m1(x.fromM),
      m1(x.toM),
      (x.oneway ? 1 : 0) + (x.lit ? 2 : 0),
    ]),
  };
}

export type DecodeSceneryResult = { ok: true; model: SceneryModel } | { ok: false; error: string };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Validates and decodes stored scenery; never throws. */
export function decodeScenery(text: unknown): DecodeSceneryResult {
  const fail = (error: string): DecodeSceneryResult => ({ ok: false, error });
  if (typeof text !== 'string') return fail('not text');
  if (utf8ByteLength(text) > MAX_SCENERY_BYTES + 1024) return fail('too large');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('not an object');
  const r = raw as Record<string, unknown>;
  if (r.format !== SCENERY_FORMAT) return fail('not a scenery file');
  if (r.version !== 1 && r.version !== 2 && r.version !== SCENERY_FORMAT_VERSION)
    return fail(`unsupported version ${String(r.version)}`);
  if (typeof r.routeId !== 'string' || !ID.test(r.routeId)) return fail('bad route id');
  const total = r.totalDistanceM;
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0 || total > 1e6)
    return fail('bad route length');
  const lo = -1000;
  const hi = total + 1000;
  const lists = ['b', 'g', 'w', 'p', 's'] as const;
  for (const k of lists) if (!Array.isArray(r[k])) return fail(`missing ${k}`);
  const b = r.b as unknown[];
  const g = r.g as unknown[];
  const w = r.w as unknown[];
  const p = r.p as unknown[];
  const s = r.s as unknown[];
  if (
    b.length > MAX_SCENERY_BUILDINGS ||
    g.length + w.length > MAX_SCENERY_STRETCHES ||
    p.length > MAX_SCENERY_PLACES ||
    s.length > MAX_SCENERY_STRUCTURES
  )
    return fail('too many features');

  const buildings: SceneryBuilding[] = [];
  for (const t of b) {
    if (!Array.isArray(t) || t.length !== 6 || !t.every(isInt)) return fail('bad building');
    const [a, o, l, d, h, k] = t as number[];
    const kind = BUILDING_KINDS[k!];
    if (
      !kind ||
      a! / 10 < lo ||
      a! / 10 > hi ||
      Math.abs(o!) > 5000 ||
      l! <= 0 ||
      d! <= 0 ||
      l! > 5000 ||
      d! > 5000 ||
      h! <= 0 ||
      h! > 3000
    )
      return fail('bad building');
    buildings.push({
      alongM: a! / 10,
      offsetM: o! / 10,
      lengthM: l! / 10,
      depthM: d! / 10,
      heightM: h! / 10,
      kind,
    });
  }
  const stretches = <K extends string>(
    list: unknown[],
    kinds: readonly K[],
  ): SceneryStretch<K>[] | null => {
    const out: SceneryStretch<K>[] = [];
    for (const t of list) {
      if (!Array.isArray(t) || t.length !== 6 || !t.every(isInt)) return null;
      const [k, side, from, to, near, far] = t as number[];
      const kind = kinds[k!];
      if (!kind || (side !== -1 && side !== 1)) return null;
      if (
        from! < lo ||
        to! > hi ||
        to! <= from! ||
        to! - from! > MAX_STRETCH_M ||
        near! < 0 ||
        far! <= near! ||
        far! > 2000
      )
        return null;
      out.push({ kind, side, fromM: from!, toM: to!, nearM: near!, farM: far! });
    }
    return out;
  };
  const ground = stretches(g, GROUND_KINDS);
  if (!ground) return fail('bad land cover');
  const water = stretches(w, WATER_KINDS);
  if (!water) return fail('bad water');
  const places: SceneryPlace[] = [];
  for (const t of p) {
    if (!Array.isArray(t) || (t.length !== 3 && t.length !== 4)) return fail('bad place');
    const [name, k, along, exit] = t as unknown[];
    const kind = isInt(k) ? PLACE_KINDS[k] : undefined;
    if (typeof name !== 'string' || !kind || !isInt(along) || along < lo || along > hi)
      return fail('bad place');
    const clean = cleanText(name, MAX_PLACE_NAME);
    if (!clean) return fail('bad place');
    places.push({ name: clean, kind, alongM: along, ...(exit === 1 ? { exit: true } : {}) });
  }
  const structures: SceneryStructure[] = [];
  for (const t of s) {
    if (!Array.isArray(t) || t.length !== 3 || !t.every(isInt)) return fail('bad structure');
    const [k, from, to] = t as number[];
    const kind = STRUCTURE_KINDS[k!];
    if (!kind || from! < lo || to! > hi || to! <= from!) return fail('bad structure');
    structures.push({ kind, fromM: from!, toM: to! });
  }
  const optional = (v: unknown, max: number): unknown[] | null =>
    v === undefined ? [] : Array.isArray(v) && v.length <= max ? (v as unknown[]) : null;
  const j = optional(r.j, MAX_SCENERY_JUNCTIONS);
  const x = optional(r.x, MAX_SCENERY_ROAD_FEATURES);
  const gaps = optional(r.m, 10_000);
  if (!j || !x || !gaps) return fail('too many features');
  const junctions: SceneryJunction[] = [];
  for (const t of j) {
    if (!Array.isArray(t) || t.length !== 7) return fail('bad junction');
    const [along, major, name, k, turnDeg, exitM, list] = t as unknown[];
    const kind = isInt(k) ? JUNCTION_KINDS[k] : undefined;
    if (!isInt(along) || along < lo || along > hi || typeof name !== 'string' || !kind)
      return fail('bad junction');
    if (!isInt(turnDeg) || Math.abs(turnDeg) > 180 || !isInt(exitM) || exitM < 0 || exitM > 1000)
      return fail('bad junction');
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_JUNCTION_ARMS)
      return fail('bad junction');
    const arms: JunctionArm[] = [];
    for (const u of list as unknown[]) {
      if (!Array.isArray(u) || u.length !== 8 || !u.slice(0, 6).every(isInt))
        return fail('bad junction');
      const [bearing, on, angle, width, length, cls] = u as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const [armName, ref] = u.slice(6) as unknown[];
      const road = cls === -1 ? null : ROAD_CLASSES[cls];
      if (typeof armName !== 'string' || typeof ref !== 'string' || road === undefined)
        return fail('bad junction');
      if (Math.abs(bearing) > 180 || Math.abs(angle) > 180) return fail('bad junction');
      if (width < 10 || width > 300 || length < 1 || length > 500) return fail('bad junction');
      arms.push({
        bearingDeg: bearing,
        continues: on === 1,
        angleDeg: angle,
        widthM: width / 10,
        lengthM: length,
        road,
        name: cleanText(armName, MAX_ROAD_NAME),
        ref: cleanText(ref, MAX_ROAD_NAME),
      });
    }
    junctions.push({
      alongM: along,
      kind,
      turnDeg,
      exitM,
      major: major === 1,
      name: cleanText(name, MAX_ROAD_NAME),
      arms,
    });
  }
  const roadFeatures: SceneryRoadFeature[] = [];
  for (const t of x) {
    if (!Array.isArray(t) || t.length !== 2 || !t.every(isInt)) return fail('bad road feature');
    const [k, along] = t as [number, number];
    const kind = ROAD_FEATURE_KINDS[k];
    if (!kind || along < lo || along > hi) return fail('bad road feature');
    roadFeatures.push({ kind, alongM: along });
  }
  const missing: { fromM: number; toM: number }[] = [];
  for (const t of gaps) {
    if (!Array.isArray(t) || t.length !== 2 || !t.every(isInt)) return fail('bad gap');
    const [fromM, toM] = t as [number, number];
    if (fromM < lo || toM > hi || toM <= fromM) return fail('bad gap');
    missing.push({ fromM, toM });
  }
  let details: SceneryDetails | null = null;
  if (r.d !== undefined) {
    details = decodeDetails(r.d, lo, hi, stretches);
    if (!details) return fail('bad details');
  }
  const corridor = r.corridorM;
  const fetchedAt = r.fetchedAt;
  return {
    ok: true,
    model: {
      routeId: r.routeId,
      totalDistanceM: total,
      loop: r.loop === true,
      fetchedAt: typeof fetchedAt === 'number' && Number.isFinite(fetchedAt) ? fetchedAt : 0,
      corridorM:
        typeof corridor === 'number' && corridor > 0 && corridor <= 1000
          ? corridor
          : SCENERY_CORRIDOR_M,
      attribution: OSM_ATTRIBUTION,
      buildings: buildings.sort((x, y) => x.alongM - y.alongM),
      ground: ground.sort((x, y) => x.fromM - y.fromM),
      water: water.sort((x, y) => x.fromM - y.fromM),
      places: places.sort((x, y) => x.alongM - y.alongM),
      structures: structures.sort((x, y) => x.fromM - y.fromM),
      junctions: r.j === undefined ? null : junctions.sort((a, b) => a.alongM - b.alongM),
      roadFeatures: roadFeatures.sort((a, b) => a.alongM - b.alongM),
      missing: missing.sort((a, b) => a.fromM - b.fromM),
      details,
      truncated: r.truncated === true,
    },
  };
}

/** Null when anything in it is not as it should be. */
function decodeDetails(
  raw: unknown,
  lo: number,
  hi: number,
  stretches: <K extends string>(list: unknown[], kinds: readonly K[]) => SceneryStretch<K>[] | null,
): SceneryDetails | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const list = (v: unknown, max: number, size: number): unknown[][] | null =>
    Array.isArray(v) &&
    v.length <= max &&
    v.every((t) => Array.isArray(t) && t.length === size && t.slice(0, 4).every(isInt))
      ? (v as unknown[][])
      : null;
  const t = list(r.t, MAX_SCENERY_TREES, 3) as number[][] | null;
  const h = Array.isArray(r.h) && r.h.length <= MAX_SCENERY_LINES ? (r.h as unknown[]) : null;
  const q = list(r.q, MAX_SCENERY_SIGHTS, 5) as [number, number, number, number, unknown][] | null;
  const f = list(r.f, MAX_SCENERY_FURNITURE, 3) as number[][] | null;
  const roads = list(r.r, MAX_SCENERY_ROADS, 4) as number[][] | null;
  const lines = h && stretches(h, LINE_KINDS);
  if (!t || !lines || !q || !f || !roads || !Array.isArray(r.l)) return null;
  const spot = (along: number, offset: number): boolean =>
    along / 10 >= lo && along / 10 <= hi && Math.abs(offset) <= 5000;
  const out: SceneryDetails = {
    ...emptyDetails(),
    layers: DETAIL_LAYERS.filter((id) => (r.l as unknown[]).includes(id)),
    lines: lines.sort((a, b) => a.fromM - b.fromM),
  };
  for (const [a, o, k] of t) {
    const kind = TREE_KINDS[k!];
    if (!kind || !spot(a!, o!)) return null;
    out.trees.push({ alongM: a! / 10, offsetM: o! / 10, kind });
  }
  for (const [k, a, o, w, name] of q) {
    const kind = SIGHT_KINDS[k];
    if (!kind || !spot(a, o) || w < 0 || w > 5000 || typeof name !== 'string') return null;
    out.sights.push({
      kind,
      alongM: a / 10,
      offsetM: o / 10,
      widthM: w / 10,
      name: cleanText(name, MAX_SIGHT_NAME),
    });
  }
  for (const [k, a, o] of f) {
    const kind = FURNITURE_KINDS[k!];
    if (!kind || !spot(a!, o!)) return null;
    out.furniture.push({ kind, alongM: a! / 10, offsetM: o! / 10 });
  }
  for (const [k, from, to, flags] of roads) {
    const kind = RIDDEN_ROADS[k!];
    if (!kind || from! < lo || to! > hi || to! <= from!) return null;
    out.roads.push({
      kind,
      fromM: from!,
      toM: to!,
      oneway: (flags! & 1) === 1,
      lit: (flags! & 2) === 2,
    });
  }
  const byAlong = (a: { alongM: number }, b: { alongM: number }): number => a.alongM - b.alongM;
  out.trees.sort(byAlong);
  out.sights.sort(byAlong);
  out.furniture.sort(byAlong);
  out.roads.sort((a, b) => a.fromM - b.fromM);
  return out;
}

/**
 * Fits a model into MAX_SCENERY_BYTES: drops the buildings and trees farthest from the road (and
 * then the shortest stretches) until the encoding fits. Returns the encoded text.
 */
export function boundScenery(
  m: SceneryModel,
  maxBytes = MAX_SCENERY_BYTES,
): {
  model: SceneryModel;
  text: string;
} {
  let model = m;
  let text = encodeScenery(model);
  for (let round = 0; round < 40 && utf8ByteLength(text) > maxBytes; round++) {
    const keepB = Math.floor(model.buildings.length * 0.8);
    const nearest = <T extends { alongM: number; offsetM: number }>(list: T[], n: number): T[] =>
      [...list]
        .sort((a, b) => Math.abs(a.offsetM) - Math.abs(b.offsetM))
        .slice(0, n)
        .sort((a, b) => a.alongM - b.alongM);
    const buildings = nearest(model.buildings, keepB);
    const d = model.details;
    const trim = <K extends string>(list: SceneryStretch<K>[]): SceneryStretch<K>[] =>
      buildings.length > 0
        ? list
        : [...list]
            .sort((a, b) => b.toM - b.fromM - (a.toM - a.fromM))
            .slice(0, Math.floor(list.length * 0.8))
            .sort((a, b) => a.fromM - b.fromM);
    model = {
      ...model,
      buildings,
      ground: trim(model.ground),
      water: trim(model.water),
      details: d && { ...d, trees: nearest(d.trees, Math.floor(d.trees.length * 0.8)) },
      truncated: true,
    };
    text = encodeScenery(model);
  }
  return { model, text };
}

// ───────────── queries for the renderers ─────────────

/** Index of the first item whose key is ≥ `v` (items sorted by key). */
export function lowerBound<T>(list: readonly T[], v: number, key: (t: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid]!) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Calls `fn` for every building whose centre lies in [fromM, toM] of route distance, which may
 * run across laps on a loop (unwrapped distances); `shift` is what to add to the stored
 * alongM to get the unwrapped position. Far to near order when `farFirst`.
 */
export function forEachBuildingIn(
  m: SceneryModel,
  fromM: number,
  toM: number,
  fn: (b: SceneryBuilding, shift: number) => void,
  farFirst = false,
): void {
  const list = m.buildings;
  if (list.length === 0 || toM < fromM) return;
  const total = m.totalDistanceM;
  const ranges: [number, number, number][] = [];
  if (m.loop && total > 0) {
    const first = Math.floor(fromM / total);
    const last = Math.floor(toM / total);
    for (let lap = first; lap <= last && lap - first < 4; lap++) {
      const shift = lap * total;
      ranges.push([Math.max(fromM, shift) - shift, Math.min(toM, shift + total) - shift, shift]);
    }
  } else ranges.push([fromM, toM, 0]);
  if (farFirst) ranges.reverse();
  for (const [a, b, shift] of ranges) {
    const i0 = lowerBound(list, a, (x) => x.alongM);
    const i1 = lowerBound(list, b + 1e-9, (x) => x.alongM);
    if (farFirst) for (let i = i1 - 1; i >= i0; i--) fn(list[i]!, shift);
    else for (let i = i0; i < i1; i++) fn(list[i]!, shift);
  }
}

/** Point features (sorted by alongM) in [fromM, toM], unwrapped on a loop, with the lap shift. */
export function forEachPointIn<T extends { alongM: number }>(
  list: readonly T[],
  m: Pick<SceneryModel, 'loop' | 'totalDistanceM'>,
  fromM: number,
  toM: number,
  fn: (p: T, atM: number) => void,
): void {
  if (list.length === 0 || toM < fromM) return;
  const total = m.totalDistanceM;
  const wrap = m.loop && total > 0;
  const last = wrap ? Math.floor(toM / total) : 0;
  for (let lap = wrap ? Math.floor(fromM / total) : 0; lap <= last; lap++) {
    const shift = lap * total;
    for (let i = lowerBound(list, fromM - shift, (p) => p.alongM); i < list.length; i++) {
      const at = list[i]!.alongM + shift;
      if (at > toM) break;
      fn(list[i]!, at);
    }
  }
}

/** Stretches overlapping [fromM, toM] (unwrapped on a loop), with the lap shift. */
export function forEachStretchIn<K extends string>(
  list: readonly SceneryStretch<K>[],
  m: Pick<SceneryModel, 'loop' | 'totalDistanceM'>,
  fromM: number,
  toM: number,
  fn: (s: SceneryStretch<K>, shift: number) => void,
): void {
  if (list.length === 0 || toM < fromM) return;
  const total = m.totalDistanceM;
  const laps: number[] = [];
  if (m.loop && total > 0) {
    for (let lap = Math.floor(fromM / total) - 1; lap <= Math.floor(toM / total); lap++)
      laps.push(lap * total);
  } else laps.push(0);
  for (const shift of laps) {
    // Stretches are at most MAX_STRETCH_M long, so the search can start that far back.
    const i0 = lowerBound(list, fromM - shift - MAX_STRETCH_M, (x) => x.fromM);
    for (let i = i0; i < list.length; i++) {
      const s = list[i]!;
      if (s.fromM + shift > toM) break;
      if (s.toM + shift < fromM) continue;
      fn(s, shift);
    }
  }
}
