/** The direction a route is drawn in: that of the mapped road it runs on (roadHeading.ts). */
import { describe, expect, it } from 'vitest';
import {
  buildScenery,
  drawnHeadingAt,
  drawnHeadings,
  headingAt,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  roadMatch,
  type RouteTrack,
  type SceneryWay,
  setRoads,
  turnarounds,
} from '../src/index';
import {
  along,
  hairpin,
  makeRoads,
  noise,
  noisyTurn,
  type P,
  type RoadsFixture,
  type WaySpec,
} from './roadsFixture';

const DEG = Math.PI / 180;

const waysOf = new Map<RouteTrack, SceneryWay[]>();

function ride(f: RoadsFixture): RouteTrack {
  const raw = parseGpx(f.gpx);
  const osm = parseOverpassJson(JSON.stringify(f.overpass));
  if (!raw.ok || !osm.ok) throw new Error('fixture');
  const r = prepareRoute(raw.track);
  if (!r.ok) throw new Error(r.errors.join());
  const before = JSON.stringify(r.track);
  const ways = buildScenery(r.track, osm.elements).model.ways!;
  setRoads(r.track, ways);
  waysOf.set(r.track, ways);
  drawnHeadings(r.track);
  // Distances, heights, gradients and the track's own heading are as they were.
  expect(JSON.stringify(r.track)).toBe(before);
  return r.track;
}

const wobble = (seed: number, m: number) => {
  const w = noise(seed);
  return (): number => m * w();
};
const every = (from: number, to: number, step = 1): number[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const off = (a: number, b: number): number =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
/** The most the drawn heading changes over `m` metres. */
const steepest = (track: RouteTrack, m: number): number =>
  Math.max(
    ...every(0, track.totalDistanceM - m).map((d) =>
      Math.abs(drawnHeadingAt(track, d + m) - drawnHeadingAt(track, d)),
    ),
  );
/** Where the drawn road has turned by a share of a bend that begins after `from`. */
const turnedBy = (track: RouteTrack, from: number, rad: number): number =>
  every(from, track.totalDistanceM, 0.5).find(
    (d) => Math.abs(drawnHeadingAt(track, d) - drawnHeadingAt(track, from)) >= rad,
  )!;

describe('the heading a route is drawn with', () => {
  it('is straight on a straight road, however the recording wobbles', () => {
    const line: P[] = [[0, 0], [300, 1500]]; // prettier-ignore
    const track = ride(makeRoads('Straight', along(line, 9, wobble(5, 6)), [{ highway: 'tertiary', line }])); // prettier-ignore
    const is = Math.atan2(300, 1500);
    const places = every(0, track.totalDistanceM, 2);
    const most = (f: typeof headingAt): number =>
      Math.max(...places.map((d) => off(f(track, d), is)));
    expect(most(headingAt)).toBeGreaterThan(10 * DEG);
    expect(most(drawnHeadingAt)).toBeLessThan(0.1 * DEG);
  });

  it('keeps a hairpin as tight as it is, also when it was hardly recorded', () => {
    const f = hairpin();
    const way = [[0, 0], ...every(0, 12).map((i): P => [7.5 - 7.5 * Math.cos((i / 12) * Math.PI), 500 + 7.5 * Math.sin((i / 12) * Math.PI)]), [15, 0]] as P[]; // prettier-ignore
    const sparse = makeRoads('Sparse', [...along([[0, 0], [1, 485]], 20), ...along([[16, 490], [15, 0]], 20)], [{ highway: 'tertiary', line: way }]); // prettier-ignore
    for (const [fixture, most] of [
      [f, 32],
      [sparse, 40],
    ] as const) {
      // prettier-ignore
      const track = ride(fixture);
      const all = drawnHeadingAt(track, 900) - drawnHeadingAt(track, 100);
      expect(all / DEG).toBeCloseTo(180, 0);
      const length = turnedBy(track, 100, 175 * DEG) - turnedBy(track, 100, 5 * DEG);
      // The bend itself is 24 m long.
      expect(length).toBeGreaterThan(14);
      expect(length).toBeLessThan(most);
      const at = turnedBy(track, 100, 90 * DEG);
      expect(Math.abs(at - track.totalDistanceM / 2)).toBeLessThan(10);
    }
    // The track's own heading takes twice as long.
    const track = ride(f);
    const own = (rad: number): number =>
      every(100, 900, 0.5).find(
        (d) => Math.abs(headingAt(track, d) - headingAt(track, 100)) > rad,
      )!;
    expect(own(175 * DEG) - own(5 * DEG)).toBeGreaterThan(45);
  });

  it('rounds the corners of a bend mapped with few points', () => {
    // A quarter circle of 100 m radius, a point every 31 m.
    const line: P[] = [[0, -200], ...every(0, 5).map((i): P => [100 - 100 * Math.cos(i * 18 * DEG), 100 * Math.sin(i * 18 * DEG)]), [300, 100]]; // prettier-ignore
    const track = ride(makeRoads('Bend', along(line, 10), [{ highway: 'tertiary', line }]));
    // Radius 100 m: 0.01 rad per metre, all along.
    expect(steepest(track, 10)).toBeLessThan(0.135);
    for (const d of every(225, 325, 5))
      expect(drawnHeadingAt(track, d + 10) - drawnHeadingAt(track, d)).toBeGreaterThan(0.06);
  });

  it('turns where one road leaves the other, in a few metres', () => {
    const a: P[] = [[0, 0], [0, 400], [0, 800]]; // prettier-ignore
    const b: P[] = [[0, 400], [400, 400]]; // prettier-ignore
    const track = ride(
      makeRoads('Corner', along([a[0]!, a[1]!, b[1]!], 8, wobble(9, 2)), [
        { highway: 'tertiary', line: a },
        { highway: 'residential', line: b },
      ]),
    );
    expect(roadMatch(track)!.stretches).toHaveLength(2);
    const at = roadMatch(track)!.stretches[1]!.fromM;
    expect(Math.abs(turnedBy(track, 50, 45 * DEG) - at)).toBeLessThan(5);
    for (const d of [at - 15, at + 15])
      expect(off(drawnHeadingAt(track, d), d < at ? 0 : Math.PI / 2)).toBeLessThan(1 * DEG);
  });

  it('goes over from the road to the track and back without a jump', () => {
    const w = wobble(4, 3);
    const way = (y0: number, y1: number): WaySpec => ({ highway: 'tertiary', line: [[0, y0], [0, y1]] }); // prettier-ignore
    const track = ride(makeRoads('Gap', along([[0, 0], [0, 1500]], 12, w), [way(-20, 500), way(900, 1520)])); // prettier-ignore
    const list = roadMatch(track)!.stretches;
    expect(list).toHaveLength(2);
    expect(steepest(track, 1)).toBeLessThan(3 * DEG);
    for (const d of every(list[0]!.toM + 1, list[1]!.fromM - 1, 7))
      expect(drawnHeadingAt(track, d)).toBeCloseTo(headingAt(track, d), 9);
    for (const d of [100, list[0]!.toM - 26, list[1]!.fromM + 26])
      expect(off(drawnHeadingAt(track, d), 0)).toBeLessThan(0.1 * DEG);
  });

  it('has the way back from a turnaround exactly opposite', () => {
    const track = ride(noisyTurn());
    const [t] = turnarounds(track).filter((x) => x.atM < track.totalDistanceM - 100);
    for (const u of [150, 200, 300]) {
      const turn = drawnHeadingAt(track, t!.atM + u) - drawnHeadingAt(track, t!.atM - u);
      // Out on the curve between two straights the places may differ by some metres.
      expect(off(turn, Math.PI)).toBeLessThan(0.3 * DEG);
    }
  });

  it('counts on over the laps of a loop', () => {
    const c: P[] = [[0, 0], [0, 300], [300, 300], [300, 0], [0, 0]]; // prettier-ignore
    const track = ride(makeRoads('Square', along(c, 8, wobble(2, 2)), [{ highway: 'tertiary', line: c }])); // prettier-ignore
    expect(track.loop).toBe(true);
    const total = track.totalDistanceM;
    expect(drawnHeadings(track)!.lapTurn).toBeCloseTo(2 * Math.PI, 9);
    for (const d of [0, 50, 700])
      expect(drawnHeadingAt(track, d + 2 * total)).toBeCloseTo(drawnHeadingAt(track, d) + 4 * Math.PI, 9); // prettier-ignore
    expect(Math.abs(drawnHeadingAt(track, total + 0.5) - drawnHeadingAt(track, total - 0.5))).toBeLessThan(0.3); // prettier-ignore
  });

  it("is the track's own without roads, and after they are gone", () => {
    const track = ride(hairpin());
    setRoads(track, null);
    expect(drawnHeadings(track)).toBeNull();
    for (const d of [0, 480, 505, 900]) expect(drawnHeadingAt(track, d)).toBe(headingAt(track, d));
  });

  it('is quick: once per track, then by index', () => {
    const line = every(0, 4000).map((i): P => [200 * Math.sin(i / 15), i * 30]);
    const track = ride(makeRoads('Long', along(line, 25), [{ highway: 'tertiary', line }]));
    expect(track.totalDistanceM).toBeGreaterThan(120_000);
    const again = { ...track };
    setRoads(again, waysOf.get(track)!);
    const t0 = performance.now();
    drawnHeadings(again);
    const built = performance.now() - t0;
    const t1 = performance.now();
    let sum = 0;
    for (let i = 0; i < 1_000_000; i++) sum += drawnHeadingAt(again, (i * 97) % 120_000);
    const asked = performance.now() - t1;
    expect(Number.isFinite(sum)).toBe(true);
    console.info(`drawn headings of ${(track.totalDistanceM / 1000).toFixed(0)} km: ${built.toFixed(0)} ms, then ${asked.toFixed(0)} ns each`); // prettier-ignore
    expect(built).toBeLessThan(1000);
    expect(asked).toBeLessThan(1000);
  });
});
