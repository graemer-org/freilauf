/**
 * Turns at junctions: the geometry of the turn, what stays as it was, and the camera through it.
 */
import type { SceneryJunction } from '@freilauf/routes';
import { describe, expect, it } from 'vitest';
import { cameraFor, CAMERA, createScreenPoint, RoadStrip, viewportFor } from './roadMath';
import {
  buildTurns,
  cameraTurn,
  insideReach,
  onJunction,
  paceFor,
  planPoint,
  profileAt,
  RoadShape,
  TurnPace,
} from './roadTurns';
import { headingAt } from './routeSample';
import { syntheticTrack } from './testTrack';

const DEG = Math.PI / 180;

/** The smoothing an import gives a heading (packages/routes/src/build.ts), Gaussian, 10 m. */
function smoothed(h: readonly number[], loop: boolean): number[] {
  const n = h.length;
  const lap = loop ? h[n - 1]! - h[0]! : 0;
  const at = (i: number): number => {
    if (!loop) return h[Math.max(0, Math.min(n - 1, i))]!;
    const m = n - 1;
    const laps = Math.floor(i / m);
    return h[i - laps * m]! + laps * lap;
  };
  return h.map((_, i) => {
    let sum = 0;
    let w = 0;
    for (let j = -4; j <= 4; j++) {
      const g = Math.exp(-(j * j) / 2);
      sum += at(i + j) * g;
      w += g;
    }
    return sum / w;
  });
}

/** Straight roads meeting at corners, smoothed as an import smooths them. */
function cornered(legs: readonly { lengthM: number; turnDeg?: number }[], loop = false) {
  const t = syntheticTrack(
    legs.flatMap((l) => [{ lengthM: 10, turnDeg: l.turnDeg ?? 0 }, { lengthM: l.lengthM - 10 }]),
    { loop },
  );
  t.headingRad = smoothed(t.headingRad, loop);
  return t;
}
const junction = (alongM: number, turnDeg: number, over: Partial<SceneryJunction> = {}) =>
  ({
    alongM,
    kind: 'crossing',
    turnDeg,
    exitM: 0,
    major: true,
    name: 'K 1',
    arms: [arm(turnDeg, true), arm(0), arm(turnDeg > 0 ? -90 : 90)],
    ...over,
  }) satisfies SceneryJunction;
function arm(bearingDeg: number, continues = false) {
  return {
    bearingDeg,
    continues,
    angleDeg: bearingDeg,
    widthM: 6,
    lengthM: 60,
    road: 'tertiary' as const,
    name: '',
    ref: '',
  };
}

const square = cornered([{ lengthM: 300 }, { lengthM: 300, turnDeg: 90 }]);

describe('which junctions become turns', () => {
  it('takes corners above the threshold and leaves the rest a bend', () => {
    expect(buildTurns(square, [junction(300, 90)], 3.1)).toHaveLength(1);
    expect(buildTurns(square, [junction(300, 10)], 3.1)).toHaveLength(0);
    expect(buildTurns(square, null, 3.1)).toEqual([]);
    expect(RoadShape.of(square, null, 3.1)).toBeNull();
    expect(RoadShape.of(square, [], 3.1)).toBeNull();
    // A junction in a long bend is not a corner.
    const bend = syntheticTrack([
      { lengthM: 300 },
      { lengthM: 120, turnDeg: 60 },
      { lengthM: 300 },
    ]);
    expect(buildTurns(bend, [junction(360, 60)], 3.1)).toHaveLength(0);
    // Nor one where the track turns the other way than the junction says.
    expect(buildTurns(square, [junction(300, -90)], 3.1)).toHaveLength(0);
  });

  it('centres the arc on the corner and keeps its angle', () => {
    for (const deg of [90, -90, 35, 130, -160]) {
      const t = cornered([{ lengthM: 300 }, { lengthM: 300, turnDeg: deg }]);
      const [turn] = buildTurns(t, [junction(296, deg)], 3.1);
      expect(turn!.angle / DEG).toBeCloseTo(deg, -1);
      expect(Math.abs(turn!.atM - 305)).toBeLessThan(8);
      expect(turn!.kind).toBe('corner');
    }
  });
});

describe('the heading as laid out', () => {
  it('is the track itself outside the turns, straight before and after the arc', () => {
    const shape = RoadShape.of(square, [junction(300, 90)], 3.1)!;
    const [t] = shape.turns;
    for (const s of [0, 100, t!.fromM - 1, t!.toM + 1, 500, 600])
      expect(shape.headingAt(s)).toBeCloseTo(headingAt(square, s), 9);
    // No bending ahead of the corner …
    expect(shape.headingAt(t!.atM - 6) / DEG).toBeCloseTo(0, 0);
    expect(headingAt(square, t!.atM - 6) / DEG).toBeGreaterThan(15);
    // … nor after it.
    expect(shape.headingAt(t!.atM + 6) / DEG).toBeCloseTo(90, 0);
  });

  it('is continuous and only ever turns one way through a corner', () => {
    for (const deg of [90, -90, 150]) {
      const track = cornered([{ lengthM: 300 }, { lengthM: 300, turnDeg: deg }]);
      const shape = RoadShape.of(track, [junction(300, deg)], 3.1)!;
      let last = shape.headingAt(200);
      for (let s = 200; s <= 400; s += 0.25) {
        const h = shape.headingAt(s);
        expect(Math.abs(h - last)).toBeLessThan(0.06);
        expect((h - last) * Math.sign(deg)).toBeGreaterThan(-1e-3);
        last = h;
      }
    }
  });

  it('goes on over the laps of a loop', () => {
    const loop = cornered(
      [200, 200, 200, 200].map((lengthM) => ({ lengthM, turnDeg: 90 })),
      true,
    );
    const shape = RoadShape.of(loop, [junction(200, 90), junction(400, 90)], 3.1)!;
    for (const s of [100, 300, 700, 900, 1100, 1700, 2500])
      expect(shape.headingAt(s)).toBeCloseTo(headingAt(loop, s), 6);
    for (let s = 1; s < 2400; s += 0.5)
      expect(Math.abs(shape.headingAt(s) - shape.headingAt(s - 0.5))).toBeLessThan(0.12);
    // The mean is the mean, also across the end of a lap.
    for (const [a, b] of [
      [190, 215],
      [790, 1010],
      [1590, 1810],
    ] as const) {
      let sum = 0;
      const n = 4000;
      for (let i = 0; i < n; i++) sum += shape.turnAt(a + ((i + 0.5) * (b - a)) / n);
      expect(shape.meanTurn(a, b)).toBeCloseTo(sum / n, 2);
    }
  });
});

describe('roundabouts', () => {
  const ahead = syntheticTrack([{ lengthM: 700 }]);
  const j = junction(300, 0, { kind: 'roundabout', exitM: 40, arms: [arm(0, true), arm(90)] });

  it('goes off to the right, round to the left and off to the right again', () => {
    const [t] = buildTurns(ahead, [j], 3.1);
    expect(t!.kind).toBe('ring');
    expect(t!.ring!.clockwise).toBe(false);
    const h = (f: number) =>
      profileAt(t!, t!.knots[0]![0] + f * (t!.knots[3]![0] - t!.knots[0]![0]));
    expect(h(0.2)).toBeGreaterThan(0.3);
    expect(h(0.8)).toBeLessThan(-0.3);
    expect(h(1)).toBeCloseTo(t!.angle, 6);
    // On the ring, the road keeps its distance from the middle.
    for (const f of [0, 0.3, 0.7, 1]) {
      const s = t!.knots[1]![0] + f * (t!.knots[2]![0] - t!.knots[1]![0]);
      const p = planPoint(t!, s);
      expect(Math.hypot(p.x - t!.ring!.x, p.z - t!.ring!.z)).toBeCloseTo(t!.ring!.radiusM, 1);
    }
    // The way out runs in line with the way in, past the middle.
    const end = planPoint(t!, t!.knots[3]![0]);
    expect(Math.abs(end.x)).toBeLessThan(1);
  });
});

describe('the camera through a turn', () => {
  it('turns steadily, without a jump, and is straight again on both sides', () => {
    for (const deg of [90, -90, 35, 140]) {
      const track = cornered([{ lengthM: 300 }, { lengthM: 300, turnDeg: deg }]);
      const shape = RoadShape.of(track, [junction(300, deg)], 3.1)!;
      for (const v of [3, 8, 16]) {
        const pace = paceFor(v);
        const yaw = (d: number) => cameraFor(track, d, 1.35, shape, pace).yaw;
        let last = yaw(230);
        for (let d = 230; d < 390; d += 0.2) {
          const y = yaw(d);
          expect(Math.abs(y - last)).toBeLessThan(0.07);
          expect((y - last) * Math.sign(deg)).toBeGreaterThan(-2e-3);
          last = y;
        }
        const at = shape.turns[0]!.atM;
        expect(Math.abs(cameraTurn(shape, at - 25, pace))).toBeLessThan(1e-6);
        expect(cameraTurn(shape, at + 25, pace)).toBeCloseTo(shape.turns[0]!.angle, 6);
      }
    }
  });

  it('turns faster over the ground the slower one rides, and holds its pace in the turn', () => {
    expect(paceFor(2)).toBeLessThan(paceFor(12));
    const shape = RoadShape.of(square, [junction(300, 90)], 3.1)!;
    const at = shape.turns[0]!.atM;
    const p = new TurnPace();
    const before = p.at(shape, at - 50, 12);
    expect(p.at(shape, at, 0)).toBe(before);
    expect(p.at(shape, at + 80, 2)).not.toBe(before);
  });
});

describe('the strip with a turn', () => {
  const vp = viewportFor(1200, 700);
  const built = (d: number, shape: RoadShape | null, track = square) => {
    const cam = cameraFor(track, d, 1.35, shape);
    const strip = new RoadStrip();
    strip.build(track, vp, cam, shape, 1.35);
    return { cam, strip };
  };

  it('is exactly the old strip where no turn is near', () => {
    const long = cornered([{ lengthM: 900 }, { lengthM: 1200, turnDeg: 90 }]);
    const shape = RoadShape.of(long, [junction(900, 90)], 3.1)!;
    for (const d of [100, 1100]) {
      const a = built(d, null, long);
      const b = built(d, shape, long);
      expect(b.strip.turned).toBe(false);
      expect([...b.strip.X.slice(0, b.strip.count)]).toEqual(
        [...a.strip.X.slice(0, a.strip.count)].map((v) => expect.closeTo(v, 9)),
      );
    }
  });

  it('runs straight up to the corner and squarely off after it', () => {
    const shape = RoadShape.of(square, [junction(300, 90)], 3.1)!;
    const at = shape.turns[0]!.atM;
    const { strip } = built(at - 60, shape);
    expect(strip.turned).toBe(true);
    const w = { X: 0, Y: 0, Z: 0 };
    strip.worldAt(at - 8, 0, 0, w);
    expect(Math.abs(w.X)).toBeLessThan(0.6);
    expect(w.Z).toBeCloseTo(52, 0);
    const z0 = (strip.worldAt(at + 10, 0, 0, w), w.Z);
    strip.worldAt(at + 60, 0, 0, w);
    expect(Math.abs(w.Z - z0)).toBeLessThan(3);
    expect(w.X).toBeGreaterThan(50);
  });

  it('keeps the rider in place and moves everything a little at a time', () => {
    const shape = RoadShape.of(square, [junction(300, 90)], 3.1)!;
    const at = shape.turns[0]!.atM;
    const p = createScreenPoint();
    let last: number[] | null = null;
    for (let d = at - 40; d < at + 40; d += 0.25) {
      const { cam, strip } = built(d, shape);
      expect(strip.pointAt(vp, cam, d, 1.35, 0, p)).toBeGreaterThan(0);
      const rider = p.x;
      expect(p.depth).toBeCloseTo(CAMERA.backM, 0);
      strip.pointAt(vp, cam, d + 9, 0, 0, p);
      const now = [rider, p.x];
      if (last) {
        expect(Math.abs(now[0]! - last[0]!)).toBeLessThan(0.6);
        expect(Math.abs(now[1]! - last[1]!)).toBeLessThan(60);
      }
      last = now;
    }
  });
});

describe('what may stand at a turn', () => {
  const [t] = buildTurns(square, [junction(300, 90)], 3.1);
  it('shares the inside of the corner between the two roads', () => {
    expect(insideReach(t!, t!.atM - 20, 1)).toBeCloseTo(20, 0);
    expect(insideReach(t!, t!.atM - 20, -1)).toBe(Infinity);
  });
  it('knows the roads of the junction', () => {
    // On the road straight ahead, and on the one to the left.
    expect(onJunction(t!, t!.atM + 3, -15, 1)).toBe(true);
    expect(onJunction(t!, t!.atM - 1, -10, 1)).toBe(true);
    expect(onJunction(t!, t!.atM - 25, -8, 1)).toBe(false);
    // On the road the rider turns into, seen from the one before it.
    expect(onJunction(t!, t!.atM - 4, 12, 3)).toBe(true);
    expect(onJunction(t!, t!.atM - 30, 6, 1)).toBe(false);
  });
});
