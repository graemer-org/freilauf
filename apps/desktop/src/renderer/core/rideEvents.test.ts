import { describe, expect, it } from 'vitest';
import type { RideEventKind, RideEventPhase } from '../../shared/rideEvents';
import {
  eventAsk,
  eventResult,
  eventsOnByDefault,
  eventWorkoutKey,
  RIDE_EVENT_INFO,
  RIDE_EVENT_KINDS,
} from '../../shared/rideEvents';
import { EVENT_BESTS_KEY, EventBests } from './eventBests';
import type { EventNews, EventPlace, EventTick, RideEventsOptions } from './rideEvents';
import {
  EVENT_CONFIG,
  eventConfig,
  eventPlaces,
  eventPoints,
  eventSeed,
  GAPS,
  reactionTarget,
  RideEvents,
  seededRandom,
} from './rideEvents';

const FTP = 200;
const STEP = 0.25;

/** A ride on a fake clock: 8 m/s, 140 W, 85 rpm unless told otherwise. */
function ride(options: Partial<RideEventsOptions> & { tuning?: unknown } = {}) {
  const { tuning = null, ...rest } = options;
  const events = new RideEvents({ seed: 1, config: eventConfig('normal', tuning), ...rest });
  let t = 0;
  let d = 0;
  let over: Partial<EventTick> = {};
  const news: (EventNews & { atS: number })[] = [];
  const tick = () => {
    const speedMps = over.speedMps ?? 8;
    if (over.riding !== false) {
      t += STEP;
      d += speedMps * STEP;
    }
    const got = events.update({
      riding: true,
      elapsedS: t,
      distanceM: d,
      speedMps,
      powerW: 140,
      cadenceRpm: 85,
      gradePercent: 0,
      ftpW: FTP,
      route: null,
      places: null,
      off: null,
      section: null,
      busy: false,
      ...over,
      ...(over.route ? { route: { ...over.route, distanceM: d } } : {}),
    });
    news.push(...got.map((n) => ({ ...n, atS: t })));
    return events.toLive(true);
  };
  const self = {
    events,
    news,
    set: (next: Partial<EventTick>) => void (over = next),
    run(seconds: number) {
      let live = events.toLive(true);
      for (let i = 0; i < seconds / STEP; i++) live = tick();
      return live;
    },
    until(phase: RideEventPhase | null, maxS = 1200) {
      for (let i = 0; i < maxS / STEP; i++) {
        const live = tick();
        if ((live.active?.phase ?? null) === phase) return live;
      }
      throw new Error(`no ${phase} within ${maxS} s`);
    },
    get t() {
      return t;
    },
    get d() {
      return d;
    },
  };
  return self;
}
const only = (...kinds: RideEventKind[]) => ({ notBeforeS: 10, gapS: [20, 20], kinds });
const announced = (r: ReturnType<typeof ride>) => r.news.filter((n) => n.type === 'announced');

describe('the schedule', () => {
  it('a seed decides: the same ride gets the same events at the same moments', () => {
    const story = (seed: number) => {
      const r = ride({ seed });
      r.run(3600);
      return r.news.map((n) => `${n.type} ${n.kind} ${n.atS}`);
    };
    expect(story(7)).toEqual(story(7));
    expect(story(7)).not.toEqual(story(8));
    expect(eventSeed('a')).toBe(eventSeed('a'));
    expect(eventSeed('a')).not.toBe(eventSeed('b'));
    const x = seededRandom(3);
    for (let i = 0; i < 100; i++) {
      const v = x();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it.each(['rare', 'normal', 'often'] as const)(
    '%s: nothing in the first minutes, and the least gap is kept',
    (frequency) => {
      for (let seed = 1; seed < 9; seed++) {
        const r = ride({ seed, config: eventConfig(frequency) });
        r.run(2 * 3600);
        const at = announced(r).map((n) => n.atS);
        expect(at.length).toBeGreaterThan(3);
        expect(at[0]).toBeGreaterThanOrEqual(EVENT_CONFIG.notBeforeS);
        for (let i = 1; i < at.length; i++)
          expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(GAPS[frequency][0]);
      }
    },
  );

  it('does not repeat the last two kinds, and meets every kind that needs no sign', () => {
    const r = ride({ config: eventConfig('often') });
    r.run(8 * 3600);
    const kinds = announced(r).map((n) => n.kind);
    for (let i = 2; i < kinds.length; i++)
      expect([kinds[i - 1], kinds[i - 2]]).not.toContain(kinds[i]);
    expect(new Set(kinds)).toEqual(new Set(RIDE_EVENT_KINDS.filter((k) => k !== 'townSprint')));
  });

  it('is announced 2 to 3 s ahead', () => {
    expect(EVENT_CONFIG.announceS).toBeGreaterThanOrEqual(2);
    expect(EVENT_CONFIG.announceS).toBeLessThanOrEqual(3);
    const r = ride({ tuning: only('dog') });
    r.until('announce');
    const from = r.t;
    r.until('act');
    expect(r.t - from).toBeCloseTo(2.5, 5);
  });
});

describe('when none comes', () => {
  const tuning = { notBeforeS: 10, gapS: [20, 20] };
  it.each([
    ['switched off', { off: 'ride' }],
    ['a workout step with a target', { off: 'interval' }],
    ['something else is going on', { busy: true }],
    ['hardly moving', { speedMps: 2 }],
    ['not pedalling', { powerW: 0 }],
    ['the free section has only begun', { section: { elapsedS: 5, remainingS: 300 } }],
    ['the free section is nearly over', { section: { elapsedS: 300, remainingS: 25 } }],
    [
      'the last metres before the finish',
      { route: { distanceM: 0, lengthM: 700, loop: false }, places: [] },
    ],
  ] as [string, Partial<EventTick>][])('%s', (_, over) => {
    const r = ride({ tuning });
    r.set(over);
    r.run(80);
    expect(announced(r)).toEqual([]);
  });

  it('a loop has no last metres', () => {
    const r = ride({ tuning });
    r.set({ route: { distanceM: 0, lengthM: 700, loop: true }, places: [] });
    r.run(80);
    expect(announced(r).length).toBeGreaterThan(0);
  });

  it.each([
    ['a pause', { riding: false }],
    ['an interval that begins', { off: 'interval' }],
    ['the switch', { off: 'ride' }],
  ] as [string, Partial<EventTick>][])('%s takes back what is under way, unscored', (_, over) => {
    const r = ride({ tuning: only('dog') });
    r.until('act');
    r.set(over);
    const live = r.run(1);
    expect(live.active).toBeNull();
    expect(live).toMatchObject({ seen: 0, made: 0, streak: 0 });
    expect(r.news.at(-1)).toMatchObject({ type: 'withdrawn', kind: 'dog' });
    r.set({});
    expect(r.run(15).active).toBeNull(); // the gap counts anew
  });
});

describe('reactions', () => {
  it('targets follow the FTP and the ride so far, and are never extreme', () => {
    const t = { ftpW: FTP, gradePercent: 0 };
    for (let powerW = 40; powerW <= 210; powerW += 10) {
      const w = reactionTarget('sprint', t, { powerW, cadenceRpm: 85 })!;
      expect(w).toBeGreaterThanOrEqual(0.85 * FTP);
      expect(w).toBeLessThanOrEqual(1.3 * FTP);
      expect(w).toBeGreaterThan(powerW);
    }
    expect(reactionTarget('sprint', t, { powerW: 240, cadenceRpm: 85 })).toBeNull();
    expect(
      reactionTarget('sprint', { ...t, gradePercent: -6 }, { powerW: 100, cadenceRpm: 85 }),
    ).toBeNull();
    expect(reactionTarget('cadence', t, { powerW: 140, cadenceRpm: 85 })).toBe(95);
    expect(reactionTarget('cadence', t, { powerW: 140, cadenceRpm: 98 })).toBeLessThanOrEqual(108);
    expect(reactionTarget('cadence', t, { powerW: 140, cadenceRpm: 30 })).toBeNull();
    expect(reactionTarget('ease', t, { powerW: 140, cadenceRpm: 85 })).toBe(90);
    expect(reactionTarget('ease', t, { powerW: 60, cadenceRpm: 85 })).toBeNull();
    expect(reactionTarget('dodge', t, { powerW: 140, cadenceRpm: 85 })).toBeNull();
  });

  it.each([
    ['dog', { powerW: 260 }],
    ['tractor', { powerW: 260 }],
    ['crossing', { powerW: 260 }],
    ['light', { powerW: 260 }],
    ['gust', { cadenceRpm: 100 }],
    ['cow', { powerW: 60 }],
    ['car', { powerW: 60 }],
  ] as [RideEventKind, Partial<EventTick>][])(
    '%s: made in time, missed otherwise',
    (kind, react) => {
      const good = ride({ tuning: only(kind) });
      good.until('act');
      good.set(react);
      const made = good.until('made', 5);
      expect(made).toMatchObject({ seen: 1, made: 1, streak: 1, points: 10 });
      expect(made.active).toMatchObject({ kind, progress: 1, remainingS: 0 });

      const bad = ride({ tuning: only(kind) });
      bad.until('announce');
      const missed = bad.until('missed', 15);
      expect(missed).toMatchObject({ seen: 1, made: 0, streak: 0, points: 0 });
      // It shows for a moment and goes; the next one keeps its distance.
      const gone = bad.t;
      bad.until(null, 10);
      bad.until('announce', 60);
      expect(bad.t - gone).toBeGreaterThanOrEqual(20);
    },
  );

  it('a touch is not enough, but it need not be in one piece', () => {
    const r = ride({ tuning: only('dog') });
    r.until('act');
    r.set({ powerW: 260 });
    expect(r.run(1).active).toMatchObject({ phase: 'act', progress: 0.5 });
    r.set({});
    expect(r.run(1).active).toMatchObject({ phase: 'act', progress: 0.5 });
    r.set({ powerW: 260 });
    expect(r.run(1).active!.phase).toBe('made');
  });

  it('whoever is quick may start with the announcement, but it is made only when it is there', () => {
    const r = ride({ tuning: only('dog') });
    r.until('announce');
    r.set({ powerW: 260 });
    expect(r.run(2).active!.phase).toBe('announce');
    expect(r.run(0.75).active!.phase).toBe('made');
  });

  it('a button dodges, once, and only when there is something to dodge', () => {
    const r = ride({ tuning: only('pothole') });
    expect(r.events.dodge()).toBe(false);
    r.until('announce');
    expect(r.events.wantsButton).toBe(true);
    expect(r.events.dodge()).toBe(true);
    expect(r.events.dodge()).toBe(false);
    r.until('made', 5);
    expect(r.events.dodge()).toBe(false);

    const none = ride({ tuning: only('branch') });
    none.until('missed');
    const push = ride({ tuning: only('dog') });
    push.until('act');
    expect(push.events.dodge()).toBe(false);
  });

  it('what lies on the road is reached as the time runs out', () => {
    const r = ride({ tuning: only('pothole') });
    const live = r.until('announce');
    expect(live.active!.aheadM).toBeCloseTo(8 * 5.5, 0);
    expect(Math.abs(r.until('missed').active!.aheadM!)).toBeLessThan(3);
  });
});

describe('score', () => {
  it('a streak brings a little more each time; a miss only ends it', () => {
    expect([1, 2, 3, 6, 40].map(eventPoints)).toEqual([10, 12, 14, 20, 20]);
    const r = ride({ tuning: only('dog') });
    const one = (make: boolean) => {
      r.until('act');
      r.set(make ? { powerW: 260 } : {});
      const live = r.until(make ? 'made' : 'missed', 15);
      r.set({});
      return live;
    };
    one(true);
    one(true);
    expect(one(true)).toMatchObject({ streak: 3, bestStreak: 3, points: 36 });
    expect(one(false)).toMatchObject({ streak: 0, bestStreak: 3, points: 36, seen: 4, made: 3 });
    expect(one(true)).toMatchObject({ streak: 1, bestStreak: 3, points: 46 });
    expect(r.events.kinds.get('dog')).toEqual({ seen: 5, made: 4 });
  });
});

describe('places on the map', () => {
  const at = (...places: EventPlace[]): Partial<EventTick> => ({
    route: { distanceM: 0, lengthM: 20_000, loop: false },
    places,
  });
  const quick = { notBeforeS: 10, gapS: [20, 20] };

  it('come from the surroundings: lights, crossings, and town signs on the way in', () => {
    expect(eventPlaces(null)).toEqual([]);
    const model = {
      roadFeatures: [
        { kind: 'level_crossing', alongM: 900 },
        { kind: 'signals', alongM: 300 },
        { kind: 'zebra', alongM: 100 },
      ],
      places: [
        { name: 'Aton', alongM: 500, exit: false },
        { name: 'Aton', alongM: 800, exit: true },
      ],
    } as unknown as Parameters<typeof eventPlaces>[0];
    expect(eventPlaces(model)).toEqual([
      { kind: 'light', atM: 300 },
      { kind: 'townSprint', atM: 500, name: 'Aton' },
      { kind: 'crossing', atM: 900 },
    ]);
  });

  it('an event that is due waits a little for a light, and starts in time for it', () => {
    const r = ride({ tuning: quick });
    r.set(at({ kind: 'light', atM: 400 }));
    const live = r.until('announce');
    expect(live.active).toMatchObject({ kind: 'light', mapped: true });
    expect(live.active!.aheadM).toBeLessThanOrEqual(8 * 10.5);
    expect(live.active!.aheadM).toBeGreaterThan(8 * 7);
  });

  it('with the surroundings known, no crossing or light comes where there is none', () => {
    const r = ride({ tuning: quick });
    r.set({ route: { distanceM: 0, lengthM: 1e6, loop: false }, places: [] });
    r.run(3600);
    const kinds = new Set(announced(r).map((n) => n.kind));
    for (const k of ['crossing', 'light', 'townSprint'] as const) expect(kinds).not.toContain(k);
  });

  it('town-sign sprint: against the own best for this sign, kept only when it counts', () => {
    const store = new Map<string, string>();
    const bests = new EventBests({
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as unknown as ConstructorParameters<typeof EventBests>[0]);
    const sprint = (speedMps: number, powerW: number) => {
      const r = ride({ tuning: only('townSprint'), bests, routeId: 'r' });
      const place = at({ kind: 'townSprint', atM: 400, name: 'Aton' });
      r.set(place);
      expect(r.until('announce').active).toMatchObject({ place: 'Aton', mapped: true });
      r.set({ ...place, speedMps, powerW });
      while (r.d < 405) r.run(STEP);
      const live = r.run(STEP);
      return live;
    };
    const first = sprint(10, 260);
    expect(first.active).toMatchObject({ phase: 'made', sprint: { timeS: 5, bestS: null } });
    expect(first.points).toBe(10);
    // Slower: the push counts, the best stays.
    expect(sprint(9, 260).active!.sprint).toEqual({ timeS: 5.6, bestS: 5 });
    // Faster without the push (downhill): nothing is stored.
    expect(sprint(14, 140).active).toMatchObject({ phase: 'missed' });
    const third = sprint(12.5, 260);
    expect(third.active!.sprint).toEqual({ timeS: 4, bestS: 5 });
    expect(third.points).toBe(20);
    expect(JSON.parse(store.get(EVENT_BESTS_KEY)!)).toEqual({ 'r|400|Aton': 4 });
  });
});

describe('own best times', () => {
  it('survive damage and full storage, and stay few', () => {
    const none = new EventBests(null);
    none.set('a', 5);
    expect(none.get('a')).toBe(5);
    let text = '{nonsense';
    const storage = {
      getItem: () => text,
      setItem: (_: string, v: string) => void (text = v),
      removeItem: () => {},
    } as unknown as ConstructorParameters<typeof EventBests>[0];
    const b = new EventBests(storage);
    expect(b.get('a')).toBeNull();
    for (let i = 0; i < 305; i++) b.set(`k${i}`, i + 1);
    const again = new EventBests(storage);
    expect(again.get('k4')).toBeNull();
    expect(again.get('k304')).toBe(305);
  });
});

describe('settings and words', () => {
  it('on for plain rides, off for a workout until its rider says otherwise', () => {
    const s = { frequency: 'normal', workouts: { w1: true, episode: true, w2: false } } as const;
    expect(eventsOnByDefault(s, null)).toBe(true);
    expect(eventsOnByDefault(s, 'w1')).toBe(true);
    expect(eventsOnByDefault(s, 'w2')).toBe(false);
    expect(eventsOnByDefault(s, 'new')).toBe(false);
    expect(eventsOnByDefault(s, 'episode-42-steady')).toBe(true);
    expect(eventsOnByDefault({ ...s, frequency: 'off' }, null)).toBe(false);
    expect(eventsOnByDefault(undefined, null)).toBe(false);
    expect(eventWorkoutKey('w1')).toBe('w1');
  });

  it('tuning only takes what makes sense', () => {
    expect(eventConfig('rare').gapS).toEqual(GAPS.rare);
    expect(eventConfig('often', { gapS: ['x', -1], windowS: -3, kinds: ['ufo'] })).toEqual(
      eventConfig('often'),
    );
    expect(eventConfig('often', { gapS: [30, 10], kinds: ['dog', 'ufo'] })).toMatchObject({
      gapS: [30, 30],
      kinds: ['dog'],
    });
  });

  it('every kind has short words for the card', () => {
    for (const kind of RIDE_EVENT_KINDS) {
      const info = RIDE_EVENT_INFO[kind];
      for (const text of [info.title, info.made, info.missed]) {
        expect(text.length).toBeGreaterThan(3);
        expect(text.length).toBeLessThanOrEqual(24);
      }
      expect(eventAsk({ reaction: info.reaction, target: 200 }).length).toBeLessThanOrEqual(22);
    }
  });

  it('the result line: points, streak, or the time at the sign', () => {
    const e = { phase: 'made', points: 12 } as Parameters<typeof eventResult>[0];
    expect(eventResult(e, 1)).toBe('+12 points');
    expect(eventResult(e, 2)).toBe('+12 points · 2 in a row');
    expect(eventResult({ ...e, sprint: { timeS: 4, bestS: 5 } }, 1)).toBe(
      'New best: 4.0 s (was 5.0 s)',
    );
    expect(eventResult({ ...e, sprint: { timeS: 6, bestS: 5 } }, 1)).toContain('your best 5.0 s');
    expect(eventResult({ ...e, sprint: { timeS: 6, bestS: null } }, 1)).toContain('first time');
    expect(eventResult({ ...e, phase: 'missed' }, 0)).toContain('Nothing lost');
  });
});
