/**
 * Talking to an Overpass API server (the read-only query service for OpenStreetMap data):
 * which boxes along a route to ask for, the query text, and reading the JSON answer
 * (https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL, output format "json" with
 * `out geom`). Pure; the request itself is made by the host (sceneryFetch.ts).
 *
 * Only a corridor along the route is asked for: the route is cut into chunks of a few
 * kilometres, each covered by one bounding box padded by the corridor width. Stretches that
 * an earlier part of the route already covers (the way back of an out-and-back, the end of a
 * loop) are not asked for twice.
 */
import { project, unproject, type Projection } from './geo';
import { ROAD_CLASSES, SCENERY_CORRIDOR_M } from './scenery';
import type { RouteTrack } from './types';

/** The public main instance (fair-use policy: https://dev.overpass-api.de/overpass-doc/en/preface/commons.html). */
export const DEFAULT_OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
/**
 * Other public instances with worldwide data that are asked, in this order, while the first one
 * is busy (docs/adr/0019-robust-surroundings-import.md). Exactly these addresses: the main
 * process and the page pick a server from `overpassServers` by its place in the list, never by
 * an address handed to them.
 */
export const OVERPASS_FALLBACK_URLS: readonly string[] = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/**
 * The servers to ask, first choice first. Fallbacks only join a public instance from the list
 * above: a server the rider set up (or trusts) themselves stays the only one that ever learns
 * the route.
 */
export function overpassServers(configured: string, useFallbacks: boolean): string[] {
  const known = [DEFAULT_OVERPASS_URL, ...OVERPASS_FALLBACK_URLS];
  if (!useFallbacks || !known.includes(configured)) return [configured];
  return [configured, ...known.filter((u) => u !== configured)];
}

/** "overpass-api.de": how a server is named to the rider. */
export const serverHost = (url: string): string =>
  /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase() ?? 'map server';

/** Sent as User-Agent where the host can set it: names the app, nothing about the rider. */
export const OVERPASS_USER_AGENT = 'Freilauf (open-source indoor cycling app)';
/**
 * Server-side limits asked for per query. The server admits queries by what they declare, so
 * modest limits get in where the defaults (180 s, 512 MB) are turned away.
 */
export const OVERPASS_TIMEOUT_S = 60;
export const OVERPASS_MAXSIZE_BYTES = 128 * 1024 * 1024;
/** Place nodes are looked for this much further out than the corridor (town signs). */
export const PLACE_SEARCH_M = 1_500;

export interface Bbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface SceneryChunk {
  index: number;
  /** Route distance the chunk covers (first and last sample in it). */
  fromM: number;
  toM: number;
  /** Box for the features (corridor + margin). */
  bbox: Bbox;
  /** Larger box for place names. */
  placeBbox: Bbox;
}

export interface ChunkOptions {
  corridorM?: number;
  /** Largest box area (km²) and route length (m) per chunk. */
  maxAreaKm2?: number;
  maxLengthM?: number;
}

/** Route samples within this of an earlier part of the route count as covered by it. */
const COVERED_M = 25;
/**
 * Extra margin around the corridor. Small: a box query returns every way with any part inside,
 * so footprints reaching out need none.
 */
const MARGIN_M = 10;
/** A chunk shorter than this is not split any further. */
const MIN_SPLIT_M = 500;

/** What to import besides buildings, land cover and water (both on by default). */
export interface SceneryFeatures {
  /** Junctions, traffic lights, crossings, level crossings, roundabouts. */
  junctions: boolean;
  /** Place names at the entry and exit of settlements. */
  townSigns: boolean;
}
export const DEFAULT_SCENERY_FEATURES: SceneryFeatures = { junctions: true, townSigns: true };

/** Local x/y (m) of every sample, projected around the first one. */
export function routeXY(track: RouteTrack): { proj: Projection; x: Float64Array; y: Float64Array } {
  const proj = { lat0: track.lat[0]!, lon0: track.lon[0]! };
  const x = new Float64Array(track.count);
  const y = new Float64Array(track.count);
  for (let i = 0; i < track.count; i++) {
    const p = project(proj, track.lat[i]!, track.lon[i]!);
    x[i] = p.x;
    y[i] = p.y;
  }
  return { proj, x, y };
}

/**
 * Which samples an earlier part of the route already covers: within COVERED_M of a sample at
 * least three corridor widths earlier along the route.
 */
export function coveredSamples(
  track: RouteTrack,
  x: Float64Array,
  y: Float64Array,
  corridorM = SCENERY_CORRIDOR_M,
): Uint8Array {
  const n = track.count;
  const out = new Uint8Array(n);
  const cell = 50;
  const grid = new Map<string, number[]>();
  const key = (cx: number, cy: number): string => `${cx},${cy}`;
  const lag = Math.max(1, Math.ceil((3 * corridorM) / track.stepM));
  for (let i = 0; i < n; i++) {
    // Make samples old enough searchable.
    const j = i - lag;
    if (j >= 0) {
      const k = key(Math.floor(x[j]! / cell), Math.floor(y[j]! / cell));
      let list = grid.get(k);
      if (!list) grid.set(k, (list = []));
      list.push(j);
    }
    const cx = Math.floor(x[i]! / cell);
    const cy = Math.floor(y[i]! / cell);
    search: for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const j2 of grid.get(key(gx, gy)) ?? []) {
          if (Math.hypot(x[j2]! - x[i]!, y[j2]! - y[i]!) <= COVERED_M) {
            out[i] = 1;
            break search;
          }
        }
      }
    }
  }
  return out;
}

function toBbox(proj: Projection, x0: number, y0: number, x1: number, y1: number): Bbox {
  const sw = unproject(proj, x0, y0);
  const ne = unproject(proj, x1, y1);
  const r = (v: number): number => Math.round(v * 1e6) / 1e6;
  return { south: r(sw.lat), west: r(sw.lon), north: r(ne.lat), east: r(ne.lon) };
}

export interface SceneryPlan {
  /** The boxes to ask for, in route order. */
  chunks: SceneryChunk[];
  /** The two halves of a chunk that was too much for the server, or null when it is short. */
  split(chunk: SceneryChunk): [SceneryChunk, SceneryChunk] | null;
}

/** The boxes to ask for, in route order. */
export const sceneryChunks = (track: RouteTrack, options: ChunkOptions = {}): SceneryChunk[] =>
  planScenery(track, options).chunks;

export function planScenery(track: RouteTrack, options: ChunkOptions = {}): SceneryPlan {
  const corridor = options.corridorM ?? SCENERY_CORRIDOR_M;
  const maxArea = (options.maxAreaKm2 ?? 2) * 1e6;
  const maxLength = options.maxLengthM ?? 3_000;
  const pad = corridor + MARGIN_M;
  const { proj, x, y } = routeXY(track);
  const covered = coveredSamples(track, x, y, corridor);
  interface Box {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    from: number;
    to: number;
  }
  const chunkOf = (box: Box, index: number): SceneryChunk => ({
    index,
    fromM: box.from,
    toM: box.to,
    bbox: toBbox(proj, box.x0, box.y0, box.x1, box.y1),
    placeBbox: toBbox(
      proj,
      box.x0 - PLACE_SEARCH_M,
      box.y0 - PLACE_SEARCH_M,
      box.x1 + PLACE_SEARCH_M,
      box.y1 + PLACE_SEARCH_M,
    ),
  });
  /** `open` grown to take in sample i (or a new box around it). */
  const grow = (open: Box | null, i: number): Box => {
    const at = i * track.stepM;
    return {
      x0: Math.min(open?.x0 ?? Infinity, x[i]! - pad),
      y0: Math.min(open?.y0 ?? Infinity, y[i]! - pad),
      x1: Math.max(open?.x1 ?? -Infinity, x[i]! + pad),
      y1: Math.max(open?.y1 ?? -Infinity, y[i]! + pad),
      from: open?.from ?? at,
      to: at,
    };
  };
  const chunks: SceneryChunk[] = [];
  let box: Box | null = null;
  for (let i = 0; i < track.count; i++) {
    if (covered[i]) continue;
    const next: Box = grow(box, i);
    if (
      box &&
      ((next.x1 - next.x0) * (next.y1 - next.y0) > maxArea || next.to - next.from > maxLength)
    ) {
      chunks.push(chunkOf(box, chunks.length));
      box = grow(null, i);
    } else box = next;
  }
  if (box) chunks.push(chunkOf(box, chunks.length));

  const split = (chunk: SceneryChunk): [SceneryChunk, SceneryChunk] | null => {
    if (chunk.toM - chunk.fromM < MIN_SPLIT_M) return null;
    const mid = (chunk.fromM + chunk.toM) / 2;
    const i0 = Math.round(chunk.fromM / track.stepM);
    const i1 = Math.round(chunk.toM / track.stepM);
    let a: Box | null = null;
    let b: Box | null = null;
    for (let i = i0; i <= i1; i++) {
      if (covered[i]) continue;
      if (i * track.stepM <= mid) a = grow(a, i);
      else b = grow(b, i);
    }
    return a && b ? [chunkOf(a, chunk.index), chunkOf(b, chunk.index)] : null;
  };
  return { chunks, split };
}

/** Stretches of the route (m) that lie in none of the boxes: nothing is known there. */
export function uncoveredStretches(
  track: RouteTrack,
  boxes: readonly Bbox[],
): { fromM: number; toM: number }[] {
  const out: { fromM: number; toM: number }[] = [];
  let open: { fromM: number; toM: number } | null = null;
  for (let i = 0; i < track.count; i++) {
    const lat = track.lat[i]!;
    const lon = track.lon[i]!;
    const at = Math.round(i * track.stepM);
    if (boxes.some((b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east)) {
      open = null;
    } else if (open) open.toM = at;
    else out.push((open = { fromM: at, toM: at }));
  }
  return out.filter((r) => r.toM > r.fromM);
}

export const bboxText = (b: Bbox): string => `${b.south},${b.west},${b.north},${b.east}`;

/** Land cover and water tags asked for (and understood by sceneryBuild.ts). */
export const LANDUSE_VALUES = [
  'forest',
  'meadow',
  'farmland',
  'grass',
  'residential',
  'orchard',
  'vineyard',
  'village_green',
  'allotments',
] as const;
export const NATURAL_VALUES = ['wood', 'water', 'grassland', 'heath', 'scrub'] as const;
export const WATERWAY_VALUES = ['riverbank', 'river', 'stream', 'canal'] as const;
export const PLACE_VALUES = ['city', 'town', 'village', 'hamlet'] as const;
/** Ways without a junction of their own that a bike route may run on. */
export const PATH_VALUES = ['cycleway', 'path', 'track', 'pedestrian'] as const;

export const alt = (values: readonly string[]): string => `^(${values.join('|')})$`;

/** Overpass QL for one chunk. */
export function overpassQuery(
  chunk: SceneryChunk,
  timeoutS = OVERPASS_TIMEOUT_S,
  features: SceneryFeatures = DEFAULT_SCENERY_FEATURES,
): string {
  const b = bboxText(chunk.bbox);
  const landuse = alt(LANDUSE_VALUES);
  const natural = alt(NATURAL_VALUES);
  const nodes: string[] = [];
  if (features.townSigns) {
    nodes.push(
      `  node["place"~"${alt(PLACE_VALUES)}"]["name"](${bboxText(chunk.placeBbox)});`,
      `  node["traffic_sign"~"city_limit|DE:31[01]"](${b});`,
    );
  }
  if (features.junctions) {
    nodes.push(
      `  node["highway"~"^(traffic_signals|crossing)$"](${b});`,
      `  node["railway"="level_crossing"](${b});`,
    );
  }
  return [
    `[out:json][timeout:${Math.round(timeoutS)}][maxsize:${OVERPASS_MAXSIZE_BYTES}];`,
    '(',
    `  way["building"](${b});`,
    `  way["landuse"~"${landuse}"](${b});`,
    `  relation["type"="multipolygon"]["landuse"~"${landuse}"](${b});`,
    `  way["natural"~"${natural}"](${b});`,
    `  relation["type"="multipolygon"]["natural"~"${natural}"](${b});`,
    `  way["waterway"~"${alt(WATERWAY_VALUES)}"](${b});`,
    `  relation["type"="multipolygon"]["waterway"="riverbank"](${b});`,
    `  way["highway"]["bridge"~"^(yes|viaduct)$"](${b});`,
    `  way["highway"]["tunnel"~"^(yes|building_passage)$"](${b});`,
    ...(features.junctions
      ? [
          `  way["highway"~"^(${ROAD_CLASSES.join('|')})(_link)?$"](${b});`,
          // What the route may follow instead of the road beside it (traffic lights, sceneryBuild).
          `  way["highway"~"${alt(PATH_VALUES)}"](${b});`,
          `  way["highway"="footway"]["bicycle"~"^(yes|designated)$"](${b});`,
          `  way["highway"="service"][!"service"](${b});`,
        ]
      : []),
    ');',
    'out geom qt;',
    ...(nodes.length > 0 ? ['(', ...nodes, ');', 'out qt;'] : []),
  ].join('\n');
}

/** The form body Overpass expects for a POST. */
export const overpassBody = (query: string): string => `data=${encodeURIComponent(query)}`;

// ───────────── the answer ─────────────

export interface LatLon {
  lat: number;
  lon: number;
}

export type OsmTags = Record<string, string>;

export type OsmElement =
  | { type: 'node'; id: number; lat: number; lon: number; tags: OsmTags }
  | { type: 'way'; id: number; tags: OsmTags; geometry: LatLon[] }
  | {
      type: 'relation';
      id: number;
      tags: OsmTags;
      members: { type: string; role: string; geometry: LatLon[] }[];
    };

export type OverpassParseResult =
  | { ok: true; elements: OsmElement[] }
  /**
   * `retry`: worth another try later or elsewhere. `heavy`: this query was too much for the
   * server (out of time or memory), so a smaller one should be asked instead.
   */
  | { ok: false; error: string; retry: boolean; heavy: boolean };

/** Node coordinates kept per way at most (longer geometry is rare and only costs time). */
const MAX_WAY_NODES = 20_000;

function readTags(v: unknown): OsmTags {
  const out: OsmTags = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' && k.length <= 64) out[k] = val.slice(0, 200);
  }
  return out;
}

function readGeometry(v: unknown): LatLon[] | null {
  if (!Array.isArray(v)) return null;
  const out: LatLon[] = [];
  for (const p of v.slice(0, MAX_WAY_NODES)) {
    if (typeof p !== 'object' || p === null) continue; // "null" for nodes outside a clip
    const { lat, lon } = p as { lat?: unknown; lon?: unknown };
    if (
      typeof lat === 'number' &&
      typeof lon === 'number' &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180
    )
      out.push({ lat, lon });
  }
  return out;
}

/** Reads an Overpass JSON answer; unknown or malformed elements are skipped. Never throws. */
export function parseOverpassJson(text: string): OverpassParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    const busy = /rate_limited|too many requests|timeout|too busy|out of memory/i.test(
      text.slice(0, 2000),
    );
    return { ok: false, error: 'The answer was not OSM data.', retry: busy, heavy: false };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, error: 'The answer was not OSM data.', retry: false, heavy: false };
  const r = raw as { elements?: unknown; remark?: unknown };
  // On a timeout or memory limit the server still answers 200, with a "remark".
  if (typeof r.remark === 'string' && /runtime (error|remark)/i.test(r.remark)) {
    // The dispatcher turning a query away is load, not the query's own weight.
    const busy = /too busy|dispatcher|rate_limited/i.test(r.remark);
    return {
      ok: false,
      error: busy
        ? 'The map server is busy.'
        : `The map server could not finish the query (${r.remark.slice(0, 120)}).`,
      retry: true,
      heavy: !busy && /timed out|out of memory/i.test(r.remark),
    };
  }
  if (!Array.isArray(r.elements))
    return { ok: false, error: 'The answer was not OSM data.', retry: false, heavy: false };
  return { ok: true, elements: readElements(r.elements) };
}

function readElements(list: readonly unknown[]): OsmElement[] {
  const elements: OsmElement[] = [];
  /**
   * Asked for with `out center`, a way or relation is a point. It becomes a node whose number no
   * real one has: negative, odd for a way and even for a relation.
   */
  const pushCentre = (id: number, kind: -1 | -2, at: unknown, tags: OsmTags): void => {
    const [p] = readGeometry([at]) ?? [];
    if (p) elements.push({ type: 'node', id: -2 * id + (kind === -1 ? 1 : 0), ...p, tags });
  };
  for (const e of list) {
    if (typeof e !== 'object' || e === null) continue;
    const o = e as Record<string, unknown>;
    if (typeof o.id !== 'number' || !Number.isFinite(o.id)) continue;
    const tags = readTags(o.tags);
    if (o.type === 'node') {
      if (typeof o.lat !== 'number' || typeof o.lon !== 'number') continue;
      elements.push({ type: 'node', id: o.id, lat: o.lat, lon: o.lon, tags });
    } else if (o.type === 'way') {
      const geometry = readGeometry(o.geometry);
      if (!geometry && o.center) pushCentre(o.id, -1, o.center, tags);
      if (!geometry || geometry.length < 2) continue;
      elements.push({ type: 'way', id: o.id, tags, geometry });
    } else if (o.type === 'relation') {
      if (o.center) pushCentre(o.id, -2, o.center, tags);
      if (!Array.isArray(o.members)) continue;
      const members: { type: string; role: string; geometry: LatLon[] }[] = [];
      for (const m of o.members as unknown[]) {
        if (typeof m !== 'object' || m === null) continue;
        const mm = m as Record<string, unknown>;
        if (mm.type !== 'way') continue;
        const geometry = readGeometry(mm.geometry);
        if (!geometry || geometry.length < 2) continue;
        members.push({
          type: 'way',
          role: typeof mm.role === 'string' ? mm.role : '',
          geometry,
        });
      }
      if (members.length > 0) elements.push({ type: 'relation', id: o.id, tags, members });
    }
  }
  return elements;
}

// ───────────── parts: answers kept until the import is complete ─────────────

export const SCENERY_PART_FORMAT = 'freilauf-scenery-part';
/** Part names double as file names. */
export const PART_KEY = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** Largest stored part (characters); a slimmed answer is far below that. */
export const MAX_PART_CHARS = 32 * 1024 * 1024;
/** Parts older than this are fetched again instead of being mixed with newer data. */
export const PART_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** The usable content of one answer, kept until every chunk of the route is there. */
export interface SceneryPart {
  routeId: string;
  /** Names the query it answers (sceneryLayers.ts). */
  key: string;
  fetchedAt: number;
  bbox: Bbox;
  features: SceneryFeatures;
  elements: OsmElement[];
}

/** Tags sceneryBuild.ts reads; everything else in an answer is dropped before it is stored. */
const KEPT_TAGS = new Set([
  'access',
  'amenity',
  'barrier',
  'bicycle',
  'bridge',
  'building',
  'building:levels',
  'city_limit',
  'crossing',
  'crossing:signals',
  'ele',
  'height',
  'highway',
  'historic',
  'junction',
  'landuse',
  'layer',
  'leaf_type',
  'lit',
  'man_made',
  'motor_vehicle',
  'name',
  'natural',
  'oneway',
  'place',
  'railway',
  'ref',
  'religion',
  'ruins',
  'station',
  'tourism',
  'tower:type',
  'traffic_sign',
  'traffic_signals:direction',
  'tunnel',
  'type',
  'water',
  'waterway',
  'width',
]);

const e7 = (v: number): number => Math.round(v * 1e7);

/** Coordinates as integers (1e-7°, OSM's own precision), each the difference to the last. */
function packLine(g: readonly LatLon[]): number[] {
  const out: number[] = [];
  let a = 0;
  let b = 0;
  for (const p of g) {
    const lat = e7(p.lat);
    const lon = e7(p.lon);
    out.push(lat - a, lon - b);
    a = lat;
    b = lon;
  }
  return out;
}

function unpackLine(v: unknown): { lat: number; lon: number }[] | null {
  if (!Array.isArray(v) || v.length % 2 !== 0) return null;
  const out: { lat: number; lon: number }[] = [];
  let a = 0;
  let b = 0;
  for (let i = 0; i < v.length; i += 2) {
    a += Number(v[i]);
    b += Number(v[i + 1]);
    if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
    out.push({ lat: a / 1e7, lon: b / 1e7 });
  }
  return out;
}

function slimTags(tags: OsmTags): OsmTags {
  const out: OsmTags = {};
  const house = tags.building && !(tags.amenity || tags.historic || tags.man_made || tags.tourism);
  for (const [k, v] of Object.entries(tags)) {
    // Names matter on roads, places and sights only.
    if (KEPT_TAGS.has(k) && !((k === 'name' || k === 'ref') && house)) out[k] = v;
  }
  return out;
}

export function encodePart(p: SceneryPart): string {
  return JSON.stringify({
    format: SCENERY_PART_FORMAT,
    version: 1,
    routeId: p.routeId,
    key: p.key,
    fetchedAt: Math.round(p.fetchedAt),
    bbox: [p.bbox.south, p.bbox.west, p.bbox.north, p.bbox.east],
    features: p.features,
    elements: p.elements.map((e) => {
      const base = { type: e.type, id: e.id, tags: slimTags(e.tags) };
      if (e.type === 'node') return { ...base, lat: e.lat, lon: e.lon };
      if (e.type === 'way') return { ...base, g: packLine(e.geometry) };
      return {
        ...base,
        members: e.members.map((m) => ({ type: m.type, role: m.role, g: packLine(m.geometry) })),
      };
    }),
  });
}

/** Reads a stored part; null when it is not one (never throws). */
export function decodePart(text: unknown): SceneryPart | null {
  if (typeof text !== 'string' || text.length > MAX_PART_CHARS) return null;
  try {
    const r = JSON.parse(text) as Record<string, unknown>;
    if (r.format !== SCENERY_PART_FORMAT || r.version !== 1) return null;
    if (typeof r.routeId !== 'string' || typeof r.key !== 'string') return null;
    if (typeof r.fetchedAt !== 'number' || !Array.isArray(r.elements)) return null;
    const box = r.bbox as unknown[];
    if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => Number.isFinite(v)))
      return null;
    const [south, west, north, east] = box as [number, number, number, number];
    const f = (r.features ?? {}) as Record<string, unknown>;
    const line = (o: Record<string, unknown>): Record<string, unknown> => ({
      ...o,
      geometry: unpackLine(o.g),
    });
    const raw = (r.elements as Record<string, unknown>[]).map((e) =>
      Array.isArray(e.members)
        ? { ...e, members: (e.members as Record<string, unknown>[]).map(line) }
        : 'g' in e
          ? line(e)
          : e,
    );
    return {
      routeId: r.routeId,
      key: r.key,
      fetchedAt: r.fetchedAt,
      bbox: { south, west, north, east },
      features: { junctions: f.junctions !== false, townSigns: f.townSigns !== false },
      elements: readElements(raw),
    };
  } catch {
    return null;
  }
}
