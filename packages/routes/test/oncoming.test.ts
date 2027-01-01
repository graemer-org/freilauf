import { describe, expect, it } from 'vitest';
import {
  builtinRoutes,
  buildScenery,
  decodeScenery,
  oncoming,
  parseGpx,
  parseOverpassJson,
  pointAt,
  prepareRoute,
  type RawPoint,
  roadMatch,
  roadPlaceAt,
  type RouteTrack,
  setRoads,
  turnarounds,
  unproject,
} from '../src/index';
import { crossingLoop, hairpin, heightDrift, noisyTurn } from './roadsFixture';

type P = [x: number, y: number];

function route(line: P[]): RouteTrack {
  const points: RawPoint[] = [];
  line.forEach(([x, y], i) => {
    const [x0, y0] = line[i - 1] ?? line[0]!;
    const n = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / 10));
    for (let k = 1; k <= n; k++)
      points.push({
        ...unproject({ lat0: 48, lon0: 11 }, x0 + ((x - x0) * k) / n, y0 + ((y - y0) * k) / n),
        ele: 500,
      });
  });
  const r = prepareRoute({ name: 'Test', points, hasElevation: true, waypoints: [] } as never);
  if (!r.ok) throw new Error(r.errors.join());
  return r.track;
}

const OUT: P[] = [
  [0, 0],
  [0, 400],
  [150, 800],
  [150, 1200],
];
const back = [...OUT].reverse().slice(1);

describe('oncoming riders, by the track alone', () => {
  const track = route([...OUT, ...back]);
  const turn = turnarounds(track)[0]!.atM;
  const lap = track.totalDistanceM;

  it('are those who have turned round while the rider has not', () => {
    for (const [me, other] of [
      [turn - 200, turn + 50],
      [turn - 300, turn + 290],
      [turn - 1000, turn + 30],
      [turn - 700, turn + 500],
    ] as const) {
      const o = oncoming(track, me, other)!;
      expect(o.turned).toBe(true);
      expect(Math.abs(o.aheadM - (2 * turn - other - me))).toBeLessThan(2);
      expect(Math.abs(o.otherTurnM - (other - turn))).toBeLessThan(0.1);
      // It is the same place on the ground.
      const a = pointAt(track, me + o.aheadM);
      const b = pointAt(track, other);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(3);
    }
  });

  it('are those still on the way out while the rider rides back', () => {
    const o = oncoming(track, turn + 100, turn - 300)!;
    expect(o.turned).toBe(false);
    expect(Math.abs(o.aheadM - 200)).toBeLessThan(2);
  });

  it('are not those ahead or behind on the same leg, nor those already passed', () => {
    expect(oncoming(track, turn - 300, turn - 100)).toBeNull();
    expect(oncoming(track, turn + 100, turn + 300)).toBeNull();
    expect(oncoming(track, turn - 300, turn - 500)).toBeNull();
    expect(oncoming(track, turn - 100, turn + 103)).toBeNull();
    expect(oncoming(track, turn - 100, turn + 103, 6)!.aheadM).toBeCloseTo(-3, 0);
    expect(oncoming(track, turn - 100, turn + 120, 6)).toBeNull();
    expect(oncoming(track, turn + 300, turn - 100)).toBeNull();
    expect(oncoming(track, Number.NaN, 100)).toBeNull();
  });

  it('counts on over the laps of an out-and-back', () => {
    expect(track.loop).toBe(true);
    // A lap ahead or behind is the same place on the road.
    for (const laps of [-1, 1, 2, 5]) {
      const o = oncoming(track, 7 * lap + turn - 200, (7 + laps) * lap + turn + 50)!;
      expect(Math.abs(o.aheadM - 150)).toBeLessThan(3);
      expect(oncoming(track, 7 * lap + turn - 200, (7 + laps) * lap + turn - 50)).toBeNull();
    }
    // Across the start: one comes home while the other sets out again.
    const home = oncoming(track, 2 * lap - 100, 2 * lap + 30)!;
    expect(Math.abs(home.aheadM - 70)).toBeLessThan(3);
    const out = oncoming(track, lap + 40, lap - 100)!;
    expect(out.turned).toBe(false);
    expect(Math.abs(out.aheadM - 60)).toBeLessThan(3);
  });

  it('finds them on the next lap of a ride that is one long track', () => {
    const twice = route([...OUT, ...back, ...OUT.slice(1), ...back, [300, 0], [600, -300]]);
    const [first, , third] = turnarounds(twice);
    const o = oncoming(twice, first!.atM - 300, third!.atM + 100)!;
    expect(Math.abs(o.aheadM - 200)).toBeLessThan(5);
  });

  it('does not find them where the way back is another road', () => {
    const split = route([...OUT, [150, 800], [900, 800], [900, 0]]);
    const t = turnarounds(split)[0]!.atM;
    expect(oncoming(split, t - 380, t + 300)).not.toBeNull();
    expect(oncoming(split, t - 700, t + 600)).toBeNull();
  });

  it('never happens without a turnaround', () => {
    const without = builtinRoutes().filter((t) => turnarounds(t).length === 0);
    expect(without.length).toBeGreaterThan(0);
    for (const t of without)
      for (let a = 0; a < t.totalDistanceM; a += t.totalDistanceM / 9)
        for (let b = 0; b < t.totalDistanceM; b += t.totalDistanceM / 7)
          expect(oncoming(t, a, b)).toBeNull();
    // A square that crosses nothing.
    const square = route([
      [0, 0],
      [0, 500],
      [500, 500],
      [500, 0],
      [0, 0],
    ]);
    expect(oncoming(square, 400, 1600)).toBeNull();
  });
});

describe('oncoming riders on mapped roads', () => {
  const mapped = (f: { gpx: string; overpass: unknown }): RouteTrack => {
    const raw = parseGpx(f.gpx);
    const osm = parseOverpassJson(JSON.stringify(f.overpass));
    if (!raw.ok || !osm.ok) throw new Error('fixture');
    const r = prepareRoute(raw.track);
    if (!r.ok) throw new Error(r.errors.join());
    const stored = decodeScenery(buildScenery(r.track, osm.elements).text);
    if (!stored.ok) throw new Error(stored.error);
    setRoads(r.track, stored.model.ways);
    return r.track;
  };

  it.each([
    ['a badly recorded turn', noisyTurn],
    ['a way back recorded higher', heightDrift],
  ])('%s: the same way, the other direction', (_, fixture) => {
    const track = mapped(fixture());
    expect(roadMatch(track)).not.toBeNull();
    const { atM, halfM } = turnarounds(track)[0]!;
    for (const u of [halfM + 60, halfM + 200, halfM + 500]) {
      const me = atM - u - 150;
      const o = oncoming(track, me, atM + u)!;
      const a = roadPlaceAt(track, me + o.aheadM)!;
      const b = roadPlaceAt(track, atM + u)!;
      expect(a).toMatchObject({ wayId: b.wayId, direction: -b.direction });
      expect(Math.abs(a.s - b.s)).toBeLessThan(6);
    }
  });

  it('closes in steadily', () => {
    const track = mapped(noisyTurn());
    const { atM } = turnarounds(track)[0]!;
    let last = Infinity;
    for (let u = 5; u < 700; u += 5) {
      const { aheadM } = oncoming(track, atM - 800, atM + u)!;
      expect(last === Infinity || (last - aheadM > 0.5 && last - aheadM < 10)).toBe(true);
      last = aheadM;
    }
  });

  it('is nobody on the legs of a hairpin or on a route that crosses itself', () => {
    for (const track of [mapped(hairpin()), mapped(crossingLoop())])
      for (let a = 20; a < track.totalDistanceM; a += 60)
        for (let b = 20; b < track.totalDistanceM; b += 60)
          expect(oncoming(track, a, b)).toBeNull();
  });
});
