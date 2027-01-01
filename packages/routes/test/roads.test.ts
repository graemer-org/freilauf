import { beforeAll, describe, expect, it } from 'vitest';
import {
  bothWays,
  buildScenery,
  decodeScenery,
  encodeScenery,
  gpsTurnarounds,
  mapLine,
  matchRoads,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  roadMatch,
  roadPlaceAt,
  type RouteTrack,
  type SceneryModel,
  type SceneryWay,
  setRoads,
  summarizeScenery,
  turnarounds,
  unproject,
} from '../src/index';
import {
  besideCyclePath,
  crossingLoop,
  drivewayTurn,
  hairpin,
  heightDrift,
  noisyTurn,
  type RoadsFixture,
  TURN_Y,
} from './roadsFixture';
import { makeTurnaround } from './turnaroundFixture';

interface Ride {
  track: RouteTrack;
  model: SceneryModel;
  before: string;
}

/** Imports a fixture, stores and reads its surroundings, and tells the track its roads. */
function ride(f: { gpx: string; overpass: unknown }): Ride {
  const raw = parseGpx(f.gpx);
  const osm = parseOverpassJson(JSON.stringify(f.overpass));
  if (!raw.ok || !osm.ok) throw new Error('fixture');
  const r = prepareRoute(raw.track);
  if (!r.ok) throw new Error(r.errors.join());
  const before = JSON.stringify(r.track);
  const stored = decodeScenery(buildScenery(r.track, osm.elements).text);
  if (!stored.ok) throw new Error(stored.error);
  setRoads(r.track, stored.model.ways);
  return { track: r.track, model: stored.model, before };
}

/** The turnarounds on the way, without the one at home where a lap ends. */
const onTheWay = (track: RouteTrack, list: readonly { atM: number; halfM: number }[]) =>
  list.filter((t) => t.atM < track.totalDistanceM - 100);

describe.each<[string, () => RoadsFixture, number, number]>([
  ['a badly recorded turn', noisyTurn, 45, 0],
  // The track alone sees the far end of the driveway, and a right-hand bend before it.
  ['a turn in a driveway 30 m long', drivewayTurn, 35, 1],
  ['a way back recorded 15 m higher', heightDrift, 6, 0],
])('turning round on a mapped road: %s', (_, make, off, before) => {
  let r: Ride;
  beforeAll(() => {
    r = ride(make());
  });

  it('is a turnaround by the roads, where the track alone does not tell', () => {
    const old = onTheWay(r.track, gpsTurnarounds(r.track));
    expect(old).toHaveLength(before);
    const found = onTheWay(r.track, turnarounds(r.track));
    expect(found).toHaveLength(1);
    const { atM, halfM } = found[0]!;
    expect(Math.abs(atM - (300 + Math.hypot(20, 300) + 400))).toBeLessThan(off);
    expect(halfM).toBeLessThan(140);
    if (old[0]) expect(halfM).toBeGreaterThan(old[0].halfM + 20);
    // Both ends of it are on the road, at one place, in the two directions.
    for (const u of [0, 50, 200]) {
      const a = roadPlaceAt(r.track, atM - halfM - u)!;
      const b = roadPlaceAt(r.track, atM + halfM + u)!;
      expect(b).toMatchObject({ wayId: a.wayId, direction: -a.direction });
      expect(Math.abs(a.s - b.s)).toBeLessThan(15);
    }
  });

  it('follows the chain of ways out and back', () => {
    const list = roadMatch(r.track)!.stretches;
    const main = list.filter((s) => Math.abs(s.toS - s.fromS) > 100);
    expect(main.map((s) => [s.wayId, s.direction])).toEqual([
      [100, 1],
      [101, 1],
      [101, -1],
      [100, -1],
    ]);
    // One way ends at the node where the next begins.
    expect(main[0]!.toS).toBeCloseTo(350 + Math.hypot(20, 300), 0);
    expect(main[1]!.fromS).toBeCloseTo(0, 1);
    expect(main[1]!.toS).toBeGreaterThan(TURN_Y - 600 - 15);
    expect(main[1]!.toS).toBeLessThan(TURN_Y - 600 + 15);
  });

  it('leaves the route as it is', () => {
    expect(JSON.stringify(r.track)).toBe(r.before);
    expect(bothWays(r.model, r.track).totalDistanceM).toBeCloseTo(r.track.totalDistanceM, 0);
  });
});

describe('the track on the mapped roads', () => {
  it('stays on the road beside a cycle path', () => {
    const { track, model } = ride(besideCyclePath());
    expect(roadMatch(track)!.stretches).toHaveLength(1);
    expect(roadMatch(track)!.stretches[0]).toMatchObject({ wayId: 100, direction: 1, fromM: 0 });
    expect(model.ways!.map((w) => w.id)).toEqual([100]);
    expect(turnarounds(track)).toEqual([]);
    for (const d of [0, 333, 1200, track.totalDistanceM]) {
      const p = roadPlaceAt(track, d)!;
      // Along the road as far as the track has come, give or take its wobble.
      expect(Math.abs(p.s - 20 - (d * 1960) / track.totalDistanceM)).toBeLessThan(25);
    }
  });

  it('takes the cycle path when that is what is ridden', () => {
    const f = besideCyclePath();
    const { track } = ride(besideCyclePath());
    const raw = f.overpass.elements;
    const lat0 = 48.2;
    const shifted = raw.map((e) => ({
      ...e,
      geometry: (e.geometry as { lat: number; lon: number }[]).map((p) => ({
        lat: p.lat,
        lon: p.lon - (unproject({ lat0, lon0: 0 }, 8, 0).lon - 0),
      })),
    }));
    const osm = parseOverpassJson(JSON.stringify({ elements: shifted }));
    if (!osm.ok) throw new Error('fixture');
    setRoads(track, buildScenery(track, osm.elements).model.ways);
    const on = (id: number): number =>
      roadMatch(track)!
        .stretches.filter((s) => s.wayId === id)
        .reduce((n, s) => n + s.toM - s.fromM, 0);
    expect(on(101)).toBeGreaterThan(0.75 * track.totalDistanceM);
  });

  it('knows a hairpin from a turnaround', () => {
    const { track } = ride(hairpin());
    // Level and near each other, the legs would fool the track's own rule.
    expect(onTheWay(track, gpsTurnarounds(track)).length).toBeGreaterThan(0);
    expect(roadMatch(track)!.stretches).toHaveLength(1);
    const [s] = roadMatch(track)!.stretches;
    expect(s!.toS - s!.fromS).toBeGreaterThan(1000);
    expect(turnarounds(track)).toEqual([]);
  });

  it('has no turnaround on a loop that crosses itself', () => {
    const { track } = ride(crossingLoop());
    expect(turnarounds(track)).toEqual([]);
    const ids = roadMatch(track)!.stretches.map((s) => s.wayId);
    expect(ids).toEqual([100, 101, 102]);
  });

  it('falls back to the track alone without ways', () => {
    const f = makeTurnaround();
    const { track, model } = ride({ gpx: f.gpx, overpass: { elements: [] } });
    expect(model.ways).toEqual([]);
    expect(roadMatch(track)).toBeNull();
    expect(roadPlaceAt(track, 100)).toBeNull();
    expect(turnarounds(track)).toBe(turnarounds(track));
    expect(turnarounds(track)).toEqual(gpsTurnarounds(track));
    expect(turnarounds(track)).toHaveLength(2);
    // Ways for a part of the route only: the rest is on none, and keeps the track's own rule.
    const osm = parseOverpassJson(JSON.stringify(f.overpass));
    if (!osm.ok) throw new Error('fixture');
    const way = (pts: [number, number][]): SceneryWay => ({
      id: 5,
      kind: 'residential',
      name: '',
      points: pts.map(([x, y]) => unproject({ lat0: 48.2, lon0: 11.2 }, x, y)),
    });
    setRoads(track, [way([[0, 0], [0, 300]])]); // prettier-ignore
    expect(roadPlaceAt(track, 100)).toMatchObject({ wayId: 5, direction: 1 });
    expect(roadPlaceAt(track, 600)).toBeNull();
    expect(turnarounds(track)[0]).toEqual(gpsTurnarounds(track)[0]);
    setRoads(track, null);
    expect(roadMatch(track)).toBeNull();
  });

  it('gives a clean turnaround the same place as before, and one line on the map', () => {
    const { track } = ride(makeTurnaround());
    expect(turnarounds(track)).toEqual(gpsTurnarounds(track));
    const noisy = ride(noisyTurn()).track;
    const late = { ...noisy } as RouteTrack;
    const k = Math.round(turnarounds(noisy)[0]!.atM / noisy.stepM) - 3;
    expect(mapLine(late).x[k]).toBe(late.x[k]);
    expect(mapLine(noisy).x[k]).not.toBe(noisy.x[k]);
    // What is drawn follows when the roads become known only later.
    setRoads(late, ride(noisyTurn()).model.ways);
    expect(mapLine(late)).toEqual(mapLine(noisy));
  });
});

describe('storing the ridden ways', () => {
  it('keeps them whole, and matches the same with them alone', () => {
    const f = drivewayTurn();
    const { track, model } = ride(f);
    expect(model.ways!.map((w) => w.id)).toEqual([100, 101]); // not the side street
    expect(model.ways![1]).toMatchObject({ kind: 'tertiary', name: 'Talstraße' });
    expect(model.ways![1]!.points).toHaveLength(4);
    const again = decodeScenery(encodeScenery(model));
    expect(again.ok && again.model.ways).toEqual(model.ways);
    const all: SceneryWay[] = f.overpass.elements.map((e) => ({
      id: e.id as number,
      kind: 'tertiary',
      name: '',
      points: e.geometry as SceneryWay['points'],
    }));
    expect(matchRoads(track, all).stretches).toEqual(roadMatch(track)!.stretches);
  });

  it('reads files without them and refuses broken ones', () => {
    const { model } = ride(drivewayTurn());
    const raw = JSON.parse(encodeScenery(model)) as Record<string, unknown>;
    const read = (y: unknown) => decodeScenery(JSON.stringify({ ...raw, y }));
    const old = read(undefined);
    if (!old.ok) throw new Error(old.error);
    expect(old.model.ways).toBeNull();
    expect(old.model.oldLights).toBeUndefined();
    expect(summarizeScenery(old.model, 1).noWays).toBe(true);
    expect(summarizeScenery(model, 1).noWays).toBe(false);
    for (const y of [
      1,
      [[1, 2]],
      [[1, 99, '', [1, 2, 3, 4]]],
      [[1, 2, '', [1, 2, 3]]],
      [[1, 2, '', [1e10, 2, 3, 4]]],
    ])
      expect(read(y).ok).toBe(false);
  });

  it('matches 100 km of roads quickly', () => {
    // A winding road in ways of 500 m, with a cycle path beside it and a street every 250 m.
    const at = (s: number, side = 0): { lat: number; lon: number } =>
      unproject({ lat0: 48, lon0: 11 }, 300 * Math.sin(s / 700) + side, s);
    const points = Array.from({ length: 5001 }, (_, i) => ({ ...at(18 * i), ele: 500 }));
    const r = prepareRoute({ name: 'Long', points, hasElevation: true, waypoints: [] } as never);
    if (!r.ok) throw new Error(r.errors.join());
    const ways: SceneryWay[] = [];
    const add = (kind: SceneryWay['kind'], pts: SceneryWay['points']): void => {
      ways.push({ id: ways.length + 1, kind, name: '', points: pts });
    };
    for (let s = 0; s < 90_000; s += 500) {
      const run = Array.from({ length: 26 }, (_, i) => s + 20 * i);
      add('secondary', run.map((q) => at(q))); // prettier-ignore
      add('cycleway', run.map((q) => at(q, 9))); // prettier-ignore
      add('residential', [at(s), at(s, 80)]);
      add('residential', [at(s + 260), at(s + 260, -80)]);
    }
    const t0 = performance.now();
    const m = matchRoads(r.track, ways);
    const ms = performance.now() - t0;
    console.info(
      `matched ${Math.round(r.track.totalDistanceM / 1000)} km with ${ways.length} ways in ${Math.round(ms)} ms`,
    );
    expect(ms).toBeLessThan(5_000);
    expect(r.track.totalDistanceM).toBeGreaterThan(90_000);
    expect(m.stretches).toHaveLength(180);
    setRoads(r.track, ways);
    expect(turnarounds(r.track)).toEqual([]);
  });
});
