import { DEFAULT_BIKE, draftSaving, draftedBike, stepBike } from '@freilauf/sim';
import { describe, expect, it } from 'vitest';
import type { PassingLive } from '../../shared/drafting';
import { GROUP_KINDS } from '../../shared/drafting';
import type { GroupNews, GroupTick } from './passingGroups';
import {
  GROUP_GAPS,
  LEFT_M,
  PassingGroups,
  groupPace,
  groupPower,
  groupsConfig,
} from './passingGroups';

const QUICK = {
  notBeforeS: 60,
  gapS: [60, 60],
  aheadShare: 0,
  askAfterS: [60, 60],
  askS: 10,
  pullS: 30,
};

type Rider = (l: PassingLive, speed: number) => number;

/** A rider on a road, with the same physics as in the app, four times a second. */
function road(o: {
  seed?: number;
  tuning?: Record<string, unknown>;
  tick?: Partial<GroupTick>;
  power?: number;
  drafting?: boolean;
}) {
  const groups = new PassingGroups({
    seed: o.seed ?? 1,
    config: groupsConfig('normal', { ...QUICK, ...o.tuning }),
  });
  const all: (GroupNews & { atS: number })[] = [];
  const base = o.power ?? 180;
  let v = 8.5;
  let d = 0;
  let t = 0;
  let saving = 0;
  let live = groups.toLive(true);
  const ride = (seconds: number, power: Rider = () => base, tick: Partial<GroupTick> = {}) => {
    for (let i = 0; i < seconds * 4; i++) {
      const w = power(live, v);
      const now = { ...o.tick, ...tick };
      const target = o.drafting === false ? 0 : draftSaving(groups.shelters(0), v);
      saving += (target - saving) * 0.1;
      const s = stepBike(v, w, now.gradePercent ?? 0, draftedBike(DEFAULT_BIKE, saving), 0.25);
      v = s.speedMps;
      d += s.distanceM;
      t += 0.25;
      const news = groups.update({
        riding: true,
        elapsedS: t,
        distanceM: d,
        speedMps: v,
        powerW: w,
        gradePercent: 0,
        headwindMps: 0,
        ftpW: 220,
        bike: DEFAULT_BIKE,
        sideM: 0,
        off: null,
        turns: true,
        route: null,
        section: null,
        busy: false,
        ...now,
      });
      for (const n of news) all.push({ ...n, atS: t });
      live = groups.toLive(true);
    }
    return live;
  };
  const until = (pred: (l: PassingLive) => boolean, power?: Rider, maxS = 300) => {
    for (let i = 0; i < maxS * 4; i++) if (pred(ride(0.25, power))) return live;
    throw new Error(`not reached; ${JSON.stringify(live)}`);
  };
  return {
    groups,
    ride,
    until,
    all,
    types: () => all.map((n) => n.type),
    get saving() {
      return saving;
    },
    get speed() {
      return v;
    },
  };
}

/** Hangs on when they pass, then keeps the wheel like a person: a bit more when it opens. */
const hangOn: Rider = (l, speed) => {
  const g = l.active;
  if (!g || g.phase === 'coming' || g.phase === 'leaving') return 180;
  const tail = g.riders.at(-1)!.gapM;
  if (!g.joined) return tail > -2 ? 330 : 180;
  if (g.turn?.phase === 'front' || g.turn?.phase === 'toFront') return 200;
  return Math.max(0, 150 + 25 * (tail - 2.4) + 60 * (g.speedMps - speed));
};
const tailOf = (l: PassingLive) => l.active!.riders.at(-1)!.gapM;

describe('when simulated groups come', () => {
  it('the same seed brings the same groups, another one others', () => {
    const story = (seed: number) => {
      const r = road({ seed });
      r.ride(900);
      return JSON.stringify(r.all);
    };
    expect(story(7)).toBe(story(7));
    expect(new Set([1, 2, 3, 4, 5].map(story)).size).toBeGreaterThan(3);
  });

  it('every kind comes, with sizes that suit it', () => {
    const sizes = new Map<string, Set<number>>();
    for (let seed = 0; seed < 40; seed++) {
      const r = road({ seed, tuning: { aheadShare: 0.3 } });
      r.ride(400);
      for (const n of r.all)
        if (n.type === 'coming')
          sizes.set(n.kind, (sizes.get(n.kind) ?? new Set<number>()).add(n.size));
    }
    expect([...sizes.keys()].sort()).toEqual([...GROUP_KINDS].sort());
    expect([...sizes.get('strongRider')!]).toEqual([1]);
    expect([...sizes.get('pair')!]).toEqual([2]);
    expect(Math.min(...sizes.get('chainGang')!)).toBeGreaterThanOrEqual(4);
    expect(Math.max(...sizes.get('chainGang')!)).toBeLessThanOrEqual(7);
  });

  it('not in the first minutes, and with quiet between two of them', () => {
    const r = road({ tuning: { notBeforeS: 300, gapS: [420, 780] } });
    r.ride(3600);
    const came = r.all.filter((n) => n.type === 'coming').map((n) => n.atS);
    const gone = r.all.filter((n) => n.type === 'gone').map((n) => n.atS);
    expect(came.length).toBeGreaterThan(2);
    expect(came[0]).toBeGreaterThanOrEqual(300);
    for (let i = 1; i < came.length; i++) expect(came[i]! - gone[i - 1]!).toBeGreaterThan(420);
    for (const f of ['rare', 'normal', 'often'] as const)
      expect(GROUP_GAPS[f][0]).toBeGreaterThanOrEqual(180);
  });

  it.each([
    ['something else is on', { busy: true }],
    ['a workout interval', { off: 'interval' }],
    ['an FTP test', { off: 'test' }],
    ['a real group ride', { off: 'groupRide' }],
    ['the finish is near', { route: { distanceM: 9000, lengthM: 10_000, loop: false } }],
    ['the free section is about to end', { section: { elapsedS: 60, remainingS: 100 } }],
  ] as [string, Partial<GroupTick>][])('none while %s', (_name, tick) => {
    const r = road({ tick });
    r.ride(600);
    expect(r.all).toEqual([]);
  });

  it('they pass on the left and leave a rider who lets them go alone: no draft, no word', () => {
    for (let seed = 0; seed < 12; seed++) {
      const r = road({ seed });
      let most = 0;
      r.until((l) => l.active !== null);
      r.until(
        (l) => l.active === null,
        (l) => {
          const near = l.active?.riders.filter((x) => Math.abs(x.gapM) < 2) ?? [];
          for (const x of near) expect(x.sideM).toBe(LEFT_M);
          most = Math.max(most, r.saving);
          return 180;
        },
      );
      expect(most).toBe(0);
      expect(r.types()).toEqual(['coming', 'gone']);
      expect(r.groups.joined).toBe(0);
    }
  });
});

describe('how fast they ride', () => {
  const bike = { ...DEFAULT_BIKE, totalMassKg: 80 };
  const w = groupPower(9.5, bike);

  it('a few percent above the rider on the flat, slower uphill, faster downhill', () => {
    expect(groupPace(w, bike, 0)).toBeCloseTo(9.5, 1);
    expect(groupPace(w, bike, 5)).toBeLessThan(5.5);
    expect(groupPace(w, bike, -4)).toBeGreaterThan(12);
    expect(groupPace(w, bike, 0, 4)).toBeLessThan(8);
  });

  it('from the rider’s own recent pace', () => {
    for (const power of [110, 200]) {
      const r = road({ power, tuning: { kinds: ['pair'] } });
      const l = r.until((x) => x.active?.phase === 'passing');
      r.ride(3);
      const rel = l.active!.speedMps / r.speed;
      expect(rel).toBeGreaterThan(1.03);
      expect(rel).toBeLessThan(1.2);
    }
  });
});

describe('hanging on', () => {
  it('takes a push, then goes with less power than alone at that speed', () => {
    for (const kind of GROUP_KINDS) {
      const r = road({ tuning: { kinds: [kind], askAfterS: [900, 900] } });
      const passing = r.until((l) => l.active?.phase === 'passing');
      expect(passing.active!.holdW, kind).toBeGreaterThan(180);
      r.until((l) => l.active?.phase === 'in', hangOn);
      r.ride(20, hangOn);
      let sum = 0;
      let alone = 0;
      const l = r.ride(60, (x, v) => {
        const p = hangOn(x, v);
        sum += p;
        alone += x.active!.holdW;
        return p;
      });
      expect(l.active!.joined, kind).toBe(true);
      expect(r.saving, kind).toBeGreaterThan(0.2);
      expect(sum / alone, kind).toBeLessThan(0.86);
      expect(l.joined).toBe(1);
      expect(l.longestS).toBeGreaterThan(75);
      expect(l.active!.riders.at(-1)!.sideM).toBe(0);
    }
  });

  it('the group waits a little for whoever loses a few metres', () => {
    const r = road({ tuning: { kinds: ['touring'], askAfterS: [900, 900] } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    r.ride(20, hangOn);
    const before = r.ride(1, hangOn).active!.speedMps;
    r.until(
      (l) => tailOf(l) > 6,
      () => 60,
      60,
    );
    const l = r.ride(4, () => 200);
    expect(l.active!.phase).toBe('in');
    expect(l.active!.speedMps).toBeLessThan(before);
  });

  it('dropped: beyond the draft for a while, they ride away and are gone', () => {
    const r = road({ tuning: { kinds: ['chainGang'] } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    r.ride(15, hangOn);
    const l = r.until(
      (x) => x.active?.phase === 'leaving',
      () => 90,
      90,
    );
    expect(l.active!.end).toBe('dropped');
    r.until(
      (x) => x.active === null,
      () => 150,
      90,
    );
    expect(r.saving).toBeLessThan(0.01);
    expect(r.types()).toEqual(['coming', 'joined', 'dropped']);
  });

  it('whoever is stronger rides away from them', () => {
    const r = road({ tuning: { kinds: ['pair'] } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    r.until(
      (l) => l.active?.phase === 'leaving',
      () => 420,
      200,
    );
    expect(r.types()).toContain('rodeAway');
  });

  it('they turn off after a while', () => {
    const r = road({ tuning: { stayS: [90, 90], askAfterS: [900, 900] } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    r.until((l) => l.active?.phase === 'leaving', hangOn, 100);
    expect(r.types().at(-1)).toBe('turnedOff');
  });

  it('switched off, they are out of the picture within two seconds and shelter nobody', () => {
    const r = road({ tuning: { askAfterS: [900, 900] } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    r.ride(10, hangOn);
    r.ride(0.25, hangOn, { off: 'ride' });
    expect(r.groups.shelters(0)).toEqual([]);
    const l = r.ride(2, hangOn, { off: 'ride' });
    expect(l.active).toBeNull();
    expect(r.types().at(-1)).toBe('withdrawn');
  });
});

describe('a turn at the front', () => {
  const inGroup = (tuning = {}) => {
    const r = road({ tuning: { kinds: ['chainGang'], ...tuning } });
    r.until((l) => l.active?.phase === 'in', hangOn);
    return r;
  };

  it('asked, taken, half a minute in the wind, then back on a wheel', () => {
    const r = inGroup();
    r.until((l) => l.active?.turn?.phase === 'asked', hangOn);
    expect(r.groups.answerTurn(true)).toBe(true);
    r.until((l) => l.active?.turn?.phase === 'front', hangOn, 60);
    const l = r.ride(15, hangOn);
    expect(l.active!.riders.every((x) => x.gapM < 0)).toBe(true);
    expect(r.saving).toBeLessThan(0.03);
    expect(l.active!.turn!.remainingS).toBeCloseTo(15, 0);
    r.until((x) => x.active?.turn?.phase === 'back', hangOn, 20);
    const back = r.until((x) => x.active?.turn === null, hangOn, 60);
    expect(back.active!.phase).toBe('in');
    expect(back.pulls).toBe(1);
    r.ride(15, hangOn);
    expect(r.saving).toBeGreaterThan(0.2);
    expect(r.types()).toEqual(['coming', 'joined', 'asked', 'leading', 'pulled']);
  });

  it('declined or left unanswered: nothing happens, and they do not ask again soon', () => {
    for (const answer of [false, null]) {
      const r = inGroup();
      r.until((l) => l.active?.turn?.phase === 'asked', hangOn);
      if (answer === false) expect(r.groups.answerTurn(false)).toBe(true);
      const l = r.ride(12, hangOn);
      expect(l.active).toMatchObject({ phase: 'in', turn: null });
      expect(l.pulls).toBe(0);
      r.ride(60, hangOn);
      expect(r.types().filter((n) => n === 'asked')).toHaveLength(1);
      expect(r.groups.toLive(true).active!.phase).toBe('in');
    }
  });

  it('never asked when switched off, and an answer without a question is none', () => {
    const r = inGroup();
    expect(r.groups.answerTurn(true)).toBe(false);
    r.ride(300, hangOn, { turns: false });
    expect(r.types()).not.toContain('asked');
  });

  it('whoever rides to the front takes a turn without being asked', () => {
    const r = inGroup({ askAfterS: [900, 900] });
    const l = r.until(
      (x) => x.active?.turn?.phase === 'front',
      () => 330,
      60,
    );
    expect(l.active!.turn!.asked).toBe(false);
    r.ride(32, () => 235);
    expect(r.groups.pulls).toBe(1);
  });
});

describe('riders ahead', () => {
  const ahead = { aheadShare: 1, kinds: ['touring'] };

  it('are caught up with and ridden past on the left, without a draft', () => {
    const r = road({ tuning: ahead });
    const first = r.until((l) => l.active !== null);
    expect(first.active!.from).toBe('ahead');
    expect(tailOf(first)).toBeGreaterThan(40);
    let most = 0;
    r.until(
      (l) => l.active === null,
      () => ((most = Math.max(most, r.saving)), 180),
    );
    expect(most).toBe(0);
    expect(r.types()).toEqual(['coming', 'gone']);
  });

  it('or one sits in by easing off behind them', () => {
    const r = road({ tuning: { ...ahead, askAfterS: [900, 900] } });
    const ease: Rider = (l, v) => {
      const g = l.active;
      if (!g) return 180;
      const tail = g.riders.at(-1)!.gapM;
      if (tail > 9) return 180;
      return Math.max(0, 110 + 20 * (tail - 2.6) + 90 * (g.speedMps - v));
    };
    r.until((l) => l.active?.phase === 'in', ease);
    const l = r.ride(30, ease);
    expect(l.active!.joined).toBe(true);
    expect(r.saving).toBeGreaterThan(0.2);
  });
});

describe('groupsConfig', () => {
  it('takes only tuning that makes sense', () => {
    const c = groupsConfig('often', { gapS: ['x', 5], pullS: -1, kinds: ['pair', 'horse'] });
    expect(c).toMatchObject({ gapS: [180, 180], pullS: 30, kinds: ['pair'] });
    expect(groupsConfig('rare').gapS).toEqual([900, 1500]);
  });
});
