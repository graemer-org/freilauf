import { describe, expect, it } from 'vitest';
import type { RecordedRide } from '@freilauf/session';
import { RIDE_RECAP_VERSION, encodeFit } from '@freilauf/session';
import { isRecordedRide } from '../../../main/validate';
import { RecapTally, buildRecap, companyNames, readRecap } from './recap';

const none = {
  utcOffsetMin: null,
  routeName: null,
  workout: null,
  ghost: null,
  powerUps: null,
  tally: null,
  cheers: null,
  chalkPassed: 0,
  company: null,
};

describe('drafting in the recap', () => {
  it('keeps the time, and groups, turns and the longest stay if there were any', () => {
    const drafting = { timeS: 600, distanceM: 5200, groups: 2, pulls: 1, longestS: 410 };
    expect(readRecap(buildRecap({ ...none, drafting }))?.drafting).toEqual(drafting);
    const friends = { timeS: 90, distanceM: 700, groups: 0, pulls: 0, longestS: 0 };
    expect(buildRecap({ ...none, drafting: friends }).drafting).toEqual({
      timeS: 90,
      distanceM: 700,
    });
    expect(buildRecap({ ...none, drafting: null }).drafting).toBeUndefined();
    expect(readRecap({ v: 1, drafting: { timeS: -3 } })?.drafting).toBeUndefined();
    expect(readRecap({ v: 1, drafting: [] })?.drafting).toBeUndefined();
  });
});

describe('quick events in the recap', () => {
  const events = { seen: 5, made: 3, bestStreak: 2, kinds: { dog: 2, cow: 1 } };
  it('are kept and read back; none seen, nothing stored; damage is dropped', () => {
    const recap = buildRecap({ ...none, events });
    expect(recap.events).toEqual(events);
    expect(readRecap(recap)?.events).toEqual(events);
    expect(buildRecap({ ...none, events: { ...events, seen: 0 } }).events).toBeUndefined();
    expect(readRecap({ v: 1, events: 'x' })?.events).toBeUndefined();
    expect(readRecap({ v: 1 })?.events).toBeUndefined();
  });
});

describe('buildRecap', () => {
  it('a plain ride: the version only (and its local offset)', () => {
    expect(buildRecap(none)).toEqual({ v: RIDE_RECAP_VERSION });
    expect(buildRecap({ ...none, utcOffsetMin: 60 })).toEqual({ v: 1, utcOffsetMin: 60 });
  });

  it('keeps what happened and leaves out zeros', () => {
    const tally = new RecapTally();
    tally.used('bottle');
    tally.used('bottle');
    tally.used('cape');
    tally.returned('bottle'); // an attack that could not land came back
    tally.gave();
    tally.took();
    tally.took();
    const recap = buildRecap({
      utcOffsetMin: -300,
      routeName: '  Lakeside\u0000 Loop ',
      workout: { kind: 'episode', minutes: 42 },
      ghost: { gapS: 12.345, complete: true },
      powerUps: { picked: 5, used: 2, rumble: true },
      tally,
      cheers: { named: 2, anonymous: 0, names: ['Anna', 'Anna', 'Ben'] },
      chalkPassed: 3,
      company: { riders: 2, names: ['Anna'] },
    });
    expect(recap).toEqual({
      v: 1,
      utcOffsetMin: -300,
      routeName: 'Lakeside Loop',
      workout: { kind: 'episode', minutes: 42 },
      ghost: { won: true, gapS: 12.3, complete: true },
      rumble: { feedBags: 5, used: 2, hitsGiven: 1, hitsTaken: 2, items: { bottle: 1, cape: 1 } },
      cheers: { named: 2, anonymous: 0, names: ['Anna', 'Ben'] },
      chalk: { passed: 3 },
      company: { riders: 2, names: ['Anna'] },
    });
  });

  it('a normal ride’s power-ups; a lost ghost race; nothing for zero counts', () => {
    const recap = buildRecap({
      ...none,
      powerUps: { picked: 2, used: 0, rumble: false },
      ghost: { gapS: -4, complete: false },
      cheers: { named: 0, anonymous: 0, names: [] },
      company: { riders: 0, names: [] },
    });
    expect(recap).toEqual({
      v: 1,
      powerUps: { picked: 2, used: 0 },
      ghost: { won: false, gapS: -4, complete: false },
    });
    expect(buildRecap({ ...none, ghost: { gapS: null, complete: false } }).ghost).toBeUndefined();
    expect(
      buildRecap({ ...none, powerUps: { picked: 0, used: 0, rumble: true } }).rumble,
    ).toBeUndefined();
  });
});

describe('readRecap', () => {
  it('reads what buildRecap wrote', () => {
    const recap = buildRecap({
      ...none,
      utcOffsetMin: 60,
      chalkPassed: 2,
      workout: { kind: 'workout', minutes: 30 },
    });
    expect(readRecap(JSON.parse(JSON.stringify(recap)))).toEqual(recap);
  });

  it('tolerates absent, damaged and newer blocks', () => {
    expect(readRecap(undefined)).toBeNull();
    expect(readRecap('x')).toBeNull();
    expect(readRecap([])).toBeNull();
    expect(
      readRecap({
        v: 7,
        future: { anything: true },
        utcOffsetMin: 99_999,
        workout: { kind: 'yoga', minutes: 5 },
        ghost: { gapS: 'fast' },
        rumble: {
          feedBags: -3,
          used: Number.NaN,
          hitsGiven: 2,
          hitsTaken: 1e12,
          items: { 'bad key': 3, bottle: 2.7 },
        },
        cheers: { named: 1, names: ['A'.repeat(100), 3, ''] },
        company: { riders: 0, names: ['x'] },
      }),
    ).toEqual({
      v: 7,
      utcOffsetMin: 840,
      rumble: { feedBags: 0, used: 0, hitsGiven: 2, hitsTaken: 100_000, items: { bottle: 2 } },
      cheers: { named: 1, anonymous: 0, names: ['A'.repeat(40)] },
    });
  });
});

describe('the recap block in a recorded ride', () => {
  const ride: RecordedRide = {
    id: 'r1',
    name: 'Free ride',
    startedAt: Date.UTC(2026, 2, 1, 17),
    riderMassKg: 75,
    ftpW: 220,
    samples: Array.from({ length: 30 }, (_, i) => ({
      timestamp: Date.UTC(2026, 2, 1, 17) + i * 1000,
      elapsedS: i + 1,
      powerW: 200,
      cadenceRpm: 90,
      heartRateBpm: 140,
      speedMps: 9,
      distanceM: (i + 1) * 9,
      gradePercent: 1,
      gear: 12,
    })),
  };

  it('is optional: rides with and without it validate', () => {
    expect(isRecordedRide(ride)).toBe(true);
    expect(isRecordedRide({ ...ride, recap: buildRecap({ ...none, chalkPassed: 1 }) })).toBe(true);
    // A damaged block never makes a ride unreadable.
    expect(isRecordedRide({ ...ride, recap: 'garbage' })).toBe(true);
  });

  it('never changes the FIT file', () => {
    const withRecap = { ...ride, recap: buildRecap({ ...none, chalkPassed: 4, utcOffsetMin: 60 }) };
    expect(encodeFit(withRecap)).toEqual(encodeFit(ride));
  });
});

describe('companyNames', () => {
  const contacts = [
    { name: 'Anna', alias: null, blocked: false },
    { name: 'ben', alias: 'Benni', blocked: false },
    { name: 'Mallory', alias: null, blocked: true },
  ];

  it('names only contacts (by the user’s alias), never strangers or removed riders', () => {
    expect(companyNames(['Anna', 'Ben', 'Stranger', 'Mallory', 'anna'], contacts)).toEqual([
      'Anna',
      'Benni',
    ]);
    expect(companyNames(['Stranger'], contacts)).toEqual([]);
    expect(companyNames([], [])).toEqual([]);
  });
});
