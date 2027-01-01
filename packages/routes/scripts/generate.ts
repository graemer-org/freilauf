/**
 * Builds the built-in real-road routes from `src/catalogue/catalogue.json`: roads from Overture
 * Maps, height from public terrain tiles (docs/built-in-routes.md). Run by developers, never by
 * the app; the results in `src/catalogue/data` are committed.
 *
 *   pnpm --filter @freilauf/routes generate [--cache <dir>] [--index-only] [id …]
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildRoute, type SmoothingOptions } from '../src/build';
import type { CatalogueItem, CatalogueKind } from '../src/catalogue/types';
import { decodeRoute, encodeRoute } from '../src/codec';
import { haversineM } from '../src/geo';
import type { RawPoint } from '../src/gpx';
import { outline, profile } from '../src/query';
import type { RouteTrack } from '../src/types';
import { Terrain } from './elevation';
import { Graph, type LatLon, type Path } from './graph';
import { pool, Roads, type Box, type Segment } from './overture';
import { roadProfile, type GroundSample } from './roadProfile';

interface Source {
  id: string;
  name: string;
  region: string;
  country: string;
  kinds: CatalogueKind[];
  description: string;
  /** Start, any number of via points, end: [lat, lon]. Legs are routed one by one. */
  waypoints: LatLon[];
  /** Back to the first waypoint at the end. */
  loop?: boolean;
  /** How far the roads around a leg are read (km beyond its box); default 3 + 15 % of the leg. */
  marginKm?: number;
  smoothing?: Partial<SmoothingOptions>;
  /**
   * Set when a public road on the way is mapped as closed to everybody for a known, passing
   * reason (a pass in winter); says which. Without it a closed road is never used.
   */
  closure?: string;
  /** Published figures the result is checked against; `sure` false = only an estimate. */
  reference?: { distanceKm?: number; ascentM?: number; sure: boolean; note: string };
  /** An idea that goes with the route, shown with it ("Six times up is …"). */
  challenge?: string;
}
interface CatalogueFile {
  release: string;
  terrainZoom: number;
  routes: Source[];
}

const DIR = path.resolve(import.meta.dirname, '../src/catalogue');
const SAMPLE_M = 10;
/** Half the distance over which the slope of the terrain is measured. */
const SLOPE_M = 25;
/** Widened by this on both sides, since a tunnel mouth or bridge head is off the ground too. */
const STRUCTURE_MARGIN_M = 20;

const km = (m: number): string => (m / 1000).toFixed(1);

function legBox([a, b]: [LatLon, LatLon], marginKm?: number): Box {
  const margin = (marginKm ?? 3 + 0.15 * (haversineM(...a, ...b) / 1000)) / 111;
  const lon = margin / Math.cos((a[0] * Math.PI) / 180);
  return [
    Math.min(a[1], b[1]) - lon,
    Math.min(a[0], b[0]) - margin,
    Math.max(a[1], b[1]) + lon,
    Math.max(a[0], b[0]) + margin,
  ];
}

async function routeLeg(roads: Roads, leg: [LatLon, LatLon], source: Source): Promise<Path> {
  const segments = await roads.segments([legBox(leg, source.marginKm)]);
  const attempt = (ignoreAccess: boolean): { found: Path | null; off: number[] } => {
    const graph = new Graph(segments, {
      ignoreAccess,
      ignoreClosures: source.closure !== undefined,
    });
    const off = leg.map((p, i) => graph.snap(p, `waypoint-${i}`).offM);
    return { found: graph.route('waypoint-0', 'waypoint-1'), off };
  };
  const { found, off } = attempt(false);
  off.forEach((m, i) => {
    if (m > 60) console.warn(`  ! waypoint ${leg[i]!.join(', ')} is ${Math.round(m)} m off a road`);
  });
  if (found) return found;
  const closed = attempt(true).found;
  throw new Error(
    closed
      ? `No way open to bicycles between ${leg.join(' and ')}; closed: ${closedOn(segments, closed)}`
      : `No way at all between ${leg.join(' and ')} (more via points, or a larger marginKm?)`,
  );
}

const closedOn = (segments: readonly Segment[], p: Path): string =>
  Graph.closedStretches(segments, p).slice(0, 12).join('; ');

/** Evenly spaced points along the way with the road's height (roadProfile.ts). */
async function withElevation(points: Path['points'], terrain: Terrain): Promise<RawPoint[]> {
  const line: { lat: number; lon: number; at: number; structure: boolean }[] = [];
  for (const p of points) {
    const a = line.at(-1);
    const d = a ? haversineM(a.lat, a.lon, p.lat, p.lon) : 0;
    if (!a || d > 0.01) line.push({ ...p, at: (a?.at ?? 0) + d });
  }
  const total = line.at(-1)!.at;
  const n = Math.round(total / SAMPLE_M);
  const step = total / n;
  const out: { lat: number; lon: number; structure: boolean }[] = [];
  for (let i = 0, j = 1; i <= n; i++) {
    while (j < line.length - 1 && line[j]!.at < i * step) j++;
    const [a, b] = [line[j - 1]!, line[j]!];
    const t = Math.max(0, Math.min(1, (i * step - a.at) / (b.at - a.at)));
    out.push({
      lat: a.lat + (b.lat - a.lat) * t,
      lon: a.lon + (b.lon - a.lon) * t,
      structure: b.structure,
    });
  }
  const samples: GroundSample[] = await pool(out, 64, async ({ lat, lon }) => {
    const dLat = SLOPE_M / 111_000;
    const dLon = dLat / Math.cos((lat * Math.PI) / 180);
    const [ele, north, south, east, west] = await Promise.all([
      terrain.at(lat, lon),
      terrain.at(lat + dLat, lon),
      terrain.at(lat - dLat, lon),
      terrain.at(lat, lon + dLon),
      terrain.at(lat, lon - dLon),
    ]);
    const slope = Math.hypot(north - south, east - west) / (2 * SLOPE_M);
    return { ele, slope, ground: true };
  });
  const margin = Math.ceil(STRUCTURE_MARGIN_M / step);
  for (const [i, p] of out.entries()) {
    if (!p.structure) continue;
    for (let k = Math.max(0, i - margin); k <= Math.min(n, i + margin); k++) {
      samples[k]!.ground = false;
    }
  }
  const ele = roadProfile(samples, step);
  return out.map(({ lat, lon }, i) => ({ lat, lon, ele: ele[i]! }));
}

async function build(source: Source, roads: Roads, terrain: Terrain): Promise<RouteTrack> {
  const stops = source.loop ? [...source.waypoints, source.waypoints[0]!] : source.waypoints;
  const legs: Path[] = [];
  for (let i = 1; i < stops.length; i++) {
    legs.push(await routeLeg(roads, [stops[i - 1]!, stops[i]!], source));
  }
  const names: { name: string; lengthM: number }[] = [];
  for (const r of legs.flatMap((l) => l.roads)) {
    if (names.at(-1)?.name === r.name) names.at(-1)!.lengthM += r.lengthM;
    else names.push({ ...r });
  }
  console.log(`  roads: ${names.map((r) => `${r.name} ${km(r.lengthM)}`).join(' → ')}`);
  const unpaved = legs.reduce((n, l) => n + l.unpavedM, 0);
  if (unpaved > 0) console.warn(`  ! ${km(unpaved)} km unpaved (or a track of unknown surface)`);
  const points = await withElevation(
    legs.flatMap((l) => l.points),
    terrain,
  );
  const track = buildRoute(
    { name: source.name, points, hasElevation: true },
    {
      id: source.id,
      name: source.name,
      description: source.description,
      smoothing: source.smoothing,
    },
  );
  const lost = points.at(-1)!.ele - track.elevationM.at(-1)!;
  if (!track.loop && Math.abs(lost) > 15) {
    throw new Error(`Steeper than any road (${Math.round(lost)} m of height cut off): wrong way?`);
  }
  for (const at of uTurns(track))
    console.warn(`  ! turns round at ${at}: a waypoint beside the way?`);
  return track;
}

/** Where the way doubles back on itself (a waypoint on a side street), as positions. */
function uTurns({ lat, lon, loop, count }: RouteTrack): string[] {
  const reach = 3; // samples
  const n = loop ? count - 1 : count;
  const out: string[] = [];
  for (let i = loop ? 0 : reach; i < (loop ? n : n - reach); i++) {
    const [a, b] = [(i - reach + n) % n, (i + reach) % n];
    if (haversineM(lat[a]!, lon[a]!, lat[b]!, lon[b]!) < 6) {
      out.push(`${lat[i]!.toFixed(4)}, ${lon[i]!.toFixed(4)}`);
    }
  }
  return out;
}

const round = (v: number, step: number): number => Math.round(v / step) * step;

function indexItem(source: Source, track: RouteTrack): CatalogueItem {
  const { id, name, region, country, kinds, description, challenge } = source;
  return {
    id,
    name,
    region,
    country,
    kinds,
    description,
    ...(challenge ? { challenge } : {}),
    totalDistanceM: Math.round(track.totalDistanceM * 10) / 10,
    ascentM: Math.round(track.ascentM),
    descentM: Math.round(track.descentM),
    loop: track.loop,
    profile: profile(track, 120).map((e) => Math.round(e)),
    outline: outline(track, 90).map(([x, y]) => [round(x, 5), round(y, 5)]),
  };
}

function report(source: Source, track: RouteTrack, bytes: number): void {
  const steepest = (spanM: number): string => {
    const span = Math.max(1, Math.round(spanM / track.stepM));
    let max = 0;
    for (let i = span; i < track.count; i++) {
      const rise = track.elevationM[i]! - track.elevationM[i - span]!;
      max = Math.max(max, (100 * rise) / (span * track.stepM));
    }
    return max.toFixed(1);
  };
  const against = (v: number, ref: number | undefined, unit: string): string =>
    ref === undefined ? '' : ` (${ref} ${unit}: ${(100 * (v / ref - 1)).toFixed(1)} %)`;
  const r = source.reference;
  console.log(
    `  ${km(track.totalDistanceM)} km${against(track.totalDistanceM / 1000, r?.distanceKm, 'km')}, ` +
      `up ${Math.round(track.ascentM)} m${against(track.ascentM, r?.ascentM, 'm')}, ` +
      `down ${Math.round(track.descentM)} m, from ${Math.round(track.elevationM[0]!)} m ` +
      `to ${Math.round(track.elevationM.at(-1)!)} m (top ${Math.round(Math.max(...track.elevationM))} m), ` +
      `steepest ${steepest(10)} / ${steepest(500)} / ${steepest(1000)} % over 10 / 500 / 1000 m, ${track.loop ? 'loop, ' : ''}${bytes} bytes`,
  );
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { cache: { type: 'string' }, 'index-only': { type: 'boolean' } },
});
const cache = values.cache ?? path.join(tmpdir(), 'freilauf-route-data');
const catalogue = JSON.parse(
  await readFile(path.join(DIR, 'catalogue.json'), 'utf8'),
) as CatalogueFile;
const roads = new Roads(catalogue.release, cache);
const terrain = new Terrain(cache, catalogue.terrainZoom);
const dataDir = path.join(DIR, 'data');
await mkdir(dataDir, { recursive: true });

const unknown = positionals.filter((id) => !catalogue.routes.some((r) => r.id === id));
if (unknown.length > 0) throw new Error(`Not in the catalogue: ${unknown.join(', ')}`);
let failed = 0;
for (const source of catalogue.routes) {
  if (values['index-only'] || (positionals.length > 0 && !positionals.includes(source.id)))
    continue;
  const started = Date.now();
  console.log(source.name);
  try {
    const track = await build(source, roads, terrain);
    const text = encodeRoute(track);
    await writeFile(path.join(dataDir, `${source.id}.json`), `${text}\n`);
    report(source, track, text.length);
    console.log(`  ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (e) {
    failed++;
    console.error(`  ✗ ${e instanceof Error ? e.message : String(e)}`);
  }
}

// The index the app lists routes from, and the module that bundles the route files.
const items: CatalogueItem[] = [];
for (const source of catalogue.routes) {
  const text = await readFile(path.join(dataDir, `${source.id}.json`), 'utf8').catch(() => null);
  if (text === null) continue;
  const decoded = decodeRoute(text);
  if (!decoded.ok) throw new Error(`${source.id}: ${decoded.errors.join(' ')}`);
  items.push(indexItem(source, decoded.track));
}
for (const file of await readdir(dataDir)) {
  if (!items.some((i) => file === `${i.id}.json`)) await rm(path.join(dataDir, file));
}
await writeFile(
  path.join(DIR, 'index.json'),
  `[\n${items.map((i) => JSON.stringify(i)).join(',\n')}\n]\n`,
);
const constant = (id: string): string => id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
await writeFile(
  path.join(DIR, 'data.ts'),
  [
    '// Generated by scripts/generate.ts; do not edit.',
    ...items.map(
      (i) => `import ${constant(i.id)} from './data/${i.id}.json' with { type: 'json' };`,
    ),
    '',
    'export const CATALOGUE_DATA: Readonly<Record<string, unknown>> = {',
    ...items.map((i) => `  '${i.id}': ${constant(i.id)},`),
    '};',
    '',
  ].join('\n'),
);
console.log(`${items.length} routes in the index${failed ? `, ${failed} failed` : ''}`);
process.exitCode = failed ? 1 : 0;
