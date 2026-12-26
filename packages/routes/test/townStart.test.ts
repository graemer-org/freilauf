/** Lights and side roads at a made-up start in a town (townStartFixture.ts). */
import { describe, expect, it } from 'vitest';
import {
  buildScenery,
  decodeScenery,
  encodeScenery,
  type OsmElement,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type RouteTrack,
  SIGNAL_GAP_M,
} from '../src/index';
import { makeTownStart } from './townStartFixture';

function load(shiftX: (y: number) => number = () => 0): {
  track: RouteTrack;
  elements: OsmElement[];
} {
  const town = makeTownStart();
  const raw = parseGpx(town.gpx);
  if (!raw.ok) throw new Error(raw.errors.join());
  // Metres to the east, as degrees at that latitude.
  const points = raw.track.points.map((p, i) => ({
    ...p,
    lon: p.lon + shiftX(i * 10) / (111_195 * Math.cos((p.lat * Math.PI) / 180)),
  }));
  const route = prepareRoute({ ...raw.track, points });
  if (!route.ok) throw new Error(route.errors.join());
  const answer = parseOverpassJson(JSON.stringify(town.overpass));
  if (!answer.ok) throw new Error(answer.error);
  return { track: route.track, elements: answer.elements };
}

const { track, elements } = load();
const { model, text } = buildScenery(track, elements, 1);
const of = (kind: string, m = model): number[] =>
  m.roadFeatures.filter((f) => f.kind === kind).map((f) => f.alongM);
const near = (got: number[], want: number[], tol: number): void => {
  expect(got.map((m, i) => Math.abs(m - want[i]!) <= tol && want[i])).toEqual(want);
};
const without = (drop: (e: OsmElement) => boolean, more: OsmElement[] = []) =>
  buildScenery(track, [...elements.filter((e) => !drop(e)), ...more], 1).model;
const isLight = (e: OsmElement): boolean =>
  e.type === 'node' && (!!e.tags.crossing || e.tags.highway === 'traffic_signals');

describe('traffic lights at the start of a town', () => {
  it('has one before each intersection of the ridden way, and no other', () => {
    expect(of('signals')).toEqual([484, 642, 1542, 2092]);
    expect(elements.filter(isLight).length).toBeGreaterThan(40);
  });

  it('shows push-button lights between junctions as crossings', () => {
    expect(of('crossing')).toEqual([200, 320]);
  });

  it('keeps a realistic distance, and two real intersections 150 m apart', () => {
    const at = of('signals');
    for (let i = 1; i < at.length; i++)
      expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(SIGNAL_GAP_M);
    expect(at[1]! - at[0]!).toBeLessThan(160);
  });

  it('does not depend on the order of the answer', () => {
    expect(buildScenery(track, [...elements].reverse(), 1).model.roadFeatures).toEqual(
      model.roadFeatures,
    );
  });

  it('finds the same with a recorded track that is some metres off', () => {
    // Up to 3 m to either side, slowly swaying.
    const off = load((y) => (y < 2380 ? 3 * Math.sin(y / 60) : 0));
    const m = buildScenery(off.track, off.elements, 1).model;
    near(of('signals', m), [484, 642, 1542, 2092], 8);
    near(of('crossing', m), [200, 320], 8);
  });

  it('gives an intersection mapped by its stop lines alone one light as well', () => {
    const m = without(
      (e) =>
        isLight(e) && !(e.type === 'node' && e.tags['traffic_signals:direction'] === 'forward'),
    );
    // The stop line of the push-button light has nothing left to tell it from a real one; it
    // counts for the nearest side street.
    expect(of('signals', m)).toEqual([232, 484, 642]);
  });

  it('meets the lights of the road when the map has no cycle path', () => {
    const m = without((e) => e.type === 'way' && e.tags.highway === 'cycleway');
    expect(of('signals', m)).toEqual([484, 642, 1342, 1542, 2092]);
    expect(of('crossing', m)).toEqual([200, 320, 1200]);
  });
});

describe('side roads as they are', () => {
  const arm = (name: string) =>
    model.junctions!.flatMap((j) => j.arms).find((a) => a.name === name)!;

  it('keeps the bends of a side road and leaves a straight one alone', () => {
    const bend = arm('Am Bogen');
    expect(bend.lengthM).toBe(80);
    // Ends well to the left of where it set out to.
    expect(bend.bends!.at(-1)!.v).toBeLessThan(-30);
    expect(arm('Birkenweg')).toMatchObject({ angleDeg: 90, lengthM: 90 });
    expect(arm('Birkenweg').bends).toBeUndefined();
  });

  it('follows it on to the next road where its way ends', () => {
    const short = arm('Kurze Gasse');
    expect(short.lengthM).toBe(90);
    expect(Math.abs(short.bends!.at(-1)!.v)).toBeGreaterThan(40);
    expect(Math.max(...short.bends!.map((q) => q.u))).toBeLessThanOrEqual(41);
  });

  it('stores them', () => {
    const d = decodeScenery(text);
    if (!d.ok) throw new Error(d.error);
    expect(d.model.junctions).toEqual(model.junctions);
    expect(d.model.oldLights).toBeUndefined();
    expect(encodeScenery(d.model)).toBe(text);
  });
});
