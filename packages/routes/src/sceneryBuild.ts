/**
 * Turns OpenStreetMap elements (overpass.ts) into the route-relative scenery model
 * (scenery.ts): every feature is placed by distance along the route and lateral offset.
 *
 * - Buildings: the footprint's centre is projected onto the route; a building near the road
 *   more than once (the way back of an out-and-back, the next lap of a loop that crosses
 *   itself) is placed once per pass, on the side it lies on for that pass. The footprint is
 *   measured in the road's frame there (length along, depth across).
 * - Land cover and water: the route is probed every PROBE_M with a line across it; where the
 *   line runs inside a polygon (even-odd over all rings, so holes work) or crosses a river
 *   line, that side has that cover from `near` to `far` metres out. Runs of equal probes
 *   become stretches.
 * - Town signs: at both ends of the built-up stretch (residential land use at the road, else
 *   rows of houses) that belongs to a place node; moved onto a mapped town-limit sign nearby.
 * - Junctions: nodes of other roads on the route from which a way leads away from it. Bridges,
 *   tunnels and other layers never make one. Close ones merge; dense ones are thinned.
 * - Traffic lights, crossings, level crossings, roundabouts: mapped nodes (ways) on the route.
 * - Bridges and tunnels: highway ways tagged so that run along the route for a while.
 *
 * Everything beyond the corridor is dropped; counts and size are bounded (boundScenery).
 */
import { cleanText, project, type Projection } from './geo';
import type { LatLon, OsmElement, OsmTags, SceneryFeatures } from './overpass';
import { DEFAULT_SCENERY_FEATURES, routeXY } from './overpass';
import {
  boundScenery,
  type BuildingKind,
  type GroundKind,
  type JunctionArm,
  type JunctionKind,
  MAX_JUNCTION_ARMS,
  MAX_PLACE_NAME,
  MAX_ROAD_NAME,
  MAX_SCENERY_BUILDINGS,
  MAX_SCENERY_JUNCTIONS,
  MAX_SCENERY_PLACES,
  MAX_SCENERY_ROAD_FEATURES,
  MAX_SCENERY_STRETCHES,
  MAX_SCENERY_STRUCTURES,
  MAX_STRETCH_M,
  OSM_ATTRIBUTION,
  type PlaceKind,
  ROAD_CLASSES,
  type RoadClass,
  type RoadFeatureKind,
  SCENERY_CORRIDOR_M,
  type SceneryBuilding,
  type SceneryJunction,
  type SceneryModel,
  type SceneryPlace,
  type SceneryRoadFeature,
  type SceneryStretch,
  type SceneryStructure,
  type StructureKind,
  type WaterKind,
} from './scenery';
import type { RouteTrack } from './types';

/** Spacing of the probes across the route (m). */
export const PROBE_M = 20;
/** Buildings never stand closer to the road centre than this (asphalt + verge, m). */
export const BUILDING_MIN_OFFSET_M = 6;
/** Footprints larger than this (m, either way) are not drawn as a building. */
const MAX_FOOTPRINT_M = 250;
/** How far from the road a place node may be to name a built-up stretch (m). */
const PLACE_RADIUS_M: Record<PlaceKind, number> = {
  city: 3000,
  town: 2000,
  village: 1200,
  hamlet: 500,
};
/**
 * Without anything built-up at the road, a place counts only when its node is this close; the
 * place is then taken to reach as far along the road (m).
 */
const PLACE_EXTENT_M: Record<PlaceKind, number> = {
  city: 1500,
  town: 800,
  village: 350,
  hamlet: 120,
};
/** Buildings closer than this along the road count as one built-up area (m). */
const BUILT_UP_GAP_M = 220;

/** Residential land use this close to the road centre makes it a built-up stretch (m). */
const RESIDENTIAL_REACH_M = 40;
/** A mapped town-limit sign moves the computed entry or exit onto itself within this (m). */
const LIMIT_SNAP_M = 400;

// Junctions (all metres). A shared node may be further off than a lone one: GPX tracks and OSM
// centre lines rarely agree exactly, but a lone node near the road can be a coincidence.
const SHARED_NODE_M = 12;
const LONE_NODE_M = 5;
/** A side road is followed this far to tell it from the ridden road (and for its angle). */
const ARM_PROBE_M = 28;
const ARM_MIN_M = 10;
/** Drawn length at most, and when the way ends at another junction. */
const ARM_MAX_M = 90;
const ARM_OPEN_M = 50;
/** Junction nodes closer than this along the route are one junction. */
const JUNCTION_MERGE_M = 22;
/** Least distance (m) between two junctions the route turns off at. */
const TURN_GAP_M = 30;
const turnsOff = (j: { kind: string; turnDeg: number }): boolean =>
  j.kind !== 'roundabout' && Math.abs(j.turnDeg) >= 30;
/** Spacing kept between drawn junctions: through roads win over streets. */
const MAJOR_GAP_M = 45;
const MINOR_GAP_M = 70;

/** The route's direction before and after a junction is taken over this stretch (m from it). */
const TURN_FROM_M = 6;
const TURN_TO_M = 30;
/** Roads this near are kept, so that those on the far side of a roundabout are known. */
const ROAD_REACH_M = 45;

/** Drawn width of a road by class. */
const ROAD_WIDTH_M: Record<RoadClass, number> = {
  motorway: 9,
  trunk: 8,
  primary: 7.5,
  secondary: 7,
  tertiary: 6,
  unclassified: 5,
  residential: 5,
  living_street: 4.5,
};
const MAJOR_RANK = ROAD_CLASSES.indexOf('tertiary');

function isStructure(t: OsmTags): boolean {
  const yes = (v: string | undefined): boolean => !!v && v !== 'no';
  return yes(t.bridge) || yes(t.tunnel);
}
/** On a bridge, in a tunnel or on another layer: never at grade with the ridden road. */
const atGrade = (t: OsmTags): boolean =>
  !isStructure(t) && !(t.layer && Number.parseFloat(t.layer) !== 0);

/** A road in one direction from a junction, and whether the route stays on it. */
interface Leg {
  alongM: number;
  /** Compass heading away from the junction (degrees). */
  headingDeg: number;
  ridden: boolean;
  road: Road;
  arm: Pick<JunctionArm, 'angleDeg' | 'widthM' | 'lengthM'>;
}

export const headingOf = (dx: number, dy: number): number => (Math.atan2(dx, dy) * 180) / Math.PI;
/** An angle in degrees brought into (−180, 180]. */
export function turn(deg: number): number {
  const r = ((deg % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
}
export const apart = (a: number, b: number): number => Math.abs(turn(a - b));
/** What a sign calls it: a through road by its number, a street by its name. */
const labelOf = (r: Road): string =>
  (r.rank <= MAJOR_RANK ? r.ref || r.name : r.name || r.ref) || '';

function junctionKind(bearings: readonly number[]): JunctionKind {
  const legs = [180, ...bearings];
  if (legs.length > 3) return 'crossing';
  const close = legs.some((a, i) => legs.some((b, k) => k > i && apart(a, b) < 55));
  return close ? 'fork' : 't';
}

interface Road {
  /** Place in ROAD_CLASSES: 0 = largest. */
  rank: number;
  widthM: number;
  name: string;
  ref: string;
  roundabout: boolean;
  pts: { x: number; y: number }[];
  /** Node identity: OSM ways that meet share a node, so its exact coordinates. */
  keys: string[];
}

/** Items at least `gapM` apart along the route, better ones (lower rank) first. */
export function thin<T extends { alongM: number }>(
  list: readonly T[],
  gapM: (t: T) => number,
  rank: (t: T) => number = () => 0,
): T[] {
  const kept: T[] = [];
  for (const t of [...list].sort((a, b) => rank(a) - rank(b) || a.alongM - b.alongM)) {
    if (kept.every((k) => Math.abs(k.alongM - t.alongM) >= Math.min(gapM(t), gapM(k))))
      kept.push(t);
  }
  return kept.sort((a, b) => a.alongM - b.alongM);
}

const STOREY_M = 3;

/** Kind and eaves height (m) of a building from its tags. */
export function buildingShape(tags: OsmTags): { kind: BuildingKind; heightM: number } {
  const b = (tags.building ?? 'yes').toLowerCase();
  let kind: BuildingKind = 'other';
  let levels = 2;
  if (
    [
      'house',
      'detached',
      'semidetached_house',
      'terrace',
      'bungalow',
      'residential',
      'yes',
    ].includes(b)
  ) {
    kind = 'house';
    levels = b === 'bungalow' ? 1 : 2;
  } else if (['apartments', 'dormitory', 'hotel'].includes(b)) {
    kind = 'apartments';
    levels = 4;
  } else if (['church', 'chapel', 'cathedral'].includes(b)) {
    kind = 'church';
    levels = 4;
  } else if (['farm', 'farm_auxiliary', 'barn', 'cowshed', 'stable', 'sty'].includes(b)) {
    kind = 'farm';
    levels = 2;
  } else if (
    ['garage', 'garages', 'shed', 'hut', 'carport', 'cabin', 'roof', 'kiosk'].includes(b)
  ) {
    kind = 'shed';
    levels = 1;
  } else if (
    ['industrial', 'warehouse', 'retail', 'commercial', 'office', 'supermarket'].includes(b)
  ) {
    kind = 'industrial';
    levels = 3;
  }
  const height = parseMetres(tags.height);
  const lv = Number.parseFloat(tags['building:levels'] ?? '');
  let heightM: number;
  if (height !== null && height > 1 && height < 300) {
    // `height` includes the roof; the eaves sit roughly a storey lower on pitched roofs.
    heightM = kind === 'house' || kind === 'farm' ? Math.max(2.5, height * 0.7) : height;
  } else if (Number.isFinite(lv) && lv >= 1 && lv <= 80) {
    heightM = lv * STOREY_M;
  } else heightM = levels * STOREY_M;
  if (kind === 'shed') heightM = Math.min(heightM, 4);
  return { kind, heightM: Math.max(2.5, Math.min(250, heightM)) };
}

/** "12", "12 m", "12.5m" → 12.5; feet and other units are not guessed. */
export function parseMetres(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(m|meters?|metres?)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** The land cover or water a polygon stands for, or null. */
export function areaKind(
  tags: OsmTags,
): { water: false; kind: GroundKind } | { water: true; kind: WaterKind } | null {
  const lu = tags.landuse;
  const nat = tags.natural;
  const ww = tags.waterway;
  if (nat === 'water' || ww === 'riverbank') {
    const river = ww === 'riverbank' || ['river', 'canal', 'stream'].includes(tags.water ?? '');
    return { water: true, kind: river ? 'river' : 'lake' };
  }
  if (lu === 'forest' || nat === 'wood') return { water: false, kind: 'forest' };
  if (lu === 'orchard') return { water: false, kind: 'orchard' };
  if (lu === 'vineyard') return { water: false, kind: 'vineyard' };
  if (lu === 'meadow' || nat === 'grassland' || nat === 'heath' || nat === 'scrub')
    return { water: false, kind: 'meadow' };
  if (lu === 'farmland') return { water: false, kind: 'farmland' };
  if (lu === 'grass' || lu === 'village_green' || lu === 'allotments')
    return { water: false, kind: 'grass' };
  if (lu === 'residential') return { water: false, kind: 'residential' };
  return null;
}

/** When two covers start equally near the road, the more telling one wins. */
const GROUND_PRIORITY: Record<GroundKind, number> = {
  forest: 6,
  orchard: 5,
  vineyard: 5,
  meadow: 4,
  farmland: 3,
  grass: 2,
  residential: 1,
};

/** A river or stream centre line: kind and drawn width (m). */
export function lineWater(tags: OsmTags): { kind: WaterKind; widthM: number } | null {
  const ww = tags.waterway;
  if (ww !== 'river' && ww !== 'canal' && ww !== 'stream') return null;
  const width = parseMetres(tags.width);
  const def = ww === 'river' ? 14 : ww === 'canal' ? 10 : 3;
  const w = width !== null && width > 0.5 && width < 300 ? width : def;
  return { kind: ww === 'stream' ? 'stream' : 'river', widthM: w };
}

export interface Pass {
  /** Route distance of the nearest point. */
  alongM: number;
  /** Signed distance, + right. */
  offsetM: number;
  /** Segment index the point projects onto. */
  seg: number;
}

/** A stretch of the route; `fromM` is negative when it runs over a loop's seam. */
interface Stretch {
  fromM: number;
  toM: number;
}

export interface Segments {
  xs: Float64Array;
  ys: Float64Array;
  edges: number;
}

/** Flattens rings or lines into one list of segments (x0 y0 x1 y1 …). */
export function segmentsOf(proj: Projection, lines: readonly (readonly LatLon[])[]): Segments {
  let edges = 0;
  for (const l of lines) edges += Math.max(0, l.length - 1);
  const xs = new Float64Array(edges * 2);
  const ys = new Float64Array(edges * 2);
  let k = 0;
  for (const l of lines) {
    let prev: { x: number; y: number } | null = null;
    for (const p of l) {
      const q = project(proj, p.lat, p.lon);
      if (prev) {
        xs[k] = prev.x;
        ys[k] = prev.y;
        xs[k + 1] = q.x;
        ys[k + 1] = q.y;
        k += 2;
      }
      prev = q;
    }
  }
  return { xs, ys, edges };
}

export interface SceneryBuildOptions {
  corridorM?: number;
  maxBuildings?: number;
  /** What was asked for; the rest is ignored even when an answer contains it. */
  features?: SceneryFeatures;
}

/**
 * Accumulates elements chunk by chunk (duplicates across chunks are ignored), then builds. Its
 * way of measuring against the route (passes, probes) also serves sceneryDetails.ts.
 */
export class SceneryBuilder {
  readonly #track: RouteTrack;
  readonly #corridor: number;
  readonly #maxBuildings: number;
  readonly proj: Projection;
  readonly #x: Float64Array;
  readonly #y: Float64Array;
  readonly totalM: number;
  /** Segment grid: cell → segment indices. */
  readonly #grid = new Map<string, number[]>();
  readonly #cell = 100;
  /** Probes: sample index every PROBE_M, their point and right-hand normal. */
  readonly probes: { i: number; x: number; y: number; nx: number; ny: number; at: number }[] = [];
  readonly #probeGrid = new Map<string, number[]>();
  readonly #probeCell = 200;
  /** Per probe and side (index 2p + (side>0)): nearest ground and water. */
  readonly #ground: { kind: GroundKind; near: number; far: number }[] = [];
  readonly #water: { kind: WaterKind; near: number; far: number }[] = [];
  readonly #seen = new Set<string>();
  readonly #buildings: SceneryBuilding[] = [];
  readonly #places: { name: string; kind: PlaceKind; x: number; y: number }[] = [];
  readonly #structureAlongs: { kind: StructureKind; along: number[] }[] = [];
  readonly #features: SceneryFeatures;
  readonly #roads: Road[] = [];
  readonly #roadNodes: { kind: RoadFeatureKind; x: number; y: number }[] = [];
  readonly #limits: { x: number; y: number; name: string }[] = [];
  /** Per probe: 1 where residential land use reaches the road. */
  readonly #builtUp: Uint8Array;
  elements = 0;

  constructor(track: RouteTrack, options: SceneryBuildOptions = {}) {
    this.#track = track;
    this.#corridor = options.corridorM ?? SCENERY_CORRIDOR_M;
    this.#maxBuildings = options.maxBuildings ?? MAX_SCENERY_BUILDINGS;
    this.#features = options.features ?? DEFAULT_SCENERY_FEATURES;
    const { proj, x, y } = routeXY(track);
    this.proj = proj;
    this.#x = x;
    this.#y = y;
    this.totalM = (track.count - 1) * track.stepM;
    for (let i = 0; i < track.count - 1; i++) {
      const x0 = Math.min(x[i]!, x[i + 1]!);
      const x1 = Math.max(x[i]!, x[i + 1]!);
      const y0 = Math.min(y[i]!, y[i + 1]!);
      const y1 = Math.max(y[i]!, y[i + 1]!);
      for (let cx = Math.floor(x0 / this.#cell); cx <= Math.floor(x1 / this.#cell); cx++) {
        for (let cy = Math.floor(y0 / this.#cell); cy <= Math.floor(y1 / this.#cell); cy++) {
          const k = `${cx},${cy}`;
          let list = this.#grid.get(k);
          if (!list) this.#grid.set(k, (list = []));
          list.push(i);
        }
      }
    }
    const every = Math.max(1, Math.round(PROBE_M / track.stepM));
    for (let i = 0; i < track.count; i += every) {
      const a = Math.max(0, i - 1);
      const b = Math.min(track.count - 1, i + 1);
      let dx = x[b]! - x[a]!;
      let dy = y[b]! - y[a]!;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        dx = 0;
        dy = 1;
      } else {
        dx /= len;
        dy /= len;
      }
      const p = this.probes.length;
      this.probes.push({ i, x: x[i]!, y: y[i]!, nx: dy, ny: -dx, at: i * track.stepM });
      const k = `${Math.floor(x[i]! / this.#probeCell)},${Math.floor(y[i]! / this.#probeCell)}`;
      let list = this.#probeGrid.get(k);
      if (!list) this.#probeGrid.set(k, (list = []));
      list.push(p);
    }
    this.#builtUp = new Uint8Array(this.probes.length);
  }

  /**
   * Every pass of the route within `radius` of a point: the nearest place of each, one per
   * stretch of route (passes closer than 2 × radius along the route are one pass).
   */
  passes(px: number, py: number, radius: number, split = Infinity): Pass[] {
    const xs = this.#x;
    const ys = this.#y;
    const step = this.#track.stepM;
    const c = this.#cell;
    const hits: Pass[] = [];
    const seen = new Set<number>();
    for (let cx = Math.floor((px - radius) / c); cx <= Math.floor((px + radius) / c); cx++) {
      for (let cy = Math.floor((py - radius) / c); cy <= Math.floor((py + radius) / c); cy++) {
        for (const i of this.#grid.get(`${cx},${cy}`) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const ax = xs[i]!;
          const ay = ys[i]!;
          const ux = xs[i + 1]! - ax;
          const uy = ys[i + 1]! - ay;
          const len2 = ux * ux + uy * uy;
          const t =
            len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * ux + (py - ay) * uy) / len2)) : 0;
          const qx = ax + ux * t;
          const qy = ay + uy * t;
          const dist = Math.hypot(px - qx, py - qy);
          if (dist > radius) continue;
          const cross = (px - ax) * uy - (py - ay) * ux;
          hits.push({ alongM: (i + t) * step, offsetM: cross >= 0 ? dist : -dist, seg: i });
        }
      }
    }
    if (hits.length === 0) return hits;
    hits.sort((a, b) => a.alongM - b.alongM);
    // Passes: runs of hits without a gap along the route; within a run, a new pass starts
    // where the distance rose by more than `split` since the nearest point (and falls again).
    const passes: Pass[] = [];
    const gap = 2 * Math.min(radius, split);
    let best = hits[0]!;
    let rising = false;
    let peak = 0;
    let last = best.alongM;
    for (let k = 1; k < hits.length; k++) {
      const h = hits[k]!;
      const d = Math.abs(h.offsetM);
      if (h.alongM - last > gap) {
        if (!rising) passes.push(best);
        best = h;
        rising = false;
      } else if (!rising) {
        if (d < Math.abs(best.offsetM)) best = h;
        else if (d > Math.abs(best.offsetM) + split) {
          passes.push(best);
          rising = true;
          peak = d;
        }
      } else {
        peak = Math.max(peak, d);
        if (d < peak - split) {
          best = h;
          rising = false;
        }
      }
      last = h.alongM;
    }
    if (!rising) passes.push(best);
    // A loop's start and end are one place: the same pass when both lie at the seam.
    if (this.#track.loop && passes.length > 1) {
      const first = passes[0]!;
      const lastP = passes[passes.length - 1]!;
      const seam = first.alongM + (this.totalM - lastP.alongM);
      if (seam < 2 * Math.min(radius, split)) {
        if (Math.abs(lastP.offsetM) < Math.abs(first.offsetM)) passes.shift();
        else passes.pop();
      }
    }
    return passes;
  }

  /** Adds the elements of one answer. */
  add(elements: readonly OsmElement[]): void {
    for (const e of elements) {
      const key = `${e.type}/${e.id}`;
      if (this.#seen.has(key)) continue;
      this.#seen.add(key);
      this.elements++;
      try {
        this.#addOne(e);
      } catch {
        // a malformed element is skipped
      }
    }
  }

  #addOne(e: OsmElement): void {
    const t = e.tags;
    if (e.type === 'node') {
      this.#addNode(project(this.proj, e.lat, e.lon), t);
      return;
    }
    if (e.type === 'way' && t.highway) {
      if (isStructure(t))
        this.#addStructure(e.geometry, t.tunnel && t.tunnel !== 'no' ? 'tunnel' : 'bridge');
      else if (this.#features.junctions && atGrade(t)) this.#addRoad(e.geometry, t);
      return;
    }
    if (e.type === 'way' && t.building && t.building !== 'no') {
      this.#addBuilding(e.geometry, t);
      return;
    }
    const line = e.type === 'way' ? lineWater(t) : null;
    if (line && e.type === 'way') {
      const segs = segmentsOf(this.proj, [e.geometry]);
      this.#probeLine(segs, line.kind, line.widthM);
      return;
    }
    const area = areaKind(t);
    if (!area) return;
    const rings =
      e.type === 'way'
        ? [e.geometry]
        : e.type === 'relation'
          ? e.members
              .filter((m) => m.role === 'outer' || m.role === 'inner' || m.role === '')
              .map((m) => m.geometry)
          : [];
    if (rings.length === 0) return;
    // A way must be closed to be an area.
    if (e.type === 'way') {
      const g = e.geometry;
      const a = g[0]!;
      const b = g[g.length - 1]!;
      if (g.length < 4 || a.lat !== b.lat || a.lon !== b.lon) return;
    }
    this.#probeArea(segmentsOf(this.proj, rings), area);
  }

  #addNode(p: { x: number; y: number }, t: OsmTags): void {
    if (this.#features.townSigns) {
      const kind = t.place as PlaceKind | undefined;
      const name = cleanText(t.name ?? '', MAX_PLACE_NAME);
      if (kind && Object.hasOwn(PLACE_RADIUS_M, kind) && name)
        this.#places.push({ name, kind, x: p.x, y: p.y });
      if (/city_limit|DE:31[01]/.test(t.traffic_sign ?? ''))
        this.#limits.push({ name: t.city_limit === 'end' ? '' : name, x: p.x, y: p.y });
    }
    if (!this.#features.junctions) return;
    const kind: RoadFeatureKind | null =
      t.highway === 'traffic_signals' || t.crossing === 'traffic_signals'
        ? 'signals'
        : t.railway === 'level_crossing'
          ? 'level_crossing'
          : t.highway === 'crossing' && t.crossing !== 'unmarked' && t.crossing !== 'no'
            ? 'crossing'
            : null;
    if (kind) this.#roadNodes.push({ kind, x: p.x, y: p.y });
  }

  #addRoad(geometry: readonly LatLon[], tags: OsmTags): void {
    const cls = (tags.highway ?? '').replace(/_link$/, '') as RoadClass;
    const rank = ROAD_CLASSES.indexOf(cls);
    if (rank < 0) return;
    const pts = geometry.map((p) => project(this.proj, p.lat, p.lon));
    if (!pts.some((p) => this.passes(p.x, p.y, ROAD_REACH_M).length > 0)) return;
    this.#roads.push({
      rank,
      widthM: ROAD_WIDTH_M[cls],
      name: cleanText(tags.name ?? '', MAX_ROAD_NAME),
      ref: cleanText(tags.ref ?? '', MAX_ROAD_NAME),
      roundabout: tags.junction === 'roundabout' || tags.junction === 'circular',
      pts,
      keys: geometry.map((p) => `${p.lat},${p.lon}`),
    });
  }

  #addBuilding(geometry: readonly LatLon[], tags: OsmTags): void {
    if (this.#buildings.length >= this.#maxBuildings * 3) return; // runaway input
    const pts = geometry.map((p) => project(this.proj, p.lat, p.lon));
    const ring =
      pts.length > 1 && pts[0]!.x === pts[pts.length - 1]!.x && pts[0]!.y === pts[pts.length - 1]!.y
        ? pts.slice(0, -1)
        : pts;
    if (ring.length < 3) return;
    let cx = 0;
    let cy = 0;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of ring) {
      cx += p.x;
      cy += p.y;
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    cx /= ring.length;
    cy /= ring.length;
    if (x1 - x0 > MAX_FOOTPRINT_M || y1 - y0 > MAX_FOOTPRINT_M) return;
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    const shape = buildingShape(tags);
    const xs = this.#x;
    const ys = this.#y;
    for (const pass of this.passes(cx, cy, this.#corridor + reach)) {
      const i = pass.seg;
      const ux0 = xs[i + 1]! - xs[i]!;
      const uy0 = ys[i + 1]! - ys[i]!;
      const ul = Math.hypot(ux0, uy0) || 1;
      const ux = ux0 / ul;
      const uy = uy0 / ul;
      let a0 = Infinity;
      let a1 = -Infinity;
      let l0 = Infinity;
      let l1 = -Infinity;
      for (const p of ring) {
        const vx = p.x - cx;
        const vy = p.y - cy;
        const a = vx * ux + vy * uy;
        const l = vx * uy - vy * ux;
        a0 = Math.min(a0, a);
        a1 = Math.max(a1, a);
        l0 = Math.min(l0, l);
        l1 = Math.max(l1, l);
      }
      const lengthM = Math.max(2, a1 - a0);
      const depthM = Math.max(2, l1 - l0);
      let offsetM = pass.offsetM + (l0 + l1) / 2;
      // Keep the road clear: a house mapped onto the road edge moves back onto the verge.
      const side = offsetM >= 0 ? 1 : -1;
      const inner = Math.abs(offsetM) - depthM / 2;
      if (inner < BUILDING_MIN_OFFSET_M) offsetM = side * (BUILDING_MIN_OFFSET_M + depthM / 2);
      if (Math.abs(offsetM) - depthM / 2 > this.#corridor) continue;
      let alongM = pass.alongM + (a0 + a1) / 2;
      if (this.#track.loop && this.totalM > 0) {
        alongM = ((alongM % this.totalM) + this.totalM) % this.totalM;
      } else if (alongM < -this.#corridor || alongM > this.totalM + this.#corridor) continue;
      this.#buildings.push({
        alongM,
        offsetM,
        lengthM,
        depthM,
        heightM: shape.heightM,
        kind: shape.kind,
      });
    }
  }

  #addStructure(geometry: readonly LatLon[], kind: StructureKind): void {
    const along: number[] = [];
    for (const p of geometry) {
      const q = project(this.proj, p.lat, p.lon);
      for (const pass of this.passes(q.x, q.y, 8)) along.push(pass.alongM);
    }
    if (along.length >= 2) this.#structureAlongs.push({ kind, along });
  }

  /** Probes near a box: indices into #probes. */
  probesNear(x0: number, y0: number, x1: number, y1: number): number[] {
    const r = this.#corridor;
    const c = this.#probeCell;
    const out: number[] = [];
    for (let cx = Math.floor((x0 - r) / c); cx <= Math.floor((x1 + r) / c); cx++) {
      for (let cy = Math.floor((y0 - r) / c); cy <= Math.floor((y1 + r) / c); cy++) {
        for (const p of this.#probeGrid.get(`${cx},${cy}`) ?? []) out.push(p);
      }
    }
    return out;
  }

  bounds(s: Segments): [number, number, number, number] {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let k = 0; k < s.xs.length; k++) {
      x0 = Math.min(x0, s.xs[k]!);
      x1 = Math.max(x1, s.xs[k]!);
      y0 = Math.min(y0, s.ys[k]!);
      y1 = Math.max(y1, s.ys[k]!);
    }
    return [x0, y0, x1, y1];
  }

  /** Where the probe line (P + t·n) crosses the segments: sorted t values. */
  crossings(s: Segments, px: number, py: number, nx: number, ny: number, limit: number): number[] {
    const ts: number[] = [];
    for (let e = 0; e < s.edges; e++) {
      const ax = s.xs[2 * e]!;
      const ay = s.ys[2 * e]!;
      const bx = s.xs[2 * e + 1]!;
      const by = s.ys[2 * e + 1]!;
      const ex = bx - ax;
      const ey = by - ay;
      const denom = nx * ey - ny * ex;
      if (Math.abs(denom) < 1e-12) continue;
      const qx = ax - px;
      const qy = ay - py;
      const t = (qx * ey - qy * ex) / denom;
      const u = (qx * ny - qy * nx) / denom;
      // Half-open on the segment so a shared vertex counts once.
      if (u < 0 || u >= 1) continue;
      if (Math.abs(t) > limit) {
        // Far crossings still matter for the even-odd rule: keep them clamped.
        ts.push(t > 0 ? limit + 1 : -limit - 1);
      } else ts.push(t);
    }
    return ts.sort((a, b) => a - b);
  }

  #record(p: number, t0: number, t1: number, water: boolean, kind: GroundKind | WaterKind): void {
    const C = this.#corridor;
    for (const side of [1, -1] as const) {
      const lo = side > 0 ? Math.max(0, t0) : Math.max(0, -t1);
      const hi = side > 0 ? Math.min(C, t1) : Math.min(C, -t0);
      if (hi - lo < 1) continue;
      const idx = 2 * p + (side > 0 ? 1 : 0);
      if (water) {
        const cur = this.#water[idx];
        if (!cur || lo < cur.near)
          this.#water[idx] = { kind: kind as WaterKind, near: lo, far: hi };
      } else {
        const cur = this.#ground[idx];
        const k = kind as GroundKind;
        if (
          !cur ||
          lo < cur.near - 2 ||
          (Math.abs(lo - cur.near) <= 2 && GROUND_PRIORITY[k] > GROUND_PRIORITY[cur.kind])
        )
          this.#ground[idx] = { kind: k, near: lo, far: hi };
      }
    }
  }

  #probeArea(
    s: Segments,
    area: { water: false; kind: GroundKind } | { water: true; kind: WaterKind },
  ): void {
    if (s.edges < 3) return;
    const [x0, y0, x1, y1] = this.bounds(s);
    const C = this.#corridor;
    for (const p of this.probesNear(x0, y0, x1, y1)) {
      const pr = this.probes[p]!;
      if (pr.x < x0 - C || pr.x > x1 + C || pr.y < y0 - C || pr.y > y1 + C) continue;
      const ts = this.crossings(s, pr.x, pr.y, pr.nx, pr.ny, C);
      for (let k = 0; k + 1 < ts.length; k += 2) {
        const a = ts[k]!;
        const b = ts[k + 1]!;
        if (b < -C || a > C) continue;
        if (
          !area.water &&
          area.kind === 'residential' &&
          a <= RESIDENTIAL_REACH_M &&
          b >= -RESIDENTIAL_REACH_M
        )
          this.#builtUp[p] = 1;
        this.#record(p, a, b, area.water, area.kind);
      }
    }
  }

  #probeLine(s: Segments, kind: WaterKind, widthM: number): void {
    if (s.edges < 1) return;
    const [x0, y0, x1, y1] = this.bounds(s);
    const C = this.#corridor;
    for (const p of this.probesNear(x0, y0, x1, y1)) {
      const pr = this.probes[p]!;
      for (const t of this.crossings(s, pr.x, pr.y, pr.nx, pr.ny, C + widthM)) {
        if (Math.abs(t) > C + widthM / 2) continue;
        // A stream right under the road (a culvert) is not drawn as running alongside.
        if (Math.abs(t) < widthM / 2 + 3) continue;
        this.#record(p, t - widthM / 2, t + widthM / 2, true, kind);
      }
    }
  }

  stretches<K extends string>(
    cells: readonly ({ kind: K; near: number; far: number } | undefined)[],
  ): SceneryStretch<K>[] {
    const out: SceneryStretch<K>[] = [];
    const half = PROBE_M / 2;
    const total = this.totalM;
    for (const side of [-1, 1] as const) {
      let cur: SceneryStretch<K> | null = null;
      let count = 0;
      const close = (): void => {
        if (cur && count >= 2 && cur.toM - cur.fromM >= 30) out.push(cur);
        cur = null;
        count = 0;
      };
      for (let p = 0; p < this.probes.length; p++) {
        const c = cells[2 * p + (side > 0 ? 1 : 0)];
        const at = this.probes[p]!.at;
        if (!c) {
          close();
          continue;
        }
        const from = Math.max(0, at - half);
        const to = Math.min(total, at + half);
        const s = cur as SceneryStretch<K> | null;
        if (
          s &&
          s.kind === c.kind &&
          Math.abs(c.near - s.nearM) <= 12 &&
          Math.abs(c.far - s.farM) <= 30 &&
          to - s.fromM <= MAX_STRETCH_M
        ) {
          s.toM = to;
          s.nearM = Math.min(s.nearM, c.near);
          s.farM = Math.max(s.farM, c.far);
          count++;
        } else {
          close();
          cur = {
            kind: c.kind,
            side,
            fromM: from,
            toM: to,
            nearM: c.near,
            farM: Math.max(c.near + 1, c.far),
          };
          count = 1;
        }
      }
      close();
    }
    return out
      .map((s) => ({
        ...s,
        fromM: Math.round(s.fromM),
        toM: Math.round(s.toM),
        nearM: Math.round(s.nearM),
        farM: Math.max(Math.round(s.nearM) + 1, Math.round(s.farM)),
      }))
      .filter((s) => s.toM > s.fromM)
      .sort((a, b) => a.fromM - b.fromM);
  }

  /** Runs of sorted distances without a gap over `gapM`, joined across a loop's seam. */
  #runs(alongs: readonly number[], gapM: number, padM: number, minCount: number): Stretch[] {
    const runs: (Stretch & { n: number })[] = [];
    for (const at of alongs) {
      const cur = runs[runs.length - 1];
      if (cur && at + padM - cur.toM <= gapM) {
        cur.toM = at + padM;
        cur.n++;
      } else runs.push({ fromM: at - padM, toM: at + padM, n: 1 });
    }
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (this.#track.loop && first && last && first !== last) {
      if (first.fromM + this.totalM - last.toM <= gapM) {
        first.fromM = last.fromM - this.totalM;
        first.n += last.n;
        runs.pop();
      }
    }
    return runs.filter((x) => x.n >= minCount).map(({ fromM, toM }) => ({ fromM, toM }));
  }

  /** Stretches of the route inside a settlement, with or without a name. */
  #builtUpStretches(buildings: readonly SceneryBuilding[]): Stretch[] {
    const probed = this.probes.filter((_, p) => this.#builtUp[p] === 1).map((p) => p.at);
    const residential = this.#runs(probed, BUILT_UP_GAP_M, PROBE_M / 2, 4);
    // Where no residential area is mapped, a row of houses says the same.
    const alongs = buildings
      .filter((b) => Math.abs(b.offsetM) <= 80)
      .map((b) => b.alongM)
      .sort((a, b) => a - b);
    const rows = this.#runs(alongs, BUILT_UP_GAP_M, 30, 3).filter(
      (r) => !residential.some((q) => q.fromM < r.toM && r.fromM < q.toM),
    );
    return [...residential, ...rows].sort((a, b) => a.fromM - b.fromM);
  }

  #signs(buildings: readonly SceneryBuilding[], missing: readonly Stretch[]): SceneryPlace[] {
    const total = this.totalM;
    const loop = this.#track.loop;
    const stretches = this.#builtUpStretches(buildings);
    interface Visit {
      name: string;
      kind: PlaceKind;
      alongM: number;
      score: number;
    }
    type Named = Stretch & { name: string; kind: PlaceKind };
    const inStretch = new Map<Stretch, Visit[]>();
    const named: Named[] = [];
    const loose: Named[] = [];
    for (const { name, kind, x, y } of this.#places) {
      for (const pass of this.passes(x, y, PLACE_RADIUS_M[kind], 250)) {
        const off = Math.abs(pass.offsetM);
        let best: Stretch | null = null;
        let bestD = 300;
        let at = pass.alongM;
        for (const st of stretches) {
          // On a loop the stretch over the seam starts below zero.
          for (const a of loop ? [pass.alongM, pass.alongM - total] : [pass.alongM]) {
            const d = Math.max(0, st.fromM - a, a - st.toM);
            if (d < bestD) [best, bestD, at] = [st, d, a];
          }
        }
        if (best) {
          const list = inStretch.get(best) ?? [];
          list.push({ name, kind, alongM: at, score: off / PLACE_RADIUS_M[kind] });
          inStretch.set(best, list);
        } else if (off <= PLACE_EXTENT_M[kind]) {
          const reach = PLACE_EXTENT_M[kind];
          loose.push({ name, kind, fromM: pass.alongM - reach, toM: pass.alongM + reach });
        }
      }
    }
    for (const [st, visits] of inStretch) {
      // The most central place names the stretch; others in the same built-up area share it
      // when they are clearly further along and close to the road.
      const kept: Visit[] = [];
      for (const v of visits.sort((a, b) => a.score - b.score)) {
        if (
          kept.length === 0 ||
          (v.score <= 0.5 && kept.every((k) => Math.abs(k.alongM - v.alongM) >= 400))
        )
          kept.push(v);
      }
      kept.sort((a, b) => a.alongM - b.alongM);
      kept.forEach((v, i) => {
        const edge = (o: Visit): number => (v.alongM + o.alongM) / 2;
        named.push({
          name: v.name,
          kind: v.kind,
          fromM: i > 0 ? Math.max(st.fromM, edge(kept[i - 1]!)) : st.fromM,
          toM: i < kept.length - 1 ? Math.min(st.toM, edge(kept[i + 1]!)) : st.toM,
        });
      });
    }
    // A place away from its houses must not add a second pair of signs.
    for (const l of loose) {
      const known = named.some(
        (n) => n.name === l.name && n.fromM < l.toM + 1000 && l.fromM < n.toM + 1000,
      );
      if (!known) named.push(l);
    }

    // Mapped town-limit signs are more exact than any of this.
    const limits = this.#limits.flatMap((l) =>
      this.passes(l.x, l.y, 15).map((p) => ({ alongM: p.alongM, name: l.name })),
    );
    // Each belongs to the end of the place it is nearer to.
    const snap = (at: number, other: number): number => {
      let best = at;
      let d = LIMIT_SNAP_M;
      for (const l of limits) {
        const e = Math.abs(l.alongM - at);
        if (e < d && e < Math.abs(l.alongM - other)) [best, d] = [l.alongM, e];
      }
      return best;
    };
    const out: SceneryPlace[] = [];
    const wrap = (at: number): number =>
      Math.round(loop ? ((at % total) + total) % total : Math.max(0, Math.min(total, at)));
    for (const { name, kind, fromM, toM } of named) {
      const from = snap(fromM, toM);
      const to = snap(toM, fromM);
      out.push({ name, kind, alongM: wrap(from) });
      // No exit where the route ends inside the place.
      if (to - from >= 60 && (loop || to < total - 20))
        out.push({ name, kind, alongM: wrap(to), exit: true });
    }
    // A mapped sign that carries a name nothing else produced.
    for (const l of limits) {
      if (l.name && !out.some((o) => o.name === l.name && Math.abs(o.alongM - l.alongM) < 3000))
        out.push({ name: l.name, kind: 'village', alongM: wrap(l.alongM) });
    }
    return out
      .filter((p) => !missing.some((r) => p.alongM > r.fromM - 60 && p.alongM < r.toM + 60))
      .sort((a, b) => a.alongM - b.alongM)
      .slice(0, MAX_SCENERY_PLACES);
  }

  /** Signed distance (+ right) of a point to the route within 60 m along of a place on it. */
  #offsetNear(x: number, y: number, alongM: number): number {
    const n = this.#track.count - 1;
    const step = this.#track.stepM;
    const reach = Math.ceil(60 / step);
    const mid = Math.floor(alongM / step);
    let best = Infinity;
    for (let k = mid - reach; k <= mid + reach; k++) {
      if (!this.#track.loop && (k < 0 || k >= n)) continue;
      const i = ((k % n) + n) % n;
      const ax = this.#x[i]!;
      const ay = this.#y[i]!;
      const ux = this.#x[i + 1]! - ax;
      const uy = this.#y[i + 1]! - ay;
      const len2 = ux * ux + uy * uy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / len2)) : 0;
      const d = Math.hypot(x - ax - ux * t, y - ay - uy * t);
      if (d < Math.abs(best)) best = (x - ax) * uy - (y - ay) * ux >= 0 ? d : -d;
    }
    return best;
  }

  /**
   * The road leaving node i of `road` in one direction, seen from the route at `pass`: `ridden`
   * when it stays with the route; null when it is too short to tell.
   */
  #leg(
    road: Road,
    i: number,
    dir: 1 | -1,
    pass: Pass,
    shared: (key: string) => boolean,
  ): Leg | null {
    const p0 = road.pts[i]!;
    const line: { x: number; y: number; len: number }[] = [];
    let probe: { x: number; y: number } | null = null;
    let len = 0;
    let end = i;
    for (let k = i + dir; k >= 0 && k < road.pts.length && len < ARM_MAX_M; k += dir) {
      const a = road.pts[k - dir]!;
      const b = road.pts[k]!;
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      if (!probe && len + seg >= ARM_PROBE_M) {
        const t = (ARM_PROBE_M - len) / seg;
        probe = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      }
      len += seg;
      end = k;
      line.push({ ...b, len });
    }
    if (!probe && len < ARM_MIN_M) return null;
    const probeLen = probe ? ARM_PROBE_M : len;
    probe ??= road.pts[end]!;
    const offset = this.#offsetNear(probe.x, probe.y, pass.alongM);
    let ridden =
      Math.abs(offset) < Math.max(8, 0.36 * probeLen) ||
      Math.abs(offset - pass.offsetM) < 0.25 * probeLen;
    const pl = Math.hypot(probe.x - p0.x, probe.y - p0.y) || 1;
    const ux = (probe.x - p0.x) / pl;
    const uy = (probe.y - p0.y) / pl;
    // As far as the way keeps to a straight line from the junction.
    let straight = 0;
    for (const q of line) {
      if (Math.abs((q.x - p0.x) * uy - (q.y - p0.y) * ux) > 8) break;
      straight = q.len;
    }
    if (straight === len && len < ARM_OPEN_M && shared(road.keys[end]!)) straight = ARM_OPEN_M;
    // The route's direction there: the mean over a few samples, as the scene lays it out.
    const s0 = Math.max(0, pass.seg - 1);
    const s1 = Math.min(this.#track.count - 1, pass.seg + 2);
    const hx = this.#x[s1]! - this.#x[s0]!;
    const hy = this.#y[s1]! - this.#y[s0]!;
    const deg = (Math.atan2(ux * hy - uy * hx, ux * hx + uy * hy) * 180) / Math.PI;
    // The ridden road goes on before the start and past the finish.
    const ends = Math.min(pass.alongM, this.totalM - pass.alongM);
    if (!this.#track.loop && ends < 60 && Math.abs(Math.abs(deg) - 90) > 55) ridden = true;
    return {
      alongM: pass.alongM,
      headingDeg: headingOf(ux, uy),
      ridden,
      road,
      arm: {
        angleDeg: (deg >= 0 ? 1 : -1) * Math.round(Math.max(30, Math.min(150, Math.abs(deg)))),
        widthM: road.widthM,
        lengthM: Math.round(Math.max(probeLen, Math.min(ARM_MAX_M, straight))),
      },
    };
  }

  /** The route's compass heading from one distance to another; null where there is no route. */
  #routeHeading(fromM: number, toM: number): number | null {
    const loop = this.#track.loop;
    const total = this.totalM;
    if (!loop && (toM < 1 || fromM > total - 1)) return null;
    const at = (m: number): { x: number; y: number } => {
      const d = loop ? ((m % total) + total) % total : Math.max(0, Math.min(total, m));
      const f = d / this.#track.stepM;
      const i = Math.min(this.#track.count - 2, Math.floor(f));
      const t = f - i;
      return {
        x: this.#x[i]! + (this.#x[i + 1]! - this.#x[i]!) * t,
        y: this.#y[i]! + (this.#y[i + 1]! - this.#y[i]!) * t,
      };
    };
    const a = at(fromM);
    const b = at(toM);
    return Math.hypot(b.x - a.x, b.y - a.y) < 1 ? null : headingOf(b.x - a.x, b.y - a.y);
  }

  /**
   * How the route comes to a junction that spans [fromM, toM] and leaves it. `on`: whether it
   * goes on at all.
   */
  #turnAt(fromM: number, toM = fromM): { incoming: number; turnDeg: number; on: boolean } {
    const before = this.#routeHeading(fromM - TURN_TO_M, fromM - TURN_FROM_M);
    const after = this.#routeHeading(toM + TURN_FROM_M, toM + TURN_TO_M);
    const incoming = before ?? after ?? 0;
    return {
      incoming,
      turnDeg: Math.round(turn((after ?? incoming) - incoming)),
      on: after !== null,
    };
  }

  /** The arms of a junction: the road the route goes on along, then the others, largest first. */
  #arms(
    legs: readonly Leg[],
    { incoming, turnDeg, on }: { incoming: number; turnDeg: number; on: boolean },
  ): JunctionArm[] {
    const make = (l: Leg, continues: boolean): JunctionArm => ({
      ...l.arm,
      bearingDeg: Math.round(turn(l.headingDeg - incoming)),
      continues,
      road: ROAD_CLASSES[l.road.rank]!,
      name: l.road.name,
      ref: l.road.ref,
    });
    const byRank = [...legs].sort((a, b) => a.road.rank - b.road.rank);
    const arms: JunctionArm[] = [];
    if (on) {
      const off = (l: Leg): number => apart(l.headingDeg - incoming, turnDeg);
      const next = byRank.filter((l) => l.ridden && off(l) < 50).sort((a, b) => off(a) - off(b))[0];
      arms.push(
        next
          ? make(next, true)
          : {
              bearingDeg: turnDeg,
              continues: true,
              angleDeg: turnDeg,
              widthM: ROAD_WIDTH_M.unclassified,
              lengthM: ARM_OPEN_M,
              road: null,
              name: '',
              ref: '',
            },
      );
    }
    for (const l of byRank) {
      if (l.ridden) continue;
      const arm = make(l, false);
      const same = arms.filter((a) => !a.continues && a.angleDeg > 0 === arm.angleDeg > 0);
      if (same.length < 2 && same.every((a) => apart(a.angleDeg, arm.angleDeg) > 35))
        arms.push(arm);
    }
    return arms.slice(0, MAX_JUNCTION_ARMS);
  }

  /** Roundabouts on the route: where it enters and leaves the ring, and the roads around it. */
  #roundabouts(structures: readonly SceneryStructure[]): (SceneryJunction & { rank: number })[] {
    const out: (SceneryJunction & { rank: number })[] = [];
    // A ring is often mapped as several ways.
    const ring = this.#roads.filter((r) => r.roundabout);
    const nodes = ring.flatMap((r) => r.pts.map((p, i) => ({ p, key: r.keys[i]! })));
    const alongs = nodes
      .flatMap(({ p }) => this.passes(p.x, p.y, SHARED_NODE_M))
      .map((p) => p.alongM)
      .filter((m) => !onStructure(structures, m))
      .sort((a, b) => a - b);
    for (const { fromM, toM } of this.#runs(alongs, 100, 0, 1)) {
      const route = this.#turnAt(fromM, toM);
      const mid = (fromM + toM) / 2;
      const here = new Set(
        nodes
          .filter(({ p }) => Math.abs(this.#offsetNear(p.x, p.y, mid)) < 60)
          .map(({ key }) => key),
      );
      const legs: Leg[] = [];
      for (const road of this.#roads) {
        if (road.roundabout) continue;
        road.keys.forEach((key, i) => {
          if (!here.has(key)) return;
          for (const dir of [1, -1] as const) {
            const pass = { alongM: mid, offsetM: 0, seg: Math.floor(mid / this.#track.stepM) };
            const leg = this.#leg(road, i, dir, pass as Pass, () => false);
            if (!leg) continue;
            const bearing = turn(leg.headingDeg - route.incoming);
            // The road the route comes in on, and the one it leaves by.
            if (apart(bearing, 180) < 35) continue;
            legs.push({ ...leg, ridden: route.on && apart(bearing, route.turnDeg) < 35 });
          }
        });
      }
      const arms = this.#arms(legs, route);
      if (arms.length === 0) continue;
      const rank = Math.min(...ring.map((r) => r.rank), ...legs.map((l) => l.road.rank));
      out.push({
        rank: -1, // never thinned out in favour of a road at its edge
        alongM: Math.round(fromM < 0 ? fromM + this.totalM : fromM),
        kind: 'roundabout',
        turnDeg: route.turnDeg,
        exitM: Math.round(toM - fromM),
        major: rank <= MAJOR_RANK,
        name: '',
        arms,
      });
    }
    return out;
  }

  #junctions(structures: readonly SceneryStructure[]): SceneryJunction[] {
    const use = new Map<string, number>();
    for (const r of this.#roads) for (const k of new Set(r.keys)) use.set(k, (use.get(k) ?? 0) + 1);
    const shared = (k: string): boolean => (use.get(k) ?? 0) > 1;
    const rings = this.#roundabouts(structures);
    const inRing = (m: number): boolean =>
      rings.some((r) => m > r.alongM - 25 && m < r.alongM + r.exitM + 25);
    const sides: Leg[] = [];
    const ridden: Leg[] = [];
    for (const r of this.#roads) {
      if (r.roundabout) continue;
      r.pts.forEach((p, i) => {
        const reach = shared(r.keys[i]!) ? SHARED_NODE_M : LONE_NODE_M;
        for (const pass of this.passes(p.x, p.y, reach)) {
          if (onStructure(structures, pass.alongM) || inRing(pass.alongM)) continue;
          for (const dir of [1, -1] as const) {
            const leg = this.#leg(r, i, dir, pass, shared);
            if (leg) (leg.ridden ? ridden : sides).push(leg);
          }
        }
      });
    }
    sides.sort((a, b) => a.alongM - b.alongM);
    ridden.sort((a, b) => a.alongM - b.alongM);
    const groups: Leg[][] = [];
    for (const c of sides) {
      const g = groups[groups.length - 1];
      if (g && c.alongM - g[g.length - 1]!.alongM <= JUNCTION_MERGE_M) g.push(c);
      else groups.push([c]);
    }
    let first = 0;
    const all = groups.map((g) => {
      const main = g.reduce((a, b) => (b.road.rank < a.road.rank ? b : a));
      const at = main.alongM;
      while (first < ridden.length && ridden[first]!.alongM < at - JUNCTION_MERGE_M) first++;
      const near: Leg[] = [];
      for (let i = first; i < ridden.length && ridden[i]!.alongM <= at + JUNCTION_MERGE_M; i++)
        near.push(ridden[i]!);
      const route = this.#turnAt(at);
      const arms = this.#arms([...g, ...near], route);
      const own = new Set(near.map((l) => labelOf(l.road)));
      const other = [...g].sort((a, b) => a.road.rank - b.road.rank).map((l) => labelOf(l.road));
      return {
        rank: main.road.rank,
        alongM: Math.round(at),
        kind: junctionKind(arms.map((a) => a.bearingDeg)),
        turnDeg: route.turnDeg,
        exitM: 0,
        major: main.road.rank <= MAJOR_RANK,
        // Not the name of the ridden road, unless the route turns off it.
        name: other.find((n) => n && (Math.abs(route.turnDeg) >= 30 || !own.has(n))) ?? '',
        arms,
      };
    });
    return thin(
      [...all, ...rings],
      // Where the route turns off, the junction stays, whatever is next to it.
      (j) => (turnsOff(j) ? TURN_GAP_M : j.major ? MAJOR_GAP_M : MINOR_GAP_M),
      (j) => (turnsOff(j) ? -1 : j.rank),
    )
      .map((j): SceneryJunction => {
        const { rank: _rank, ...junction } = j;
        return junction;
      })
      .slice(0, MAX_SCENERY_JUNCTIONS);
  }

  #roadFeatures(
    structures: readonly SceneryStructure[],
    junctions: readonly SceneryJunction[],
  ): SceneryRoadFeature[] {
    type At = { alongM: number };
    const at: Record<RoadFeatureKind, At[]> = {
      signals: [],
      crossing: [],
      level_crossing: [],
      roundabout: [],
    };
    for (const n of this.#roadNodes) {
      for (const { alongM } of this.passes(n.x, n.y, n.kind === 'signals' ? SHARED_NODE_M : 8))
        if (!onStructure(structures, alongM)) at[n.kind].push({ alongM });
    }
    for (const r of this.#roads) {
      if (!r.roundabout) continue;
      const alongs = r.pts
        .flatMap((p) => this.passes(p.x, p.y, SHARED_NODE_M))
        .map((p) => p.alongM)
        .sort((a, b) => a - b);
      alongs.forEach((a, i) => {
        if (i === 0 || a - alongs[i - 1]! > 100) at.roundabout.push({ alongM: Math.max(0, a - 8) });
      });
    }
    // The lights of one intersection are mapped per approach: one stands for all. It stands
    // before the junction, not in the middle of it.
    const signals = thin(at.signals, () => 45).map(({ alongM }) => {
      const j = junctions.find((q) => Math.abs(q.alongM - alongM) <= 8);
      return { alongM: j ? Math.max(0, j.alongM - 8) : alongM };
    });
    const clear = (x: At, list: readonly At[], m: number): boolean =>
      list.every((q) => Math.abs(q.alongM - x.alongM) >= m);
    const kinds: [RoadFeatureKind, At[]][] = [
      ['signals', signals],
      [
        'crossing',
        thin(at.crossing, () => 40).filter((x) => clear(x, signals, 25) && clear(x, junctions, 6)),
      ],
      ['level_crossing', thin(at.level_crossing, () => 30)],
      ['roundabout', thin(at.roundabout, () => 60)],
    ];
    return kinds
      .flatMap(([kind, list]) => list.map((x) => ({ kind, alongM: Math.round(x.alongM) })))
      .sort((a, b) => a.alongM - b.alongM)
      .slice(0, MAX_SCENERY_ROAD_FEATURES);
  }

  #structures(): SceneryStructure[] {
    const out: SceneryStructure[] = [];
    for (const s of this.#structureAlongs) {
      const a = [...s.along].sort((x, y) => x - y);
      let from = a[0]!;
      let prev = a[0]!;
      const flush = (to: number): void => {
        if (to - from >= 8)
          out.push({ kind: s.kind, fromM: Math.round(from), toM: Math.round(to) });
      };
      for (let k = 1; k < a.length; k++) {
        if (a[k]! - prev > 40) {
          flush(prev);
          from = a[k]!;
        }
        prev = a[k]!;
      }
      flush(prev);
    }
    return out
      .filter((s) => s.toM > s.fromM)
      .sort((a, b) => a.fromM - b.fromM)
      .slice(0, MAX_SCENERY_STRUCTURES);
  }

  /**
   * The model of everything added so far, bounded in counts and size, and its encoding; more can
   * be added afterwards. `missing`: the stretches of the route nothing was loaded for.
   */
  finish(fetchedAt: number, missing: Stretch[] = []): { model: SceneryModel; text: string } {
    let truncated = false;
    let buildings = this.#buildings;
    if (buildings.length > this.#maxBuildings) {
      truncated = true;
      buildings = [...buildings]
        .sort((a, b) => Math.abs(a.offsetM) - Math.abs(b.offsetM))
        .slice(0, this.#maxBuildings);
    }
    buildings = [...buildings].sort((a, b) => a.alongM - b.alongM);
    let ground = this.stretches(this.#ground);
    let water = this.stretches(this.#water);
    if (ground.length + water.length > MAX_SCENERY_STRETCHES) {
      truncated = true;
      const keep = (l: SceneryStretch<string>[], n: number) =>
        [...l]
          .sort((a, b) => b.toM - b.fromM - (a.toM - a.fromM))
          .slice(0, n)
          .sort((a, b) => a.fromM - b.fromM);
      water = keep(water, Math.min(water.length, MAX_SCENERY_STRETCHES / 4)) as typeof water;
      ground = keep(ground, MAX_SCENERY_STRETCHES - water.length) as typeof ground;
    }
    const structures = this.#structures();
    const junctions = this.#features.junctions ? this.#junctions(structures) : null;
    const model: SceneryModel = {
      routeId: this.#track.id,
      totalDistanceM: this.totalM,
      loop: this.#track.loop,
      fetchedAt,
      corridorM: this.#corridor,
      attribution: OSM_ATTRIBUTION,
      buildings,
      ground,
      water,
      places: this.#signs(buildings, missing),
      structures,
      junctions,
      roadFeatures: this.#roadFeatures(structures, junctions ?? []),
      missing,
      details: null,
      truncated,
    };
    return boundScenery(model);
  }
}

/** On the route's own bridge or in its tunnel, what is mapped nearby is above or below. */
const onStructure = (structures: readonly SceneryStructure[], alongM: number): boolean =>
  structures.some((s) => alongM > s.fromM + 3 && alongM < s.toM - 3);

/** One-shot: builds the model from all elements at once. */
export function buildScenery(
  track: RouteTrack,
  elements: readonly OsmElement[],
  fetchedAt = 0,
  options: SceneryBuildOptions = {},
): { model: SceneryModel; text: string } {
  const b = new SceneryBuilder(track, options);
  b.add(elements);
  return b.finish(fetchedAt);
}
