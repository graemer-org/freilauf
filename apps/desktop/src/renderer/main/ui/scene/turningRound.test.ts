import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bothWays,
  buildScenery,
  getBuiltinRoute,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type RouteTrack,
  turnarounds,
} from '@freilauf/routes';
import { makeTurnaround } from '../../../../../../../packages/routes/test/turnaroundFixture';
import {
  anchorCamera,
  type Camera,
  cameraFor,
  createScreenPoint,
  ROAD,
  RoadStrip,
  viewportFor,
} from './roadMath';
import { RoadShape, TurnPace } from './roadTurns';
import { routeDistance } from './routeSample';
import { syntheticTrack } from './testTrack';

const vp = viewportFor(1200, 640);
const SPEED = 8;

function prepared(gpx: string): RouteTrack {
  const raw = parseGpx(gpx);
  if (!raw.ok) throw new Error('gpx');
  const r = prepareRoute(raw.track);
  if (!r.ok) throw new Error(r.errors.join());
  return r.track;
}

const real = (): RouteTrack =>
  prepared(
    readFileSync(
      path.resolve(
        import.meta.dirname,
        '../../../../../../../packages/routes/fixtures/isar-ursprung.gpx',
      ),
      'utf8',
    ),
  );

function look(track: RouteTrack, d: number): { strip: RoadStrip; cam: Camera; shape: RoadShape } {
  const shape = RoadShape.of(track, null, ROAD.halfWidthM)!;
  const pace = new TurnPace();
  pace.at(shape, d - 45, SPEED);
  const cam = cameraFor(track, d, ROAD.riderBaseM, shape, pace.at(shape, d, SPEED));
  anchorCamera(vp, cam, ROAD.riderBaseM);
  const strip = new RoadStrip();
  strip.build(track, vp, cam, shape, ROAD.riderBaseM);
  return { strip, cam, shape };
}

const routes: [string, () => RouteTrack][] = [
  ['with a small loop at the end', () => prepared(makeTurnaround().gpx)],
  ['without one', () => prepared(makeTurnaround(0.01).gpx)],
  ['with the lanes 16 m apart', () => getBuiltinRoute('builtin-flat-out-and-back')!],
  ['recorded in the hills', real],
];

describe.each(routes)('riding back the same road, %s', (_, make) => {
  const track = make();
  const T = turnarounds(track)[0]!.atM;

  it('draws no loop: the way back lies on the way there', () => {
    // Near enough to have the whole turn in view, far enough for the camera to look ahead.
    const { strip } = look(track, T - 60);
    const out = { X: 0, Y: 0, Z: 0 };
    const back = { X: 0, Y: 0, Z: 0 };
    let off = 0;
    for (let u = 1; u <= 45; u += 2) {
      expect(strip.worldAt(T - u, 0, 0, out)).toBe(true);
      expect(strip.worldAt(T + u, 0, 0, back)).toBe(true);
      off = Math.max(off, Math.hypot(out.X - back.X, out.Z - back.Z));
    }
    // Far less than the road is wide (6.2 m).
    expect(off).toBeLessThan(1.5);
    // What was on the right is on the left.
    strip.worldAt(T - 20, 8, 0, out);
    strip.worldAt(T + 20, -8, 0, back);
    expect(Math.hypot(out.X - back.X, out.Z - back.Z)).toBeLessThan(1.5);
    // And there is one road, not two on top of each other.
    const p = createScreenPoint();
    expect(strip.pointAt(vp, look(track, T - 60).cam, T - 20, 5, 0, p)).toBeGreaterThan(0);
    expect(strip.pointAt(vp, look(track, T - 60).cam, T + 20, -5, 0, p)).toBe(0);
    for (let k = 1; k < strip.count; k++)
      if (strip.s[k]! > T + 1 && strip.s[k]! < T + 60) expect(strip.visible[k]).toBe(0);
  });

  it('turns to the left, on to the way back, without a jump', () => {
    let last: { yaw: number; X: number; Z: number } | null = null;
    const first = look(track, T - 25).cam.yaw;
    const at = { X: 0, Y: 0, Z: 0 };
    for (let d = T - 25; d <= T + 25; d += 0.1) {
      const { strip, cam } = look(track, d);
      // The far point in the rider's frame, turned back into the world's: how the rider moves.
      if (!strip.worldAt(Math.max(T, strip.s[0]!), 0, 0, at)) throw new Error('strip');
      const here =
        strip.s[0]! <= T
          ? {
              yaw: cam.yaw,
              X: at.X * Math.cos(cam.yaw) + at.Z * Math.sin(cam.yaw),
              Z: at.Z * Math.cos(cam.yaw) - at.X * Math.sin(cam.yaw),
            }
          : null;
      if (last && here) {
        expect(Math.abs(here.yaw - last.yaw)).toBeLessThan(0.06);
        expect(Math.hypot(here.X - last.X, here.Z - last.Z)).toBeLessThan(0.35);
      }
      last = here;
    }
    expect(Math.abs(look(track, T + 25).cam.yaw - first + Math.PI)).toBeLessThan(0.35);
  });
});

describe('the shape of a route that turns round', () => {
  it('begins a loop on the way out, and turns round at home for the next lap', () => {
    const track = prepared(makeTurnaround().gpx);
    const total = track.totalDistanceM;
    const shape = RoadShape.of(track, null, ROAD.halfWidthM)!;
    expect(shape.turns.map((t) => t.kind)).toEqual(['back', 'back']);
    const yaw = (d: number): number => cameraFor(track, d, 0, shape, 12).yaw;
    // North from the first metre on, not somewhere between the way out and the way home.
    expect(Math.abs(yaw(0))).toBeLessThan(0.05);
    expect(Math.abs(yaw(300) - yaw(0))).toBeLessThan(0.05);
    expect(Math.abs(yaw(total - 100) + Math.PI)).toBeLessThan(0.05);
    expect(Math.abs(yaw(total + 100) + 2 * Math.PI)).toBeLessThan(0.05);
    expect(Math.abs(yaw(2 * total + 100) + 4 * Math.PI)).toBeLessThan(0.1);
    // And the road there runs straight, with nothing left of the turn at home.
    const { strip } = look(track, 5);
    const at = { X: 0, Y: 0, Z: 0 };
    strip.worldAt(5, 0, 0, at);
    const x0 = at.X;
    for (let s = 10; s < 200; s += 10) {
      strip.worldAt(s, 0, 0, at);
      expect(Math.abs(at.X - x0)).toBeLessThan(1);
    }
    // The mean of the turns over a stretch is what adding them up gives, across laps too.
    for (const from of [T0(track) - 20, total - 30, total + 5, 2 * total - 10]) {
      let sum = 0;
      const n = 20_000;
      for (let i = 0; i < n; i++) sum += shape.turnAt(from + ((i + 0.5) / n) * 40);
      expect(shape.meanTurn(from, from + 40)).toBeCloseTo(sum / n, 2);
    }
    expect(routeDistance(track, total + 100)).toBeCloseTo(100);
  });

  it('leaves a hairpin a hairpin', () => {
    const track = syntheticTrack([
      { lengthM: 400 },
      { lengthM: 80, turnDeg: 180 },
      { lengthM: 400 },
    ]);
    expect(RoadShape.of(track, null, ROAD.halfWidthM)).toBeNull();
  });
});

const T0 = (track: RouteTrack): number => turnarounds(track)[0]!.atM;

describe('surroundings on both ways', () => {
  it('has the houses near a turnaround on the way back too, on the other side', () => {
    const { gpx, overpass } = makeTurnaround();
    const track = prepared(gpx);
    const answer = parseOverpassJson(JSON.stringify(overpass));
    if (!answer.ok) throw new Error('overpass');
    const { model } = buildScenery(track, answer.elements, 0);
    const T = T0(track);
    const back = (m: typeof model) => m.buildings.filter((b) => b.alongM > T + 10);
    expect(back(model)).toHaveLength(0); // the gap this is for
    const both = bothWays(model, track);
    const out = both.buildings.filter((b) => b.alongM < T - 10);
    expect(back(both)).toHaveLength(out.length);
    for (const b of out)
      expect(
        back(both).some(
          (q) =>
            Math.abs(q.alongM - (2 * T - b.alongM)) < 1 && Math.abs(q.offsetM + b.offsetM) < 1.5,
        ),
      ).toBe(true);
    const sorted = both.buildings.map((b) => b.alongM);
    expect(sorted).toEqual([...sorted].sort((p, q) => p - q));
    expect(bothWays(model, track)).toBe(both);
    // Nothing is added a second time, nor on a route that never turns round.
    expect(bothWays(both, track).buildings).toHaveLength(both.buildings.length);
    const loop = getBuiltinRoute('builtin-rolling-loop')!;
    const other = { ...model };
    expect(bothWays(other, loop)).toBe(other);
  });
});
