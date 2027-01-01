/** The road view on mapped roads: bends as the map has them, turns and houses as before. */
import {
  buildScenery,
  drawnHeadingAt,
  drawnHeadings,
  headingAt,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type RouteTrack,
  type SceneryModel,
  setRoads,
} from '@freilauf/routes';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../../shared/contract';
import { hairpin, noise } from '../../../../../../../packages/routes/test/roadsFixture';
import { makeTown } from '../../../../../../../packages/routes/test/townFixture';
import { makeTownStart } from '../../../../../../../packages/routes/test/townStartFixture';
import { anchorCamera, cameraFor, ROAD, RoadStrip, viewportFor } from './roadMath';
import { buildTurns, RoadShape, type Turn } from './roadTurns';
import { headingAt as sceneHeadingAt } from './routeSample';
import { lifeOf, planLife } from './sceneLife';

const M_PER_DEG = 111_195;

/** A fixture as imported, each point of the recording off by up to `wobbleM` either way. */
function load(f: { gpx: string; overpass: unknown }, wobbleM: number) {
  const w = noise(11);
  const off = (v: string, m: number): string => (Number(v) + (m * w()) / M_PER_DEG).toFixed(7);
  const gpx = f.gpx.replace(
    /lat="([-\d.]+)" lon="([-\d.]+)"/g,
    (_, lat: string, lon: string) => `lat="${off(lat, wobbleM)}" lon="${off(lon, wobbleM / 0.67)}"`,
  );
  const raw = parseGpx(wobbleM > 0 ? gpx : f.gpx);
  const osm = parseOverpassJson(JSON.stringify(f.overpass));
  if (!raw.ok || !osm.ok) throw new Error('fixture');
  const r = prepareRoute(raw.track);
  if (!r.ok) throw new Error(r.errors.join());
  return { track: r.track, model: buildScenery(r.track, osm.elements, 1).model };
}

/** The road from above as it is laid out, a point each metre. */
function layOut(track: RouteTrack, shape: RoadShape | null) {
  const h = (s: number): number => shape?.headingAt(s) ?? sceneHeadingAt(track, s);
  const x = [0];
  const y = [0];
  for (let s = 0; s < track.totalDistanceM; s++) {
    x.push(x[s]! + Math.sin(h(s + 0.5)));
    y.push(y[s]! + Math.cos(h(s + 0.5)));
  }
  return { h, x, y };
}

/** Houses that reach on to the asphalt of the ridden road, within 200 m along it. */
function onRoad(track: RouteTrack, model: SceneryModel): number[] {
  const shape = RoadShape.of(track, model.junctions, ROAD.halfWidthM);
  const { h, x, y } = layOut(track, shape);
  const { buildings } = planLife(track, model, shape, lifeOf(DEFAULT_SETTINGS.scenery)).model;
  expect(buildings.length).toBeGreaterThan(100);
  return buildings
    .filter((b) => {
      const s = Math.round(b.alongM);
      const a = h(b.alongM);
      const bx = x[s]! + Math.cos(a) * b.offsetM;
      const by = y[s]! - Math.sin(a) * b.offsetM;
      for (let k = Math.max(0, s - 200); k < Math.min(x.length, s + 200); k++) {
        const dx = x[k]! - bx;
        const dy = y[k]! - by;
        if (
          Math.abs(dx * Math.sin(a) + dy * Math.cos(a)) < b.lengthM / 2 + ROAD.halfWidthM &&
          Math.abs(dx * Math.cos(a) - dy * Math.sin(a)) < b.depthM / 2 + ROAD.halfWidthM
        )
          return true;
      }
      return false;
    })
    .map((b) => Math.round(b.alongM));
}

describe.each([
  ['the test town', makeTown, 0],
  ['the test town, badly recorded', makeTown, 4],
  ['the start of the town', makeTownStart, 0],
  ['the start of the town, badly recorded', makeTownStart, 4],
])('%s', (_, make, wobbleM) => {
  let track: RouteTrack;
  let model: SceneryModel;
  let before: Turn[];
  beforeAll(() => {
    ({ track, model } = load(make(), wobbleM));
    before = buildTurns(track, model.junctions!, ROAD.halfWidthM);
    setRoads(track, model.ways!);
    expect(drawnHeadings(track)).not.toBeNull();
  });

  it('turns at the same junctions, once each, by the angle of the map', () => {
    const turns = buildTurns(track, model.junctions!, ROAD.halfWidthM);
    const at = (list: Turn[]) => list.map((t) => [t.kind, t.junction.alongM]);
    expect(new Set(turns.map((t) => t.junction)).size).toBe(turns.length);
    for (const t of at(before)) expect(at(turns)).toContainEqual(t);
    for (const t of turns) {
      // The made-up roads meet at angles that are multiples of 5 degrees; a noisy track does not.
      const deg = (t.angle * 180) / Math.PI;
      expect(Math.abs(deg - 5 * Math.round(deg / 5))).toBeLessThan(0.1);
      expect(Math.abs(deg - t.junction.turnDeg)).toBeLessThan(30);
      // At the junction, and gone from the heading everywhere else.
      if (t.kind === 'corner') expect(Math.abs(t.atM - t.junction.alongM)).toBeLessThan(8);
      const shape = RoadShape.of(track, model.junctions, ROAD.halfWidthM)!;
      expect(shape.headingAt(t.toM) - shape.headingAt(t.fromM)).toBeCloseTo(t.angle, 6);
      expect(shape.bendAt(t.toM) - shape.bendAt(t.fromM)).toBeCloseTo(0, 6);
    }
  });

  it('has no house on the road', () => {
    expect(onRoad(track, model)).toEqual([]);
  });
});

describe('a hairpin in the road view', () => {
  const { track, model } = load(hairpin(), 0);
  const vp = viewportFor(1280, 720);
  const strip = new RoadStrip();
  const build = (d: number): void => {
    const cam = cameraFor(track, d, 0, null);
    anchorCamera(vp, cam, 0);
    strip.build(track, vp, cam);
  };

  it('is round up close: no piece of the strip turns by much', () => {
    setRoads(track, model.ways!);
    expect(sceneHeadingAt(track, 480)).toBe(drawnHeadingAt(track, 480));
    for (let d = 440; d < 520; d += 7) {
      build(d);
      for (let k = 2; k < strip.count; k++) {
        expect(strip.s[k]!).toBeGreaterThan(strip.s[k - 1]!);
        if (strip.s[k]! < d + 100) expect(Math.abs(strip.rel[k]! - strip.rel[k - 1]!)).toBeLessThan(0.3); // prettier-ignore
      }
    }
  });

  it('comes nearer without a jump', () => {
    // The place of the road beyond the bend, from one metre to the next.
    setRoads(track, model.ways!);
    const p = { X: 0, Y: 0, Z: 0 };
    let last: number | null = null;
    for (let d = 300; d < 480; d += 1) {
      build(d);
      expect(strip.worldAt(500, 0, 0, p)).toBe(true);
      if (last !== null) expect(Math.abs(p.Z - last + 1)).toBeLessThan(1.5);
      last = p.Z;
    }
    setRoads(track, null);
    expect(sceneHeadingAt(track, 480)).toBe(headingAt(track, 480));
  });
});
