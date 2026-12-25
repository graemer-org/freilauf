import { getBuiltinRoute } from '@freilauf/routes';
import type { RecordedRide } from '@freilauf/session';
import { createSimulatedRig } from '@freilauf/sim';
import type { Workout } from '@freilauf/workouts';
import { TWENTY_MINUTE_TEST } from '@freilauf/workouts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveState, Settings } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import type { EventSettings } from '../../shared/rideEvents';
import { RideController } from './rideController';

const START = Date.UTC(2026, 0, 1);
const QUICK = { notBeforeS: 10, gapS: [5, 5], announceS: 1, windowS: 4, resultS: 2 };
const loop = getBuiltinRoute('builtin-rolling-loop')!;

const MIXED: Workout = {
  id: 'mixed',
  name: 'Mixed',
  steps: [
    { kind: 'steady', durationS: 60, power: 0.6 },
    { kind: 'freeRide', durationS: 180 },
    { kind: 'steady', durationS: 120, power: 0.5 },
  ],
} as unknown as Workout;

const settings = (events: Partial<EventSettings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 },
  powerUps: { ...DEFAULT_SETTINGS.powerUps, enabled: false },
  events: { ...DEFAULT_SETTINGS.events, ...events },
});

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
  const until = async (pred: (l: LiveState) => boolean, maxS = 60) => {
    for (let i = 0; i < maxS * 4; i++) if (pred(await run(0.25))) return live!;
    throw new Error('condition not reached');
  };
  return { rig, controller, run, until, saved };
}

describe('RideController: quick events (docs/events.md)', () => {
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => vi.useRealTimers());

  it('a controller button dodges and keeps doing its own job; the ride keeps the counters', async () => {
    const { rig, controller, run, until, saved } = await setup();
    controller.setEventTuning({ ...QUICK, kinds: ['pothole'] });
    expect((await run(1)).events).toBeUndefined();
    controller.start();
    const up = await until((l) => l.events?.active?.phase === 'announce');
    const gear = up.ride.gear;
    rig.controller.tap('shiftUpRight');
    const made = await until((l) => l.events?.active?.phase === 'made', 5);
    expect(made.events).toMatchObject({ on: true, off: null, seen: 1, made: 1, points: 10 });
    expect(made.ride.gear).toBe(gear + 1);
    await until((l) => l.events?.active?.phase === 'missed');
    const done = await controller.finish();
    expect(done!.events).toEqual({ seen: 2, made: 1, bestStreak: 1, points: 10 });
    expect(saved.at(-1)!.recap?.events).toEqual({
      seen: 2,
      made: 1,
      bestStreak: 1,
      kinds: { pothole: 1 },
    });
    await rig.dispose();
  });

  it('events never touch the recording: the same ride with and without them', async () => {
    const samples = async (frequency: 'off' | 'often') => {
      vi.setSystemTime(START);
      const { rig, controller, run, saved } = await setup(settings({ frequency }));
      controller.setEventTuning(QUICK);
      controller.selectRoute(loop);
      controller.start();
      let seen = 0;
      await run(120, (l) => (seen = l.events?.seen ?? 0));
      await controller.finish();
      await rig.dispose();
      return { seen, ride: saved.at(-1)! };
    };
    const without = await samples('off');
    const withEvents = await samples('often');
    expect(without.seen).toBe(0);
    expect(withEvents.seen).toBeGreaterThan(3);
    expect(withEvents.ride.samples).toEqual(without.ride.samples);
  });

  it('switched off for the ride at once, and on again; only for this ride', async () => {
    const { rig, controller, run, until } = await setup();
    controller.setEventTuning({ ...QUICK, kinds: ['dog'] });
    controller.start();
    await until((l) => l.events?.active != null);
    controller.setEventsForRide(false);
    const off = await run(30, (l) => expect(l.events!.active).toBeNull());
    expect(off.events).toMatchObject({ on: false, off: 'ride', seen: 0 });
    controller.setEventsForRide(true);
    await until((l) => l.events?.active != null);
    controller.setEventsForRide(false);
    await controller.finish();
    expect(controller.eventsOn).toBe(true);
    await rig.dispose();
  });

  it('a workout: none by default; when wanted, only in its free sections', async () => {
    const a = await setup();
    a.controller.setEventTuning(QUICK);
    a.controller.selectWorkout(MIXED);
    a.controller.start();
    const quiet = await a.run(200, (l) => expect(l.events!.active).toBeNull());
    expect(quiet.events).toMatchObject({ on: false, off: 'workout', seen: 0 });
    await a.rig.dispose();

    const b = await setup(settings({ workouts: { mixed: true } }));
    b.controller.setEventTuning(QUICK);
    b.controller.selectWorkout(MIXED);
    b.controller.start();
    let shown = 0;
    await b.run(340, (l) => {
      if (l.workout!.mode === 'erg' && !l.workout!.finished) {
        expect(l.events!.active).toBeNull();
        expect(l.events!.off).toBe('interval');
      } else if (l.events!.active) shown++;
    });
    expect(shown).toBeGreaterThan(20);
    await b.rig.dispose();
  });

  it('never in an FTP test, not even when switched on', async () => {
    const { rig, controller, run } = await setup();
    controller.setEventTuning(QUICK);
    controller.selectWorkout(TWENTY_MINUTE_TEST.workout, TWENTY_MINUTE_TEST);
    controller.setEventsForRide(true);
    controller.start();
    const l = await run(60, (x) => expect(x.events!.active).toBeNull());
    expect(l.events!.off).toBe('test');
    await rig.dispose();
  });

  it('Rumble: a missed event costs 8 m of the race, and nothing of the ride', async () => {
    const s = { ...settings(), powerUps: { enabled: true, challenges: false } };
    const { rig, controller, until } = await setup(s);
    controller.setEventTuning({ ...QUICK, kinds: ['dog'] });
    controller.setPowerUpTuning({ spacingM: [90_000, 100_000] });
    controller.setGroup({
      roomCode: 'ABCDEF',
      setLocalState: () => {},
      getRiders: () => [],
      getRules: () => ({ powerUps: true, mode: 'rumble' }),
    });
    controller.start();
    const act = await until((l) => l.events?.active?.phase === 'act');
    const before = act.powerUps!.raceOffsetM;
    const missed = await until((l) => l.events?.active?.phase === 'missed');
    expect(missed.events!.missCostM).toBe(8);
    const after = await until((l) => l.events?.active === null);
    expect(after.powerUps!.raceOffsetM).toBeCloseTo(before - 8, 5);
    await rig.dispose();
  });

  it('a pause takes back what is under way', async () => {
    const { rig, controller, run, until } = await setup();
    controller.setEventTuning({ ...QUICK, kinds: ['dog'] });
    controller.start();
    await until((l) => l.events?.active != null);
    controller.pause();
    expect((await run(2)).events).toMatchObject({ active: null, seen: 0 });
    await rig.dispose();
  });
});
