import { describe, expect, it } from 'vitest';
import type { RecordedRide, RideSample } from '@freilauf/session';
import { digestRide, isDigest, localHour, weekdayOfDay } from './digest';

function samples(
  n: number,
  start: number,
  over: (i: number) => Partial<RideSample> = () => ({}),
): RideSample[] {
  return Array.from({ length: n }, (_, i) => ({
    timestamp: start + i * 1000,
    elapsedS: i + 1,
    powerW: 200,
    cadenceRpm: 90,
    heartRateBpm: null,
    speedMps: 10,
    distanceM: (i + 1) * 10,
    gradePercent: 2,
    gear: 12,
    ...over(i),
  }));
}

const START = Date.UTC(2026, 11, 31, 23, 30); // 00:30 on 1 January 2027 in Berlin (+60)

function ride(over: Partial<RecordedRide> = {}): RecordedRide {
  return {
    id: 'ride-a',
    name: 'Free ride',
    startedAt: START,
    riderMassKg: 75,
    samples: samples(1300, START),
    ...over,
  };
}

const ctx = { utcOffsetMin: () => 60 };

describe('digestRide', () => {
  it('an old ride (no FTP, no recap, no route): local day by the computer’s zone, nothing invented', () => {
    const dg = digestRide(ride(), ctx)!;
    expect(dg).toMatchObject({
      id: 'ride-a',
      utcOffsetMin: 60,
      day: '2027-01-01',
      weekday: 4, // a Friday
      hour: 0,
      // Facts are measured between samples: 1300 samples span 1299 s.
      movingS: 1299,
      distanceM: 12_990,
      climbM: 260,
      workKj: 260,
      avgPowerW: 200,
      ftpW: null,
      zonesS: null,
      hr: null,
      route: null,
      recap: null,
    });
    expect(dg.best).toEqual({ p5s: 200, p1m: 200, p5m: 200, p20m: 200 });
    expect(dg.kcal).toBe(259);
    expect(dg.fatG).toBeNull();
    expect(isDigest(dg)).toBe(true);
  });

  it('the recap’s own offset wins: the same instant ridden in New York is New Year’s Eve', () => {
    const dg = digestRide(ride({ recap: { v: 1, utcOffsetMin: -300 } }), ctx)!;
    expect(dg.day).toBe('2026-12-31');
    expect(dg.hour).toBe(18);
    expect(dg.recap).toEqual({ v: 1, utcOffsetMin: -300 });
  });

  it('with FTP: time in zones, fat and carbohydrate; heart rate when there is one', () => {
    const dg = digestRide(
      ride({
        ftpW: 200,
        samples: samples(600, START, (i) => ({
          powerW: i < 300 ? 100 : 260,
          heartRateBpm: 120 + (i % 40),
        })),
      }),
      ctx,
    )!;
    expect(dg.ftpW).toBe(200);
    // 100 W = 50 % FTP → zone 1; 260 W = 130 % → zone 6.
    expect(dg.zonesS).toEqual([300, 0, 0, 0, 0, 300, 0]);
    expect(dg.fatG).toBeGreaterThan(0);
    expect(dg.carbG).toBeGreaterThan(0);
    expect(dg.hr).toEqual({ avg: 140, max: 159 });
  });

  it('a route ride: its name from the recap or the library, and its full time', () => {
    const route = { id: 'lake', lengthM: 13_000, loop: false, offsetsM: [0] };
    const withLib = digestRide(ride({ route }), {
      ...ctx,
      routeName: (id) => (id === 'lake' ? 'Lakeside' : undefined),
    })!;
    expect(withLib.route).toMatchObject({
      id: 'lake',
      name: 'Lakeside',
      lengthM: 13_000,
      windKey: null,
    });
    const withRecap = digestRide(ride({ route, recap: { v: 1, routeName: 'Stored name' } }), ctx)!;
    expect(withRecap.route?.name).toBe('Stored name');
    const windy = digestRide(
      ride({ route: { ...route, weather: { key: '2025-06-14T09:12', label: '14 June 2025' } } }),
      ctx,
    )!;
    expect(windy.route?.windKey).toBe('2025-06-14T09:12');
  });

  it('a ride without a start time is skipped', () => {
    expect(digestRide(ride({ startedAt: Number.NaN, samples: [] }), ctx)).toBeNull();
  });

  it('local time helpers', () => {
    expect(weekdayOfDay('2026-12-07')).toBe(0); // Monday
    expect(weekdayOfDay('2026-12-06')).toBe(6); // Sunday
    expect(localHour(Date.UTC(2026, 0, 1, 23, 59), 120)).toBe(1);
    expect(localHour(Date.UTC(2026, 0, 1, 2, 0), -300)).toBe(21);
  });
});
