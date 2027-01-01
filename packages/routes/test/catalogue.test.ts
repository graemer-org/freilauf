import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CATALOGUE_KINDS,
  catalogueItems,
  decodeRoute,
  getCatalogueRoute,
  haversineM,
  loadCatalogueRoute,
} from '../src';
import { readParts } from '../scripts/parts';
import { roadProfile } from '../scripts/roadProfile';

const DATA = new URL('../src/catalogue/data/', import.meta.url);
const items = catalogueItems();

const sources = await readParts(fileURLToPath(new URL('../src/catalogue/parts', import.meta.url)));

/** Largest gradient (percent, either way) over a stretch. */
function steepest(elevationM: readonly number[], stepM: number, spanM: number): number {
  const span = Math.max(1, Math.round(spanM / stepM));
  let max = 0;
  for (let i = span; i < elevationM.length; i++) {
    max = Math.max(max, (100 * Math.abs(elevationM[i]! - elevationM[i - span]!)) / (span * stepM));
  }
  return max;
}

describe('the built-in route catalogue', () => {
  beforeAll(async () => {
    await Promise.all(items.map((i) => loadCatalogueRoute(i.id)));
  });

  it('lists every catalogue entry, and has a file for each', async () => {
    expect(items.map((i) => i.id)).toEqual(sources.map((s) => s.id));
    expect(readdirSync(DATA).sort()).toEqual(items.map((i) => `${i.id}.json`).sort());
    expect(new Set(items.map((i) => i.name)).size).toBe(items.length);
    for (const i of items) {
      // The form chalk messages and shared copies recognise (chalkRouteId in @freilauf/p2p).
      expect(i.id).toMatch(/^builtin-[a-z0-9-]{1,48}$/);
      expect(i.kinds.length).toBeGreaterThan(0);
      for (const k of i.kinds) expect(CATALOGUE_KINDS).toContain(k);
    }
    for (const id of ['builtin-nowhere', 'constructor']) {
      expect(getCatalogueRoute(id)).toBeNull();
      expect(await loadCatalogueRoute(id)).toBeNull();
    }
  });

  it('stays small', () => {
    const sizes = items.map((i) => statSync(new URL(`${i.id}.json`, DATA)).size);
    for (const bytes of sizes) expect(bytes).toBeLessThan(200_000);
    for (const [k, i] of items.entries()) {
      expect(sizes[k]! / (i.totalDistanceM / 1000)).toBeLessThan(700); // bytes per km
    }
  });

  it.each(items.map((i) => [i.id, i] as const))('%s is a rideable road', (id, item) => {
    const file = decodeRoute(readFileSync(new URL(`${id}.json`, DATA), 'utf8'));
    expect(file.ok).toBe(true);
    const track = getCatalogueRoute(id)!;
    expect(track.id).toBe(id);

    // The list says what the track is.
    expect(Math.abs(track.totalDistanceM - item.totalDistanceM)).toBeLessThan(1);
    expect(Math.abs(track.ascentM - item.ascentM)).toBeLessThanOrEqual(1);
    expect(track.loop).toBe(item.loop);
    expect(track.name).toBe(item.name);

    // Evenly along the road: no jumps, no standing still, the length of the points themselves.
    let length = 0;
    for (let i = 1; i < track.count; i++) {
      const d = haversineM(track.lat[i - 1]!, track.lon[i - 1]!, track.lat[i]!, track.lon[i]!);
      expect(d).toBeLessThan(track.stepM * 1.1);
      length += d;
    }
    expect(length / track.totalDistanceM).toBeGreaterThan(0.97);

    // No there-and-back into a side street at a via point.
    for (let i = 3; i < track.count - 3; i++) {
      const [a, b] = [i - 3, i + 3];
      expect(
        haversineM(track.lat[a]!, track.lon[a]!, track.lat[b]!, track.lon[b]!),
      ).toBeGreaterThan(5);
    }

    // Gradients a road has: no spikes, and no steps.
    expect(steepest(track.elevationM, track.stepM, 10)).toBeLessThan(20);
    const steep = sources.find((s) => s.id === id)!.steep !== undefined;
    expect(steepest(track.elevationM, track.stepM, 1000)).toBeLessThan(steep ? 18 : 14);

    // Climbs keep climbing: no dead-level stretch (a tunnel or a gap in the heights).
    if (item.kinds.includes('climb')) {
      const top = track.elevationM.indexOf(Math.max(...track.elevationM));
      let level = 0;
      for (let i = 1; i <= top; i++) {
        const flat = Math.abs(track.elevationM[i]! - track.elevationM[i - 1]!) < 1e-9;
        level = flat ? level + track.stepM : 0;
        expect(level).toBeLessThan(600);
      }
    }
  });

  it.each(sources.map((s) => [s.id, s] as const))('%s matches its reference', (id, source) => {
    const track = getCatalogueRoute(id)!;
    const ref = source.reference;
    const within = ref?.sure ? 0.05 : 0.1;
    if (ref?.distanceKm) {
      expect(Math.abs(track.totalDistanceM / 1000 / ref.distanceKm - 1)).toBeLessThan(within);
    }
    if (ref?.ascentM) expect(Math.abs(track.ascentM / ref.ascentM - 1)).toBeLessThan(within);
    // It starts and ends where it says.
    const [start, end] = [source.waypoints[0]!, source.waypoints.at(-1)!];
    expect(haversineM(start[0]!, start[1]!, track.lat[0]!, track.lon[0]!)).toBeLessThan(300);
    if (!track.loop) {
      expect(haversineM(end[0]!, end[1]!, track.lat.at(-1)!, track.lon.at(-1)!)).toBeLessThan(300);
    }
  });
});

describe('roadProfile', () => {
  const at = (i: number): number => 500 + 0.07 * 10 * i;

  it('finds a steady road in samples that swing with the mountainside', () => {
    const samples = Array.from({ length: 400 }, (_, i) => ({
      ele: at(i) + 12 * Math.sin(i / 5),
      slope: 0.6,
      ground: true,
    }));
    const road = roadProfile(samples, 10);
    expect(steepest(road, 10, 10)).toBeLessThan(9);
    expect(Math.abs(road[200]! - at(200))).toBeLessThan(4);
  });

  it('spans a tunnel in a straight line', () => {
    const samples = Array.from({ length: 400 }, (_, i) => {
      const inside = i >= 150 && i < 200;
      return { ele: at(i) + (inside ? 150 : 0), slope: 0.1, ground: !inside };
    });
    const road = roadProfile(samples, 10);
    for (let i = 0; i < 400; i += 10) expect(Math.abs(road[i]! - at(i))).toBeLessThan(0.5);
  });

  it('keeps most of a real 1 km hill on gentle ground', () => {
    const samples = Array.from({ length: 400 }, (_, i) => ({
      ele: 100 + 15 * Math.sin((2 * Math.PI * i) / 100),
      slope: 0.05,
      ground: true,
    }));
    const road = roadProfile(samples, 10);
    expect(Math.max(...road) - Math.min(...road)).toBeGreaterThan(24);
  });
});
