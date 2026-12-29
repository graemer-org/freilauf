/** Drafting and simulated groups through the controller (docs/drafting.md, ADR 0022). */
import { createHash } from 'node:crypto';
import { getBuiltinRoute } from '@freilauf/routes';
import type { GroupRider } from '@freilauf/p2p';
import type { RecordedRide } from '@freilauf/session';
import { rideGhost } from '@freilauf/session';
import { createSimulatedRig } from '@freilauf/sim';
import type { Workout } from '@freilauf/workouts';
import { TWENTY_MINUTE_TEST } from '@freilauf/workouts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveState, Settings } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import type { DraftingSettings } from '../../shared/drafting';
import type { GroupLink } from './rideController';
import { RideController } from './rideController';

const START = Date.UTC(2026, 0, 1);
const QUICK = {
  notBeforeS: 20,
  gapS: [15, 15],
  aheadShare: 0,
  kinds: ['touring'],
  askAfterS: [20, 20],
  askS: 10,
  pullS: 20,
};
const settings = (drafting: Partial<DraftingSettings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 },
  powerUps: { ...DEFAULT_SETTINGS.powerUps, enabled: false },
  events: { ...DEFAULT_SETTINGS.events, frequency: 'off' },
  // Descents as the real road, as in the ride whose hash is compared below.
  route: { difficulty: 100, descentFeel: 100, descentFloorPercent: -10 },
  drafting: { ...DEFAULT_SETTINGS.drafting, ...drafting },
});

const MIXED = {
  id: 'mixed',
  name: 'Mixed',
  steps: [
    { kind: 'steady', durationS: 60, power: 0.6 },
    { kind: 'freeRide', durationS: 400 },
    { kind: 'steady', durationS: 120, power: 0.5 },
  ],
} as unknown as Workout;

async function setup(s: Settings = settings(), effortW = 160) {
  const rig = createSimulatedRig({ seed: 3, trainer: { riderEffortW: effortW } });
  const saved: RecordedRide[] = [];
  let live: LiveState | null = null;
  const controller = new RideController({
    settings: s,
    onLive: (l) => (live = l),
    saveRide: async (ride, finished) => void (finished && saved.push(ride)),
  });
  controller.setDevice('trainer', rig.trainer);
  controller.setDevice('controller', rig.controller);
  const connecting = Promise.all([rig.trainer.connect(), rig.controller.connect()]);
  await vi.advanceTimersByTimeAsync(1000);
  await connecting;
  const run = async (seconds: number, each?: (l: LiveState) => void) => {
    for (let i = 0; i < seconds * 4; i++) {
      await vi.advanceTimersByTimeAsync(250);
      controller.tick();
      each?.(live!);
    }
    return live!;
  };
  const until = async (
    pred: (l: LiveState) => boolean,
    maxS = 90,
    each?: (l: LiveState) => void,
  ) => {
    for (let i = 0; i < maxS * 4; i++) if (pred(await run(0.25, each))) return live!;
    throw new Error(`condition not reached: ${JSON.stringify(live?.passing)}`);
  };
  /** Wind resistance as sent to the trainer, with the time of each write. */
  const drags = () =>
    rig.trainer.commands.flatMap((c) =>
      c.type === 'simulation' ? [c.params.windResistanceKgM] : [],
    );
  /** Pushes when they pass, then holds the wheel. */
  const hangOn = (l: LiveState): void => {
    const g = l.passing?.active;
    if (!g || g.phase === 'coming') return rig.trainer.setRiderEffort(160);
    const tail = g.riders.at(-1)!.gapM;
    if (!g.joined) return rig.trainer.setRiderEffort(tail > -2 ? 300 : 160);
    const lead = g.turn?.phase === 'front' || g.turn?.phase === 'toFront';
    rig.trainer.setRiderEffort(
      lead ? 190 : Math.max(40, 135 + 25 * (tail - 2.4) + 60 * (g.speedMps - l.ride.speedMps)),
    );
  };
  return { rig, controller, run, until, saved, drags, hangOn };
}

const rider = (gapM: number, over: Partial<GroupRider> = {}): GroupRider =>
  ({
    peerId: 'b',
    name: 'Ben',
    powerW: 200,
    heartRateBpm: null,
    cadenceRpm: 85,
    speedMps: 9,
    distanceM: 0,
    gapM,
    stale: false,
    ...over,
  }) as GroupRider;

describe('RideController: drafting (docs/drafting.md)', () => {
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => vi.useRealTimers());

  /** One ride along a route with shifting; its samples and every command to the trainer. */
  const plainRide = async (s: Settings) => {
    vi.setSystemTime(START);
    const { rig, controller, run, saved } = await setup(s, 190);
    controller.selectRoute(getBuiltinRoute('builtin-rolling-loop')!);
    controller.start();
    await run(60);
    rig.controller.tap('shiftUpRight');
    await run(180);
    await controller.finish();
    await rig.dispose();
    const ride = saved.at(-1)!;
    return {
      ride,
      hash: createHash('sha256')
        .update(JSON.stringify([ride.samples, rig.trainer.commands]))
        .digest('hex')
        .slice(0, 16),
    };
  };

  it('off, or with nobody about, the ride is sample for sample what it was before there was drafting', async () => {
    const off = await plainRide(settings({ enabled: false }));
    const alone = await plainRide(settings());
    // Taken from the same ride on the code before drafting (main at the time of ADR 0022).
    expect(off.hash).toBe('e88d672822ab89b5');
    expect(alone.hash).toBe(off.hash);
    expect(off.ride.drafting).toBeUndefined();
    expect(alone.ride.drafting).toBeUndefined();
  });

  it('hanging on: less drag in the physics and at the trainer, eased in, and the ride is marked', async () => {
    const t = await setup();
    t.controller.setGroupsTuning({ ...QUICK, askAfterS: [900, 900] });
    t.controller.start();
    await t.until((l) => l.passing?.active?.phase === 'in', 120, t.hangOn);
    let last = 0;
    const l = await t.run(40, (x) => {
      t.hangOn(x);
      const s = x.draft?.saving ?? 0;
      // Four times a second, and never a jump.
      expect(Math.abs(s - last)).toBeLessThan(0.05);
      last = s;
    });
    expect(l.draft!.saving).toBeGreaterThan(0.2);
    expect(l.draft!.savedW).toBeGreaterThan(15);
    expect(l.draft!.behind).toBe('group');
    const solo = Math.max(...t.drags());
    expect(t.drags().at(-1)!).toBeLessThan(solo * 0.8);
    // Not in ever new steps: a handful of writes for a minute in the group.
    expect(t.drags().length).toBeLessThan(40);

    // Letting go: the wind comes back to the full.
    t.rig.trainer.setRiderEffort(60);
    await t.until((x) => x.passing?.active?.end === 'dropped', 120);
    t.rig.trainer.setRiderEffort(160);
    const gone = await t.until((x) => x.passing?.active == null, 120);
    expect(gone.draft ?? null).toBeNull();
    await t.run(8);
    expect(t.drags().at(-1)!).toBeCloseTo(solo);

    const done = await t.controller.finish();
    const ride = t.saved.at(-1)!;
    expect(ride.drafting!.timeS).toBeGreaterThan(30);
    expect(ride.drafting!.distanceM).toBeGreaterThan(200);
    expect(ride.recap?.drafting).toMatchObject({ groups: 1, longestS: done!.groups!.longestS });
    expect(done!.groups).toMatchObject({ joined: 1, pulls: 0 });
    await t.rig.dispose();
  });

  it('behind the own ghost only when allowed in the settings, and then the ride is marked', async () => {
    const first = (await plainRide(settings())).ride;
    const race = async (drafting: Partial<DraftingSettings>) => {
      const { rig, controller, run, saved } = await setup(settings(drafting), 187);
      controller.selectRoute(getBuiltinRoute('builtin-rolling-loop')!);
      const { routeId, trace } = rideGhost(first)!;
      controller.setGhost({ routeId, trace, label: 'Last ride' });
      controller.start();
      let most = 0;
      const behind = new Set<string>();
      await run(100, (l) => {
        most = Math.max(most, l.draft?.saving ?? 0);
        if (l.draft?.behind) behind.add(l.draft.behind);
      });
      await controller.finish();
      await rig.dispose();
      return { most, behind: [...behind], ride: saved.at(-1)! };
    };
    const off = await race({ groups: 'off' });
    expect(off.most).toBe(0);
    expect(off.ride.drafting).toBeUndefined();
    const on = await race({ groups: 'off', ghost: true });
    expect(on.most).toBeGreaterThan(0.1);
    expect(on.behind).toEqual(['ghost']);
    expect(on.ride.drafting).toBeDefined();
  });

  it('letting them pass leaves no trace in the ride', async () => {
    const ride = async (drafting: Partial<DraftingSettings>) => {
      vi.setSystemTime(START);
      const t = await setup(settings(drafting));
      t.controller.setGroupsTuning(QUICK);
      t.controller.start();
      let seen = 0;
      await t.run(150, (l) => (seen = Math.max(seen, l.passing?.active?.seq ?? 0)));
      await t.controller.finish();
      await t.rig.dispose();
      return { seen, ride: t.saved.at(-1)! };
    };
    const without = await ride({ groups: 'off' });
    const passed = await ride({});
    expect(without.seen).toBe(0);
    expect(passed.seen).toBeGreaterThan(0);
    expect(passed.ride.samples).toEqual(without.ride.samples);
    expect(passed.ride.drafting).toBeUndefined();
  });

  it('a turn at the front, taken with a button of the controller', async () => {
    const s = settings();
    const t = await setup({
      ...s,
      shifting: {
        ...s.shifting,
        buttons: { ...s.shifting.buttons, shiftUpLeft: 'groupTurn' },
      },
    });
    t.controller.setGroupsTuning(QUICK);
    t.controller.start();
    expect(t.controller.answerTurn(true)).toBe(false);
    await t.until((l) => l.passing?.active?.turn?.phase === 'asked', 200, t.hangOn);
    t.rig.controller.tap('shiftUpLeft');
    await t.until((l) => l.passing?.active?.turn?.phase === 'front', 60, t.hangOn);
    const l = await t.run(10, t.hangOn);
    expect(l.draft?.saving ?? 0).toBeLessThan(0.05);
    await t.until((x) => x.passing!.pulls === 1, 60, t.hangOn);
    await t.controller.finish();
    await t.rig.dispose();
  });

  it('switched off for the ride at once, on again; only for this ride', async () => {
    const t = await setup();
    t.controller.setGroupsTuning(QUICK);
    t.controller.start();
    await t.until((l) => l.passing?.active != null);
    t.controller.setGroupsForRide(false);
    await t.run(2);
    const off = await t.run(30, (l) => expect(l.passing!.active).toBeNull());
    expect(off.passing).toMatchObject({ on: false, off: 'ride' });
    t.controller.setGroupsForRide(true);
    await t.until((l) => l.passing?.active != null);
    t.controller.setGroupsForRide(false);
    await t.controller.finish();
    expect(t.controller.groupsOn).toBe(true);
    await t.rig.dispose();
  });

  it('a workout: none by default; when wanted, only in its free sections; never in an FTP test', async () => {
    const a = await setup();
    a.controller.setGroupsTuning(QUICK);
    a.controller.selectWorkout(MIXED);
    a.controller.start();
    const quiet = await a.run(200, (l) => expect(l.passing!.active).toBeNull());
    expect(quiet.passing!.off).toBe('workout');
    await a.rig.dispose();

    const b = await setup();
    b.controller.setGroupsTuning(QUICK);
    b.controller.selectWorkout(MIXED);
    b.controller.setGroupsForRide(true);
    b.controller.start();
    let shown = 0;
    await b.run(590, (l) => {
      if (l.workout!.mode === 'erg' && !l.workout!.finished) {
        expect(l.passing!.off).toBe('interval');
        expect((l.passing!.active?.fade ?? 0) < 1).toBe(true);
      } else if (l.passing!.active) shown++;
    });
    expect(shown).toBeGreaterThan(0);
    await b.rig.dispose();

    const c = await setup();
    c.controller.setGroupsTuning(QUICK);
    c.controller.selectWorkout(TWENTY_MINUTE_TEST.workout, TWENTY_MINUTE_TEST);
    c.controller.setGroupsForRide(true);
    c.controller.start();
    const test = await c.run(120, (l) => expect(l.passing!.active).toBeNull());
    expect(test.passing!.off).toBe('test');
    await c.rig.dispose();
  });

  it('quick events and groups keep out of each other’s way', async () => {
    const s = settings();
    const t = await setup({ ...s, events: { ...s.events, frequency: 'often' } });
    t.controller.setEventTuning({ notBeforeS: 10, gapS: [60, 60], announceS: 1, windowS: 3 });
    t.controller.setGroupsTuning(QUICK);
    t.controller.start();
    let events = 0;
    let groups = 0;
    await t.run(400, (l) => {
      const g = l.passing?.active;
      if (l.events?.active) events++;
      if (g && g.phase !== 'leaving') groups++;
      expect(!!l.events?.active && !!g && g.phase !== 'leaving').toBe(false);
    });
    expect(events).toBeGreaterThan(0);
    expect(groups).toBeGreaterThan(0);
    await t.rig.dispose();
  });

  describe('in a real group ride', () => {
    const link = (riders: () => GroupRider[], sent: unknown[] = []): GroupLink =>
      ({
        roomCode: 'ABC',
        setLocalState: (s: unknown) => void sent.push(s),
        getRiders: riders,
      }) as unknown as GroupLink;

    it('behind a rider there is a draft, and no simulated group; nothing new is sent', async () => {
      const t = await setup();
      t.controller.setGroupsTuning(QUICK);
      const sent: unknown[] = [];
      let gap = 2.5;
      let over: Partial<GroupRider> = {};
      t.controller.setGroup(link(() => [rider(gap, over)], sent));
      t.controller.start();
      const l = await t.run(60, (x) => expect(x.passing!.active).toBeNull());
      expect(l.passing!.off).toBe('groupRide');
      expect(l.draft).toMatchObject({ behind: 'rider' });
      expect(l.draft!.saving).toBeCloseTo(0.27, 1);
      expect(JSON.stringify(sent)).not.toMatch(/draft|passing|simulated/i);

      // Beside their line there is none, and the indicator says why.
      t.controller.setSide(1.2);
      const beside = await t.run(20);
      expect(beside.draft).toMatchObject({ saving: 0, outOfLine: true });
      t.controller.setSide(0);
      expect((await t.run(15)).draft!.saving).toBeGreaterThan(0.2);
      // A rider whose connection is gone gives none, nor one far ahead or behind.
      over = { stale: true };
      expect((await t.run(20)).draft ?? null).toBeNull();
      over = {};
      for (gap of [40, -3]) expect((await t.run(10)).draft ?? null).toBeNull();
      await t.rig.dispose();
    });

    it('switched off in Settings there is none', async () => {
      const t = await setup(settings({ enabled: false }));
      t.controller.setGroup(link(() => [rider(2.5)]));
      t.controller.start();
      const l = await t.run(30);
      expect(l.draft ?? null).toBeNull();
      await t.controller.finish();
      expect(t.saved.at(-1)!.drafting).toBeUndefined();
      await t.rig.dispose();
    });
  });
});
