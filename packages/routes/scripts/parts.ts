/**
 * The list of built-in real-road routes: every `*.json` in `src/catalogue/parts`, each an array
 * of routes, so that people working side by side each have a file of their own.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SmoothingOptions } from '../src/build';
import { CATALOGUE_KINDS, type CatalogueKind } from '../src/catalogue/types';
import type { LatLon } from './graph';

export interface Source {
  /** `builtin-…`, unique across all parts; also the name of the data file. */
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
  /** Place in the list: lower comes first; routes without one follow (see readParts). */
  rank?: number;
  /** How far the roads around a leg are read (km beyond its box); default 3 + 15 % of the leg. */
  marginKm?: number;
  smoothing?: Partial<SmoothingOptions>;
  /**
   * Set when a public road on the way is mapped as closed to everybody for a known, passing
   * reason (a pass in winter); says which. Without it a closed road is never used.
   */
  closure?: string;
  /** Set when the real road is steeper than 14 % over a kilometre; says what is known of it. */
  steep?: string;
  /** Published figures the result is checked against; `sure` false = only an estimate. */
  reference?: { distanceKm?: number; ascentM?: number; sure: boolean; note: string };
  /** An idea that goes with the route, shown with it ("Six times up is …"). */
  challenge?: string;
}

/** What is wrong with an entry, or null. */
function fault(s: Partial<Source> | null): string | null {
  if (!/^builtin-[a-z0-9-]{1,48}$/.test(s?.id ?? '')) {
    return 'the id must be "builtin-" and up to 48 of a-z, 0-9 and "-"';
  }
  for (const key of ['name', 'region', 'country', 'description'] as const) {
    if (typeof s![key] !== 'string' || !s![key]) return `"${key}" is missing`;
  }
  if (!s!.kinds?.length || !s!.kinds.every((k) => CATALOGUE_KINDS.includes(k))) {
    return `"kinds" must be some of ${CATALOGUE_KINDS.join(', ')}`;
  }
  const isPoint = (p: unknown): boolean =>
    Array.isArray(p) && p.length === 2 && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;
  if (!Array.isArray(s!.waypoints) || s!.waypoints.length < 2 || !s!.waypoints.every(isPoint)) {
    return '"waypoints" must be two or more [lat, lon]';
  }
  if (s!.rank !== undefined && !Number.isFinite(s!.rank)) return '"rank" must be a number';
  return null;
}

/**
 * All routes in the order they are listed: by `rank` (none = last), then by the name of the part
 * file, then as written in it. Throws when an id or a name is used twice.
 */
export async function readParts(dir: string): Promise<Source[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const all: Source[] = [];
  const usedIn = new Map<string, string>();
  for (const file of files) {
    let part: unknown;
    try {
      part = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
    } catch (e) {
      throw new Error(`${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Array.isArray(part)) throw new Error(`${file}: must be an array of routes`);
    for (const [i, source] of (part as Source[]).entries()) {
      const wrong = fault(source);
      if (wrong) throw new Error(`${file}, route ${i + 1} (${source?.id ?? 'no id'}): ${wrong}`);
      for (const key of ['id', 'name'] as const) {
        const other = usedIn.get(source[key]);
        if (other) throw new Error(`The ${key} "${source[key]}" is used twice: ${other}, ${file}`);
        usedIn.set(source[key], file);
      }
      all.push(source);
    }
  }
  const rank = (s: Source): number => s.rank ?? Number.MAX_VALUE;
  return all.sort((a, b) => rank(a) - rank(b)); // stable: otherwise as read
}
