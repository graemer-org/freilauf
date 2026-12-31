/** The card that A, B and the d-pad answer, from the controller and the keyboard (shared/prompt.ts). */
import type { ControllerButton } from '@freilauf/devices';
import { createSimulatedRig } from '@freilauf/sim';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControllerAction, LiveState, Settings } from '../../shared/contract';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import { RideController } from './rideController';

const FAR = { notBeforeS: 7000 };
const GROUP = {
  notBeforeS: 5,
  gapS: [5, 5],
  aheadShare: 0,
  kinds: ['touring'],
  askAfterS: [8, 8],
  askS: 20,
  pullS: 20,
};
const POTHOLES = { notBeforeS: 5, gapS: [5, 5], announceS: 2, windowS: 6, kinds: ['pothole'] };

async function setup(
  tuning: { groups?: object; events?: object; reminders?: object; powerUps?: object },
  buttons: Partial<Record<ControllerButton, ControllerAction>> = {},
) {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    shifting: {
      ...DEFAULT_SETTINGS.shifting,
      buttons: { ...DEFAULT_SETTINGS.shifting.buttons, ...buttons },
    },
    ride: { ...DEFAULT_SETTINGS.ride, countdownS: 0 },
    powerUps: { ...DEFAULT_SETTINGS.powerUps, enabled: tuning.powerUps !== undefined },
  };
  const rig = createSimulatedRig({ seed: 3, trainer: { riderEffortW: 160 } });
  let live: LiveState | null = null;
  let base = 160;
  const controller = new RideController({
    settings,
    onLive: (l) => (live = l),
    saveRide: async () => undefined,
  });
  controller.setDevice('trainer', rig.trainer);
  controller.setDevice('controller', rig.controller);
  const connecting = Promise.all([rig.trainer.connect(), rig.controller.connect()]);
  await vi.advanceTimersByTimeAsync(1000);
  await connecting;
  controller.setGroupsTuning(tuning.groups ?? FAR);
  controller.setEventTuning(tuning.events ?? FAR);
  controller.setReminderTuning(tuning.reminders ?? { drinkS: 7000, eatS: 7000 });
  if (tuning.powerUps) controller.setPowerUpTuning(tuning.powerUps);
  controller.start();
  /** Holds the wheel of a group (as in rideController.drafting.test.ts). */
  const effort = (l: LiveState): number => {
    const g = l.passing?.active;
    if (!g || g.phase === 'coming') return base;
    const tail = g.riders.at(-1)!.gapM;
    if (!g.joined) return tail > -2 ? 300 : 160;
    return Math.max(40, 135 + 25 * (tail - 2.4) + 60 * (g.speedMps - l.ride.speedMps));
  };
  const tick = async (n = 1): Promise<LiveState> => {
    for (let i = 0; i < n; i++) {
      await vi.advanceTimersByTimeAsync(250);
      controller.tick();
      rig.trainer.setRiderEffort(effort(live!));
    }
    return live!;
  };
  const until = async (pred: (l: LiveState) => boolean, maxS = 200): Promise<LiveState> => {
    for (let i = 0; i < maxS * 4; i++) if (pred(await tick())) return live!;
    throw new Error(`not reached: ${JSON.stringify([live?.prompt, live?.passing?.active])}`);
  };
  const asked = () => until((l) => l.prompt?.id === 'turn');
  const ease = (watts: number): void => void (base = watts);
  return { ease, rig, pad: rig.controller, controller, tick, until, asked, live: () => live! };
}

describe('RideController: the card that A, B and the d-pad answer', () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) }));
  afterEach(() => vi.useRealTimers());

  it('left and right choose at once and do not steer; A takes the turn', async () => {
    const t = await setup({ groups: GROUP });
    expect((await t.asked()).prompt).toEqual({ id: 'turn', choice: 'yes' });
    t.pad.press('right');
    // Without waiting for a tick.
    expect(t.live().prompt!.choice).toBe('no');
    expect((await t.tick()).steering).toBe(0);
    t.pad.release('right');
    t.pad.tap('right');
    expect(t.live().prompt!.choice).toBe('no');
    t.pad.press('left');
    expect(t.live().prompt!.choice).toBe('yes');
    expect((await t.tick()).steering).toBe(0);
    t.pad.release('left');
    t.pad.tap('a');
    expect(t.live().prompt).toBeNull();
    expect((await t.tick(2)).passing!.active!.turn!.phase).toBe('toFront');
    expect(t.live().prompt).toBeUndefined();
    await t.rig.dispose();
  });

  it('A on the other choice, and B on any, decline', async () => {
    for (const taps of [['right', 'a'], ['b']] as const) {
      const t = await setup({ groups: GROUP });
      await t.asked();
      for (const b of taps) t.pad.tap(b);
      const l = await t.tick(2);
      expect(l.prompt).toBeUndefined();
      expect(l.passing!.active!.joined).toBe(true);
      expect(l.passing!.active!.turn).toBeNull();
      await t.rig.dispose();
    }
  });

  it('steering comes back after the answer, held through it or let go in between', async () => {
    const t = await setup({ groups: GROUP });
    await t.asked();
    t.pad.press('right');
    expect((await t.tick()).steering).toBe(0);
    // Levers steer on.
    t.pad.setPaddle('left', -1);
    expect((await t.tick()).steering).not.toBe(0);
    t.pad.setPaddle('left', 0);
    t.pad.tap('b');
    expect((await t.tick()).steering).toBe(1);
    t.pad.release('right');
    expect((await t.tick()).steering).toBe(0);
    await t.rig.dispose();

    const u = await setup({ groups: GROUP });
    await u.until((l) => l.passing?.active?.phase === 'in');
    u.pad.press('left');
    expect((await u.tick()).steering).toBe(-1);
    await u.asked();
    expect((await u.tick()).steering).toBe(0);
    // Already held: it steered, it does not choose.
    expect(u.live().prompt!.choice).toBe('yes');
    u.pad.release('left');
    u.pad.tap('b');
    expect((await u.tick()).steering).toBe(0);
    u.pad.press('left');
    expect((await u.tick()).steering).toBe(-1);
    await u.rig.dispose();
  });

  it('mapped buttons do their own job without a card, and shifters always', async () => {
    const t = await setup(
      { groups: GROUP },
      { a: 'startPause', b: 'shiftUp', left: 'shiftDown', y: 'steerLeft' },
    );
    const gear = (await t.tick(4)).ride.gear;
    t.pad.tap('b');
    t.pad.tap('b');
    t.pad.tap('left');
    expect((await t.tick()).ride.gear).toBe(gear + 1);
    t.pad.tap('a');
    expect(t.controller.rideState).toBe('paused');
    t.pad.tap('a');
    expect(t.controller.rideState).toBe('riding');

    await t.asked();
    const now = t.live().ride.gear;
    t.pad.tap('left');
    expect((await t.tick()).ride.gear).toBe(now);
    t.pad.tap('shiftUpRight');
    expect((await t.tick()).ride.gear).toBe(now + 1);
    // Another button set to steer is not part of the choice.
    t.pad.press('y');
    expect((await t.tick()).steering).toBe(-1);
    t.pad.release('y');
    t.pad.tap('a');
    expect(t.controller.rideState).toBe('riding');
    expect((await t.tick(2)).passing!.active!.turn!.phase).toBe('toFront');
    t.pad.tap('a');
    expect(t.controller.rideState).toBe('paused');
    await t.rig.dispose();
  });

  it('A or B puts a reminder away; left and right go on steering', async () => {
    const t = await setup({ reminders: { drinkS: 20, eatS: 7000 } });
    for (const button of ['a', 'b'] as const) {
      expect((await t.until((l) => !!l.prompt)).prompt).toEqual({ id: 'reminder', choice: null });
      t.pad.press('left');
      expect((await t.tick()).steering).toBe(-1);
      t.pad.release('left');
      expect(t.live().reminders!.active).not.toBeNull();
      t.pad.tap(button);
      expect(t.live().reminders!.active).toBeNull();
      expect(t.live().prompt).toBeNull();
    }
    await t.rig.dispose();
  });

  it('a pothole comes first: A dodges it, and so does a short tap of the d-pad', async () => {
    const t = await setup({ events: POTHOLES, reminders: { drinkS: 7000, eatS: 7000 } });
    for (const button of ['a', 'left', 'b'] as const) {
      await t.until((l) => l.prompt?.id === 'event');
      t.pad.tap(button);
      await t.until((l) => l.events?.active?.phase === 'made', 12);
      await t.until((l) => !l.events?.active, 12);
    }
    await t.rig.dispose();
  });

  it('with two cards open, the more urgent one is answered first', async () => {
    // A reminder waits for other cards, but they do not wait for it.
    const t = await setup({
      events: { ...POTHOLES, notBeforeS: 22 },
      reminders: { drinkS: 20, eatS: 7000, showS: 60 },
    });
    await t.until((l) => l.prompt?.id === 'reminder');
    await t.until((l) => l.prompt?.id === 'event');
    expect(t.live().reminders!.active).not.toBeNull();
    t.pad.tap('a');
    expect(t.live().prompt!.id).toBe('reminder');
    t.pad.tap('a');
    expect(t.live().reminders!.active).toBeNull();
    await t.rig.dispose();
  });

  it('B waves a challenge away; A leaves it, as it is accepted by riding', async () => {
    const t = await setup(
      { powerUps: { challenge: { notBeforeS: 20, recentS: 10, baselineS: 15, offerS: 40 } } },
      { a: 'shiftUp' },
    );
    await t.tick(120);
    t.ease(110);
    const { gear } = (await t.until((l) => l.prompt?.id === 'challenge', 60)).ride;
    t.pad.tap('a');
    expect((await t.tick()).ride.gear).toBe(gear + 1);
    expect(t.live().prompt!.id).toBe('challenge');
    t.pad.tap('b');
    expect((await t.tick()).powerUps!.challenge).toBeNull();
    await t.rig.dispose();
  });

  it('the keyboard goes the same way, and is not used up without a card', async () => {
    const t = await setup({ groups: GROUP });
    await t.tick();
    for (const input of ['left', 'right', 'confirm', 'decline'] as const)
      expect(t.controller.promptInput(input, 'keyboard')).toBe(false);
    await t.asked();
    expect(t.controller.promptInput('right', 'keyboard')).toBe(true);
    expect(t.live().prompt!.choice).toBe('no');
    expect(t.controller.promptInput('decline', 'keyboard')).toBe(true);
    expect((await t.tick(2)).passing!.active!.turn).toBeNull();
    await t.rig.dispose();
  });
});
