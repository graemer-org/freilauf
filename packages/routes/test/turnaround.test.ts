import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RawPoint, RouteTrack } from '../src/index';
import {
  getBuiltinRoute,
  mapLine,
  parseGpx,
  pointAt,
  prepareRoute,
  turnarounds,
  unproject,
} from '../src/index';

type Place = [x: number, y: number, ele?: number];

/** A route through the places, with a point every `spacingM` (0: only the places). */
function route(places: Place[], spacingM: number): RouteTrack {
  const at = (x: number, y: number, ele: number): RawPoint => ({
    ...unproject({ lat0: 48, lon0: 11 }, x, y),
    ele,
  });
  const points: RawPoint[] = [];
  places.forEach(([x, y, e = 500], i) => {
    const [x0, y0, e0 = 500] = places[i - 1] ?? places[0]!;
    const n = spacingM > 0 ? Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / spacingM)) : 1;
    for (let k = 1; k <= n; k++)
      points.push(at(x0 + ((x - x0) * k) / n, y0 + ((y - y0) * k) / n, e0 + ((e - e0) * k) / n));
  });
  const r = prepareRoute({ name: 'Test', points, hasElevation: true, waypoints: [] } as never);
  if (!r.ok) throw new Error(r.errors.join());
  return r.track;
}

const OUT: Place[] = [
  [0, 0, 500],
  [0, 400, 508],
  [150, 800, 516],
  [150, 1203, 524],
];
const outAndBack: Place[] = [...OUT, ...[...OUT].reverse().slice(1)];
const lengthOut = 400 + Math.hypot(150, 400) + 403;

describe('turnarounds', () => {
  it.each([
    ['dense', 5],
    ['sparse', 100],
    ['only the corners', 0],
  ])('finds where an out-and-back turns round (%s points)', (_, spacing) => {
    const track = route(outAndBack, spacing);
    const found = turnarounds(track);
    // The far point, and home, where the next lap sets out along the same road.
    expect(found).toHaveLength(2);
    expect(found[0]!.atM).toBeGreaterThan(lengthOut - 2);
    expect(found[0]!.atM).toBeLessThan(lengthOut + 2);
    expect(Math.abs(found[1]!.atM - track.totalDistanceM)).toBeLessThan(2);
    // It is a hint only: the route is as long and as high as before.
    expect(Math.abs(track.totalDistanceM - 2 * lengthOut)).toBeLessThan(3);
    for (const u of [50, 200, 700]) {
      const a = pointAt(track, found[0]!.atM - u);
      const b = pointAt(track, found[0]!.atM + u);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(2);
    }
  });

  it('finds the one of a route that ends somewhere else', () => {
    const track = route([...OUT, [150, 800, 516], [900, 800, 516]], 20);
    expect(track.loop).toBe(false);
    expect(turnarounds(track)).toHaveLength(1);
    expect(Math.abs(turnarounds(track)[0]!.atM - lengthOut)).toBeLessThan(2);
  });

  it('takes the small loop at the end off the map, and nothing else', () => {
    // Round a car park 16 m wide, then back on the other lane.
    const loop: Place[] = Array.from({ length: 13 }, (_, i) => {
      const a = (i / 12) * 2 * Math.PI;
      return [100 + 8 * Math.sin(a), 1000 + 12 - 12 * Math.cos(a)];
    });
    const track = route([[100, 0], ...loop, [96, 0]], 5);
    const [t] = turnarounds(track);
    expect(t).toBeDefined();
    const width = (x: readonly number[]): number => {
      const near = x.filter((_, i) => Math.abs(i * track.stepM - t!.atM) < 25);
      return Math.max(...near) - Math.min(...near);
    };
    const line = mapLine(track);
    expect(width(track.x)).toBeGreaterThan(9);
    expect(width(line.x)).toBeLessThan(4);
    const k = Math.round(500 / track.stepM);
    expect([line.x[k], line.y[k]]).toEqual([track.x[k], track.y[k]]);
  });

  it('leaves hairpins, corners and loops alone', () => {
    const bend = (r: number, x: number, y: number, e: number): Place[] =>
      Array.from({ length: 19 }, (_, i) => {
        const a = (i / 18) * Math.PI;
        return [x + r - r * Math.cos(a), y + r * Math.sin(a), e];
      });
    // A mountain road: up, round a bend of 8 m, and up again beside itself.
    const climb = route([[-300, 0, 500], [0, 0, 500], ...bend(8, 0, 500, 540), [16, 0, 580]], 5);
    expect(turnarounds(climb)).toEqual([]);
    // The same on the level, but the legs run apart.
    const apart = route([[0, 0], ...bend(8, 0, 500, 500), [140, 0]], 5);
    expect(turnarounds(apart)).toEqual([]);
    const wide = route([[0, 0], ...bend(14, 0, 500, 500), [28, 0]], 5);
    expect(turnarounds(wide)).toEqual([]);
    expect(mapLine(wide)).toBe(wide);
    for (const id of ['builtin-rolling-loop', 'builtin-steady-climb', 'builtin-punchy-circuit'])
      expect(turnarounds(getBuiltinRoute(id)!)).toEqual([]);
  });

  it('knows the real out-and-back and the built-in one', () => {
    const file = path.resolve(import.meta.dirname, '../fixtures/isar-ursprung.gpx');
    const raw = parseGpx(readFileSync(file, 'utf8'));
    if (!raw.ok) throw new Error('fixture');
    const prepared = prepareRoute(raw.track);
    if (!prepared.ok) throw new Error('fixture');
    const real = turnarounds(prepared.track).map((t) => Math.round(t.atM));
    expect(real[0]).toBe(48_902);
    expect(real.at(-1)).toBe(Math.round(prepared.track.totalDistanceM));
    expect(real).toHaveLength(2);
    expect(turnarounds(getBuiltinRoute('builtin-flat-out-and-back')!)).toHaveLength(2);
  });
});
