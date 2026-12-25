import { describe, expect, it } from 'vitest';
import type { RideRecap } from '@freilauf/session';
import type { RideDigest } from './digest';
import { computeWrap } from './stats';
import { testDigest as d } from './testDigest';

const Y2026 = { kind: 'year', year: 2026 } as const;
const TODAY = '2027-01-10';

const route = (id: string, over: Partial<NonNullable<RideDigest['route']>> = {}) => ({
  id,
  name: id.toUpperCase(),
  lengthM: 20_000,
  fullTimeS: null,
  windKey: null,
  ...over,
});

const recap = (r: Partial<RideRecap>): RideRecap => ({ v: 1, ...r });

describe('computeWrap: totals and records', () => {
  const rides = [
    d('2026-01-05T07:00', {
      movingS: 1800,
      distanceM: 15_000,
      climbM: 100,
      workKj: 300,
      kcal: 299,
    }),
    d('2026-01-05T18:00', {
      movingS: 3600,
      distanceM: 32_000,
      climbM: 450,
      workKj: 650,
      kcal: 648,
    }),
    d('2026-03-10T18:00', {
      movingS: 7200,
      distanceM: 61_000,
      climbM: 300,
      workKj: 1300,
      kcal: null,
    }),
    d('2026-07-01T19:00', { movingS: 2400, distanceM: 20_000, climbM: 0, workKj: 400, kcal: 398 }),
    // Another year: never counted.
    d('2025-12-31T10:00', { movingS: 99_999, distanceM: 999_999 }),
  ];
  const s = computeWrap(rides, Y2026, TODAY);

  it('adds up the period only', () => {
    expect(s.rides).toBe(4);
    expect(s.activeDays).toBe(3);
    expect(s.totals).toMatchObject({
      movingS: 15_000,
      distanceM: 128_000,
      climbM: 850,
      workKj: 2650,
      kcal: 299 + 648 + 398,
    });
    expect(s.label).toBe('2026');
    expect(s.soFar).toBe(false);
    expect(s.few).toBe(false);
  });

  it('finds the longest ride and the biggest climbing day (rides of a day together)', () => {
    expect(s.longestRide).toMatchObject({ day: '2026-03-10', movingS: 7200 });
    expect(s.biggestClimbDay).toEqual({ day: '2026-01-05', climbM: 550, rides: 2 });
  });

  it('knows the busiest month of a year', () => {
    expect(s.months).toHaveLength(12);
    expect(s.busiestMonth).toEqual({ month: 3, movingS: 7200, rides: 1 });
  });

  it('labels a running period "so far"', () => {
    expect(computeWrap(rides, Y2026, '2026-12-06')).toMatchObject({
      label: '2026 so far',
      soFar: true,
    });
  });

  it('leaves kcal null when no ride had an estimate', () => {
    const t = computeWrap([d('2026-02-01', { kcal: null, fatG: null, carbG: null })], Y2026, TODAY);
    expect(t.totals.kcal).toBeNull();
    expect(t.totals.fatG).toBeNull();
  });
});

describe('computeWrap: time zones and year boundaries', () => {
  it('counts a ride by its local day: New Year’s Eve 23:30 UTC is 1 January in Berlin', () => {
    const utc = Date.UTC(2026, 11, 31, 23, 30);
    const ride = d('2027-01-01T00:30', {}, 60);
    expect(ride.startedAt).toBe(utc);
    expect(computeWrap([ride], Y2026, TODAY).rides).toBe(0);
    expect(computeWrap([ride], { kind: 'year', year: 2027 }, TODAY).rides).toBe(1);
    // The same instant ridden in New York is still 2026.
    const ny = { ...ride, utcOffsetMin: -300, day: '2026-12-31', hour: 18 };
    expect(computeWrap([ny], Y2026, TODAY).rides).toBe(1);
  });

  it('uses each ride’s own hour of the day for the rhythm', () => {
    const s = computeWrap(
      [d('2026-05-01T06:15', {}, 120), d('2026-05-02T06:40', {}, -420), d('2026-05-04T20:00')],
      Y2026,
      TODAY,
    );
    expect(s.hours[6]).toBe(2);
    expect(s.hours[20]).toBe(1);
    expect(s.favouriteHour).toBe(6);
    // 1 May 2026 is a Friday, 2 May a Saturday, 4 May a Monday.
    expect(s.weekdays).toEqual([1, 0, 0, 0, 1, 1, 0]);
  });

  it('months are calendar months in local time', () => {
    const s = computeWrap(
      [d('2026-03-01T00:10', {}, 60)],
      { kind: 'month', year: 2026, month: 3 },
      TODAY,
    );
    expect(s.rides).toBe(1);
    expect(s.label).toBe('March 2026');
    expect(s.months).toBeNull();
  });
});

describe('computeWrap: streaks', () => {
  it('finds the longest run of days and of ISO weeks', () => {
    const days = ['2026-02-01', '2026-02-02', '2026-02-03', '2026-02-05', '2026-02-06'];
    const s = computeWrap(
      [...days.map((x) => d(`${x}T18:00`)), d('2026-02-03T07:00'), d('2026-02-20T18:00')],
      Y2026,
      TODAY,
    );
    expect(s.streakDays).toEqual({ length: 3, from: '2026-02-01', to: '2026-02-03' });
    // 1 Feb is a Sunday (week 5); 2–6 Feb week 6; 20 Feb week 8.
    expect(s.streakWeeks).toEqual({ length: 2, from: '2026-W05', to: '2026-W06' });
  });

  it('a streak across New Year is cut at the period’s edge', () => {
    const s = computeWrap(
      [d('2025-12-30'), d('2025-12-31'), d('2026-01-01'), d('2026-01-02')],
      Y2026,
      TODAY,
    );
    expect(s.streakDays?.length).toBe(2);
    expect(s.streakDays?.from).toBe('2026-01-01');
  });

  it('a single ride is a streak of one (the card leaves it out)', () => {
    const s = computeWrap([d('2026-04-04')], Y2026, TODAY);
    expect(s.streakDays?.length).toBe(1);
  });
});

describe('computeWrap: routes', () => {
  const rides = [
    d('2025-06-01', { route: route('lake') }),
    d('2026-01-10', { route: route('lake', { fullTimeS: 2400 }) }),
    d('2026-02-10', { route: route('lake', { fullTimeS: 2300 }) }),
    d('2026-03-10', { route: route('lake', { fullTimeS: 2350 }) }),
    d('2026-04-10', { route: route('ridge', { lengthM: 10_000, fullTimeS: 1000 }) }),
    d('2026-05-10', { route: route('ridge', { lengthM: 10_000, fullTimeS: 1200, windKey: 'w1' }) }),
    d('2026-06-10', { route: route('ridge', { lengthM: 10_000, fullTimeS: 1100, windKey: 'w1' }) }),
    d('2026-07-10', { route: route('coast') }),
  ];
  const s = computeWrap(rides, Y2026, TODAY);

  it('the favourite route is the one ridden most (at least twice)', () => {
    expect(s.favouriteRoute).toMatchObject({ routeId: 'lake', name: 'LAKE', rides: 3 });
    expect(
      computeWrap([d('2026-01-01', { route: route('x') })], Y2026, TODAY).favouriteRoute,
    ).toBeNull();
  });

  it('the fastest full ride is the best average speed over a whole route', () => {
    expect(s.fastestRouteRide).toMatchObject({ routeId: 'ridge', timeS: 1000, speedMps: 10 });
  });

  it('new best times count per route and wind; routes ridden earlier are not "discovered"', () => {
    // lake: 2300 beat 2400. ridge (no wind): first time only. ridge with wind w1: 1100 beat 1200.
    expect(s.routeBests).toBe(2);
    expect(s.routesDiscovered.count).toBe(2);
    expect(s.routesDiscovered.names).toEqual(['RIDGE', 'COAST']);
    expect(s.distinctRoutes).toBe(3);
    expect(s.windRides).toBe(2);
  });
});

describe('computeWrap: power, FTP, heart rate and zones', () => {
  it('takes the best of the period per duration, with its day, and new personal bests', () => {
    const s = computeWrap(
      [
        d('2025-11-01', { best: { p5s: 900, p1m: 400, p5m: 300, p20m: 240 } }),
        d('2026-02-01', { best: { p5s: 800, p1m: 420, p5m: 290, p20m: null } }),
        d('2026-06-01', { best: { p5s: 850, p1m: 410, p5m: 310, p20m: 250 } }),
      ],
      Y2026,
      TODAY,
    );
    expect(s.bests).toEqual({
      p5s: { powerW: 850, day: '2026-06-01' },
      p1m: { powerW: 420, day: '2026-02-01' },
      p5m: { powerW: 310, day: '2026-06-01' },
      p20m: { powerW: 250, day: '2026-06-01' },
    });
    expect(s.newPowerBests).toEqual(['p1m', 'p5m', 'p20m']);
  });

  it('follows the FTP stored with the rides', () => {
    const s = computeWrap(
      [
        d('2026-01-01', { ftpW: 200 }),
        d('2026-02-01'),
        d('2026-03-01', { ftpW: 200 }),
        d('2026-04-01', { ftpW: 214 }),
      ],
      Y2026,
      TODAY,
    );
    expect(s.ftp).toEqual({
      first: 200,
      last: 214,
      changes: [
        { day: '2026-01-01', ftpW: 200 },
        { day: '2026-04-01', ftpW: 214 },
      ],
    });
    expect(computeWrap([d('2026-01-01')], Y2026, TODAY).ftp).toBeNull();
  });

  it('averages power by time and shows a trend with enough rides', () => {
    const rides = [150, 150, 160, 180, 190, 200].map((w, i) =>
      d(`2026-0${i + 1}-01`, { avgPowerW: w, npW: w + 10 }),
    );
    const s = computeWrap(rides, Y2026, TODAY);
    expect(s.power).toEqual({ avgW: 172, npW: 182, trend: { fromW: 153, toW: 190 } });
    expect(computeWrap(rides.slice(0, 3), Y2026, TODAY).power?.trend).toBeNull();
  });

  it('heart rate and zones only when rides have them', () => {
    const s = computeWrap(
      [
        d('2026-01-01', {
          hr: { avg: 140, max: 170 },
          movingS: 3600,
          zonesS: [10, 20, 30, 40, 0, 0, 0],
        }),
        d('2026-01-02', {
          hr: { avg: 130, max: 180 },
          movingS: 1800,
          zonesS: [1, 1, 1, 1, 1, 1, 1],
        }),
        d('2026-01-03'),
      ],
      Y2026,
      TODAY,
    );
    expect(s.heartRate).toEqual({ avgBpm: 137, maxBpm: 180, rides: 2 });
    expect(s.zonesS).toEqual([11, 21, 31, 41, 1, 1, 1]);
    const none = computeWrap([d('2026-01-03')], Y2026, TODAY);
    expect(none.heartRate).toBeNull();
    expect(none.zonesS).toBeNull();
  });
});

describe('computeWrap: recap counters', () => {
  const rides = [
    d('2026-01-01', { recap: recap({ ghost: { won: true, gapS: 12.5, complete: true } }) }),
    d('2026-01-02', { recap: recap({ ghost: { won: true, gapS: 40, complete: true } }) }),
    d('2026-01-03', { recap: recap({ ghost: { won: false, gapS: -3, complete: false } }) }),
    d('2026-01-04', {
      recap: recap({
        rumble: { feedBags: 4, used: 3, hitsGiven: 2, hitsTaken: 1, items: { bottle: 2, cape: 1 } },
        company: { riders: 2, names: ['Anna', 'Ben'] },
        cheers: { named: 2, anonymous: 1, names: ['Anna'] },
      }),
    }),
    d('2026-01-05', {
      recap: recap({
        rumble: { feedBags: 2, used: 2, hitsGiven: 0, hitsTaken: 3, items: { hornets: 2 } },
        company: { riders: 1, names: ['Ben'] },
        cheers: { named: 0, anonymous: 4 },
        chalk: { passed: 3 },
        events: { seen: 3, made: 2, bestStreak: 2, kinds: { cow: 2 } },
      }),
    }),
    d('2026-01-06', {
      recap: recap({
        workout: { kind: 'episode', minutes: 42 },
        powerUps: { picked: 3, used: 2 },
        events: { seen: 6, made: 4, bestStreak: 3, kinds: { dog: 3, cow: 1 } },
        cheers: { named: 1, anonymous: 0, names: ['Chiara'] },
      }),
    }),
    d('2026-01-07', { recap: recap({ workout: { kind: 'ftpTest', minutes: 25 } }) }),
    d('2026-01-08', { recap: recap({ workout: { kind: 'episode', minutes: 30 } }) }),
    // An older ride without the block.
    d('2026-01-09'),
  ];
  const s = computeWrap(rides, Y2026, TODAY, { chalkWritten: 2 });

  it('ghost duels: won, lost and the biggest margin', () => {
    expect(s.ghost).toEqual({ won: 2, lost: 1, bestMarginS: 40 });
  });

  it('Rumble: rides, hits both ways, feed bags and the favourite item', () => {
    expect(s.rumble).toEqual({
      rides: 2,
      feedBags: 6,
      used: 5,
      hitsGiven: 2,
      hitsTaken: 4,
      favouriteItem: { kind: 'bottle', uses: 2 },
    });
    expect(s.powerUps).toEqual({ rides: 1, picked: 3, used: 2 });
  });

  it('quick events: seen, made, the best streak and the favourite', () => {
    expect(s.events).toEqual({
      rides: 2,
      seen: 9,
      made: 6,
      bestStreak: 3,
      favourite: { kind: expect.stringMatching(/dog|cow/), made: 3 },
    });
  });

  it('cheers, chalk and company with the people seen most', () => {
    expect(s.cheers).toEqual({ named: 3, anonymous: 5, top: { name: 'Anna', rides: 1 } });
    expect(s.chalk).toEqual({ passed: 3, written: 2 });
    expect(s.company).toEqual({ rides: 2, top: { name: 'Ben', rides: 2 } });
  });

  it('episode workouts apart from other workouts', () => {
    expect(s.episodes).toEqual({ rides: 2, minutes: 72 });
    expect(s.workouts).toEqual({ rides: 1, minutes: 25 });
    expect(s.ridesWithoutRecap).toBe(1);
  });

  it('old rides without the block: every counter absent, nothing crashes', () => {
    const old = computeWrap([d('2026-01-01'), d('2026-02-01')], Y2026, TODAY);
    expect(old).toMatchObject({
      ghost: null,
      rumble: null,
      powerUps: null,
      events: null,
      cheers: null,
      chalk: null,
      company: null,
      episodes: null,
      workouts: null,
      routeBests: 0,
      ridesWithoutRecap: 2,
    });
  });
});

describe('computeWrap: drafting', () => {
  const rides = [
    d('2026-01-01', { route: route('a', { fullTimeS: 2000 }) }),
    d('2026-01-02', {
      route: route('a', { fullTimeS: 1700, drafted: true }),
      recap: recap({
        ghost: { won: true, gapS: 60, complete: true },
        drafting: { timeS: 600, distanceM: 5000, groups: 2, pulls: 1, longestS: 400 },
      }),
    }),
    d('2026-01-03', {
      route: route('a', { fullTimeS: 1900 }),
      recap: recap({ drafting: { timeS: 120, distanceM: 900 } }),
    }),
  ];
  it('adds up, and never mixes drafted times or duels with the others', () => {
    const s = computeWrap(rides, Y2026, TODAY);
    expect(s.drafting).toEqual({
      rides: 2,
      timeS: 720,
      distanceM: 5900,
      groups: 2,
      pulls: 1,
      longestS: 400,
    });
    // The best of the rides alone went from 2000 to 1900 s; the drafted one stands for itself.
    expect(s.routeBests).toBe(1);
    expect(s.ghost).toBeNull();
    expect(computeWrap(rides.slice(0, 1), Y2026, TODAY).drafting).toBeNull();
  });
});

describe('computeWrap: few and no rides', () => {
  it('1–3 rides are the short version without a rider type', () => {
    const s = computeWrap([d('2026-01-01'), d('2026-01-03')], Y2026, TODAY);
    expect(s.few).toBe(true);
    expect(s.persona).toBeNull();
  });

  it('no rides: zeros and nulls, no crash', () => {
    const s = computeWrap([], Y2026, TODAY);
    expect(s.rides).toBe(0);
    expect(s.few).toBe(false);
    expect(s.longestRide).toBeNull();
    expect(s.streakDays).toBeNull();
    expect(s.busiestMonth).toBeNull();
    expect(s.comparisons.headline).toBeNull();
  });

  it('is deterministic whatever order the history comes in', () => {
    const rides = [
      d('2026-01-01'),
      d('2026-01-02', { climbM: 900 }),
      d('2026-03-01'),
      d('2026-03-02'),
    ];
    expect(computeWrap([...rides].reverse(), Y2026, TODAY)).toEqual(
      computeWrap(rides, Y2026, TODAY),
    );
  });

  it('handles thousands of rides', () => {
    const many: RideDigest[] = [];
    for (let i = 0; i < 4000; i++) {
      const day = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      many.push(d(`${day}T18:00`, { route: route(`r${i % 9}`, { fullTimeS: 2000 - (i % 50) }) }));
    }
    const t0 = performance.now();
    const s = computeWrap(many, Y2026, TODAY);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(s.rides).toBe(365);
    expect(s.streakDays?.length).toBe(365);
  });
});
