import type { RecordedRide } from '@freilauf/session';
import { createSimulatedRig } from '@freilauf/sim';
import type { FtpTestProtocol, Workout } from '@freilauf/workouts';
import { RAMP_TEST, TWENTY_MINUTE_TEST } from '@freilauf/workouts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveState, Settings } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { RideController } from './rideController';

const START = Date.UTC(2026, 0, 1);

const settings = (over: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 },
  powerUps: { ...DEFAULT_SETTINGS.powerUps, enabled: false },
  events: { ...DEFAULT_SETTINGS.events, frequency: 'off' },
  drafting: { ...DEFAULT_SETTINGS.drafting, groups: 'off' },
  ...over,
});

async function setup(s: Settings = settings()) {
  const rig = createSimulatedRig({ seed: 3, trainer: { riderEffortW: 160 } });
  const saved: RecordedRide[] = [];
  let live: LiveState | null = null;
  const controller = new RideController({
    settings: s,
    onLive: (l) => (live = l),
    saveRide: async (ride, finished) => void (finished && saved.push(ride)),
  });
  controller.setDevice('trainer', rig.trainer);
  const connecting = rig.trainer.connect();
  await vi.advanceTimersByTimeAsync(1000);
  await connecting;
  /** Rides on and lists the reminders with the state they came in. */
  const run = async (seconds: number, each?: (l: LiveState) => void): Promise<LiveState[]> => {
    const came: LiveState[] = [];
    for (let i = 0; i < seconds * 4; i++) {
      const before = live?.reminders?.active?.seq;
      await vi.advanceTimersByTimeAsync(250);
      controller.tick();
      each?.(live!);
      const now = live!.reminders?.active?.seq;
      if (now !== undefined && now !== before) came.push(live!);
    }
    return came;
  };
  return { rig, controller, run, saved, live: () => live! };
}

describe('RideController: drink and eat reminders (docs/reminders.md)', () => {
  beforeEach(() => vi.useFakeTimers({ now: START }));
  afterEach(() => vi.useRealTimers());

  it('come during a ride by ridden time, go with R, and end with it', async () => {
    const { rig, controller, run, live } = await setup();
    controller.setReminderTuning({ drinkS: 30, eatS: 60 });
    await run(40);
    expect(live().reminders).toBeUndefined();
    controller.start();
    const [first] = await run(20);
    expect(first).toBeUndefined();
    controller.pause();
    expect(await run(60)).toEqual([]);
    controller.start();
    const came = await run(11);
    expect(came.map((l) => l.reminders!.active!.kinds)).toEqual([['drink']]);
    expect(controller.dismissReminder()).toBe(true);
    expect(live().reminders).toEqual({ active: null });
    expect(controller.dismissReminder()).toBe(false);
    expect((await run(31)).map((l) => l.reminders!.active!.kinds)).toEqual([['drink', 'eat']]);
    await controller.finish();
    expect(live().reminders).toBeUndefined();
    await rig.dispose();
  });

  it('wait for a quick event to be over', async () => {
    const { rig, controller, run } = await setup(
      settings({ events: { frequency: 'often', workouts: {} } }),
    );
    // An event nearly all the time: whatever second the reminder is due at, one is there or near.
    controller.setEventTuning({ notBeforeS: 10, gapS: [6, 6], announceS: 8, kinds: ['dog'] });
    controller.setReminderTuning({ drinkS: 24, eatS: 7000 });
    controller.start();
    let waited = 0;
    const came = await run(200, (l) => {
      if (l.events?.active && l.ride.elapsedS > 24 && l.ride.elapsedS % 24 < 0.25) waited++;
    });
    expect(came.length).toBeGreaterThan(3);
    expect(waited).toBeGreaterThan(0);
    for (const l of came) expect(l.events?.active ?? null).toBeNull();
    await rig.dispose();
  });

  it('come in ERG steps, but not around a change of step', async () => {
    const workout = {
      id: 'steps',
      name: 'Steps',
      steps: [
        { kind: 'steady', durationS: 60, power: 0.6 },
        { kind: 'steady', durationS: 120, power: 0.8 },
      ],
    } as unknown as Workout;
    const { rig, controller, run } = await setup();
    controller.selectWorkout(workout);
    controller.setReminderTuning({ drinkS: 50, eatS: 7000 });
    controller.start();
    const came = await run(140);
    expect(came.map((l) => Math.round(l.ride.elapsedS))).toEqual([67, 100]);
    expect(came[1]!.workout!.mode).toBe('erg');
    await rig.dispose();
  });

  const inTest = async (test: FtpTestProtocol, seconds: number): Promise<[number, string][]> => {
    const { rig, controller, run } = await setup();
    controller.selectWorkout(test.workout, test);
    controller.setReminderTuning({ drinkS: 240, eatS: 300 });
    // The rider follows the target, so that the ramp goes on.
    controller.start();
    const came = await run(seconds, (l) => {
      rig.trainer.setRiderEffort(l.workout?.targetPowerW ?? 200);
    });
    await rig.dispose();
    return came.map((l) => [Math.round(l.workout!.elapsedS), l.reminders!.active!.kinds.join('+')]);
  };

  it('20-minute FTP test: only drinking, and nothing in the last five minutes of the effort', async () => {
    const steps = TWENTY_MINUTE_TEST.workout.steps;
    const total = steps.reduce(
      (n, s) =>
        n + (s.kind === 'intervals' ? s.repeat * (s.onDurationS + s.offDurationS) : s.durationS),
      0,
    );
    const endS = total - 600;
    const came = await inTest(TWENTY_MINUTE_TEST, total - 5);
    expect(new Set(came.map(([, k]) => k))).toEqual(new Set(['drink']));
    expect(came.filter(([s]) => s >= endS - 300 && s < endS)).toEqual([]);
    // In the effort before that there are some, and one right after it.
    expect(came.filter(([s]) => s > endS - 1200 && s < endS - 300).length).toBeGreaterThan(2);
    expect(came.find(([s]) => s >= endS)![0]).toBeLessThan(endS + 12);
  }, 60_000);

  it('ramp test: only before the ramp', async () => {
    const came = await inTest(RAMP_TEST, 900);
    expect(came).toEqual([[240, 'drink']]);
  }, 60_000);

  it('by energy they follow the estimate of the ride', async () => {
    const { rig, controller, run } = await setup();
    controller.updateSettings(
      settings({
        reminders: {
          drink: { ...DEFAULT_SETTINGS.reminders.drink, enabled: false },
          eat: { ...DEFAULT_SETTINGS.reminders.eat, mode: 'energy' },
        },
      }),
    );
    controller.setReminderTuning({ eatG: 3 });
    controller.start();
    const came = await run(240);
    expect(came.length).toBeGreaterThan(0);
    came.forEach((l, i) => expect(l.energy!.carbG).toBeCloseTo(3 * (i + 1), 0));
    await rig.dispose();
  });

  it('never touch the ride: the same samples and trainer commands with and without them', async () => {
    const ride = async (on: boolean) => {
      vi.setSystemTime(START);
      const d = DEFAULT_SETTINGS.reminders;
      const { rig, controller, run, saved } = await setup({
        ...DEFAULT_SETTINGS,
        ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 },
        reminders: { drink: { ...d.drink, enabled: on }, eat: { ...d.eat, enabled: on } },
      });
      const quick = { notBeforeS: 10, gapS: [15, 15] };
      controller.setEventTuning(quick);
      controller.setGroupsTuning(quick);
      controller.setReminderTuning({ drinkS: 12, eatS: 30 });
      controller.start();
      const { length } = await run(240);
      await controller.finish();
      const commands = [...rig.trainer.commands];
      await rig.dispose();
      return { length, commands, samples: saved.at(-1)!.samples };
    };
    const without = await ride(false);
    const withThem = await ride(true);
    expect(without.length).toBe(0);
    expect(withThem.length).toBeGreaterThan(5);
    expect(withThem.samples).toEqual(without.samples);
    expect(withThem.commands).toEqual(without.commands);
  });
});
