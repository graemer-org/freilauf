import type { RecordedRide } from '@freilauf/session';
import { createSimulatedRig } from '@freilauf/sim';
import { generateEpisodeWorkout } from '@freilauf/workouts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import type { RideControllerOptions } from './rideController';
import { RideController } from './rideController';

describe('RideController: the recap block of a finished ride (docs/wrap.md)', () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 2, 1, 17) }));
  afterEach(() => vi.useRealTimers());

  async function setup(extra: Partial<RideControllerOptions> = {}) {
    const rig = createSimulatedRig({ seed: 5 });
    const saves: { ride: RecordedRide; finished: boolean }[] = [];
    const controller = new RideController({
      settings: { ...DEFAULT_SETTINGS, ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 } },
      onLive: () => {},
      saveRide: async (ride, finished) =>
        void saves.push({ ride: structuredClone(ride), finished }),
      ...extra,
    });
    controller.setDevice('trainer', rig.trainer);
    controller.setDevice('controller', rig.controller);
    const connecting = Promise.all([rig.trainer.connect(), rig.controller.connect()]);
    await vi.advanceTimersByTimeAsync(1000);
    await connecting;
    const run = async (seconds: number) => {
      for (let i = 0; i < seconds * 4; i++) {
        await vi.advanceTimersByTimeAsync(250);
        controller.tick();
      }
    };
    return { rig, controller, run, saves };
  }

  it('a free ride: the local offset and what the app adds; autosaves carry no recap', async () => {
    const { rig, controller, run, saves } = await setup({
      utcOffsetMin: () => -300,
      rideRecap: () => ({
        cheers: { named: 2, anonymous: 1, names: ['Anna'] },
        chalkPassed: 3,
        company: { riders: 1, names: [] },
      }),
    });
    controller.start();
    await run(75); // past one autosave
    const done = await controller.finish();
    expect(done?.ride.recap).toEqual({
      v: 1,
      utcOffsetMin: -300,
      cheers: { named: 2, anonymous: 1, names: ['Anna'] },
      chalk: { passed: 3 },
      company: { riders: 1 },
    });
    const autosaves = saves.filter((s) => !s.finished);
    expect(autosaves.length).toBeGreaterThan(0);
    for (const s of autosaves) expect(s.ride.recap).toBeUndefined();
    expect(saves.filter((s) => s.finished)[0]!.ride.recap).toEqual(done!.ride.recap);
    await rig.dispose();
  });

  it('an episode workout is counted with its minutes; failing extras never lose the ride', async () => {
    const { rig, controller, run, saves } = await setup({
      utcOffsetMin: () => 60,
      rideRecap: () => {
        throw new Error('boom');
      },
    });
    const plan = generateEpisodeWorkout({ lengthMin: 22, effort: 'easy', pattern: 'spread' });
    expect(controller.selectWorkout(plan.workout, null, plan)).toBe(true);
    controller.start();
    await run(130);
    const done = await controller.finish();
    expect(done?.ride.recap).toEqual({
      v: 1,
      utcOffsetMin: 60,
      workout: { kind: 'episode', minutes: 2 },
    });
    expect(saves.at(-1)!.finished).toBe(true);
    await rig.dispose();
  });
});
