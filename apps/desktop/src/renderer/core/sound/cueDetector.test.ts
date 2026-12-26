import type { DeviceKind } from '@freilauf/devices';
import { describe, expect, it } from 'vitest';
import type { GhostLive, LiveState, WorkoutLive } from '../../../shared/contract';
import type { PowerUpLive } from '../../../shared/powerUps';
import type { CueInput, SoundAction } from './cueDetector';
import { CueDetector, stepCue } from './cueDetector';
import { announcementText } from './speech';

type State = 'idle' | 'riding' | 'paused';

const device = (state: string) => ({ name: 'D', state });
const live = (state: State, over: Partial<LiveState> = {}): LiveState =>
  ({
    ride: { state },
    devices: {
      trainer: device('connected'),
      heartRate: device('connected'),
      controller: device('connected'),
    },
    group: null,
    localName: 'Rider',
    ...over,
  }) as unknown as LiveState;

const input = (l: LiveState, over: Partial<CueInput> = {}): CueInput => ({
  live: l,
  ftpW: 200,
  ...over,
});

/** Feeds states 250 ms apart and collects what each one caused. */
function feeder() {
  const d = new CueDetector();
  let now = 0;
  return {
    feed(i: CueInput, ms = 250): SoundAction[] {
      now += ms;
      return d.update(i, now);
    },
  };
}
const cues = (a: SoundAction[]): string[] => a.flatMap((x) => (x.type === 'play' ? [x.cue] : []));
const said = (a: SoundAction[]): string[] =>
  a.flatMap((x) => (x.type === 'say' ? [announcementText(x.announcement)] : []));
const delays = (a: SoundAction[]): [string, number][] =>
  a.flatMap((x) => (x.type === 'play' ? [[x.cue, Number((x.delayS ?? 0).toFixed(3))]] : []));

/** 60 s at 120 W, 240 s at 220 W, 120 s at 100 W, 60 s at 90 W. */
const STEPS: [number, number][] = [
  [60, 120],
  [240, 220],
  [120, 100],
  [60, 90],
];
const TOTAL = STEPS.reduce((n, [d]) => n + d, 0);
function workout(t: number, over: Partial<WorkoutLive> = {}): WorkoutLive {
  let start = 0;
  let i = 0;
  while (i < STEPS.length && t >= start + STEPS[i]![0]) start += STEPS[i++]![0];
  const step = STEPS[i];
  const next = STEPS[i + 1];
  return {
    id: 'w',
    name: 'W',
    mode: step ? 'erg' : 'free',
    label: `${i}`,
    targetPowerW: step ? step[1] : null,
    elapsedS: Math.min(t, TOTAL),
    totalDurationS: TOTAL,
    segmentElapsedS: step ? t - start : 0,
    segmentRemainingS: step ? start + step[0] - t : 0,
    totalRemainingS: Math.max(0, TOTAL - t),
    ...(next ? { next: { label: 'n', targetPowerW: next[1], durationS: next[0] } } : {}),
    intensity: 1,
    finished: !step,
    started: true,
    ...over,
  };
}
const at = (t: number, over: Partial<WorkoutLive> = {}, more: Partial<CueInput> = {}): CueInput =>
  input(live('riding', { workout: workout(t, over) }), more);

describe('quick events', () => {
  const at = (seq: number, phase: string, reaction = 'sprint') =>
    input(live('riding', { events: { active: { seq, phase, reaction } } as never }));
  it('announced once, then made or missed, by what the rider does about it', () => {
    const f = feeder();
    f.feed(input(live('riding')));
    expect(cues(f.feed(at(1, 'announce')))).toEqual(['event-sprint']);
    expect(cues(f.feed(at(1, 'announce')))).toEqual([]);
    expect(cues(f.feed(at(1, 'act')))).toEqual([]);
    expect(cues(f.feed(at(1, 'made')))).toEqual(['event-sprint-made']);
    expect(cues(f.feed(at(1, 'made')))).toEqual([]);
    for (const r of ['cadence', 'ease', 'dodge']) {
      const seq = r.length + 10;
      expect(cues(f.feed(at(seq, 'announce', r)))).toEqual([`event-${r}`]);
      expect(cues(f.feed(at(seq, 'missed', r)))).toEqual([`event-${r}-missed`]);
    }
    expect(cues(f.feed(input(live('riding', { events: { active: null } as never }))))).toEqual([]);
  });
});

describe('ride and countdown', () => {
  it('books the last three ticks and the start tone once', () => {
    const f = feeder();
    const cd = (remainingS: number) =>
      input(live('idle', { countdown: { kind: 'start', remainingS, totalS: 5 } }));
    f.feed(input(live('idle')));
    expect(f.feed(cd(5))).toEqual([]);
    expect(delays(f.feed(cd(4.4), 600))).toEqual([
      ['tick', 1.4],
      ['tick', 2.4],
      ['tick', 3.4],
      ['ride-start', 4.4],
    ]);
    expect(f.feed(cd(4.15))).toEqual([]);
    // Zero: the booked tone is the start; nothing else plays.
    expect(cues(f.feed(input(live('riding')), 4150))).toEqual([]);
  });

  it('a 3 s countdown ticks at once; cancelling unbooks everything', () => {
    const f = feeder();
    f.feed(input(live('paused')));
    const a = f.feed(
      input(live('paused', { countdown: { kind: 'resume', remainingS: 3, totalS: 3 } })),
    );
    expect(delays(a)).toEqual([
      ['tick', 0],
      ['tick', 1],
      ['tick', 2],
      ['ride-resumed', 3],
    ]);
    expect(f.feed(input(live('paused')))).toEqual([{ type: 'cancel', group: 'countdown' }]);
  });

  it('start without a countdown, pause, resume, finish', () => {
    const f = feeder();
    const seq: State[] = ['idle', 'riding', 'paused', 'riding', 'idle'];
    expect(seq.flatMap((s) => cues(f.feed(input(live(s)))))).toEqual([
      'ride-start',
      'ride-paused',
      'ride-resumed',
      'ride-finished',
    ]);
  });

  it('announces a start together', () => {
    const f = feeder();
    f.feed(input(live('idle')));
    const cd = { kind: 'group' as const, remainingS: 10, totalS: 10 };
    expect(cues(f.feed(input(live('idle', { countdown: cd }))))).toEqual(['group-start']);
  });
});

describe('workout', () => {
  it('pre-roll: three ticks and the right tone, on time, once', () => {
    const f = feeder();
    f.feed(at(55));
    expect(delays(f.feed(at(55.6)))).toEqual([
      ['tick', 1.4],
      ['tick', 2.4],
      ['tick', 3.4],
      ['step-harder', 4.4],
    ]);
    const rest = [55.85, 57, 59, 59.9].flatMap((t) => f.feed(at(t)));
    expect(cues(rest)).toEqual([]);
    expect(cues(f.feed(at(60.1), 4200))).toEqual([]);
  });

  it('survives timers slowed to one per second: the pre-roll is still complete', () => {
    for (const offset of [0, 0.25, 0.5, 0.75]) {
      const f = feeder();
      const all: SoundAction[] = [];
      for (let t = 50 + offset; t < 64; t++) all.push(...f.feed(at(t), 1000));
      expect(cues(all)).toEqual(['tick', 'tick', 'tick', 'step-harder']);
    }
  });

  it('recovery, last step and the end', () => {
    const f = feeder();
    f.feed(at(296));
    const run = (t: number, ms: number) => cues(f.feed(at(t), ms));
    expect(run(296.2, 200)).toContain('step-recovery');
    expect(run(300.1, 3900)).toEqual([]);
    expect(run(416.5, 116_400)).toContain('step-last');
    expect(run(420.1, 3600)).toEqual([]);
    expect(run(476.5, 56_400)).toEqual(['tick', 'tick', 'tick', 'workout-finished']);
    expect(run(480, 3500)).toEqual([]);
  });

  it('skipping during the pre-roll cancels it and plays the tone now', () => {
    const f = feeder();
    f.feed(at(56.7));
    f.feed(at(57));
    const a = f.feed(at(60));
    expect(a[0]).toEqual({ type: 'cancel', group: 'step' });
    expect(cues(a)).toEqual(['step-harder']);
  });

  it('pausing during the pre-roll cancels it; it is booked again after resuming', () => {
    const f = feeder();
    f.feed(at(57));
    f.feed(at(57.5));
    const paused = { ...at(57.7), live: live('paused', { workout: workout(57.7) }) };
    const a = f.feed(paused);
    expect(a).toContainEqual({ type: 'cancel', group: 'step' });
    expect(cues(a)).toEqual(['ride-paused']);
    expect(cues(f.feed(paused))).toEqual([]);
    expect(cues(f.feed(at(57.7), 60_000))).toEqual(['ride-resumed', 'tick', 'tick', 'step-harder']);
  });

  it('target changed by intensity or FTP, not by a ramp', () => {
    const f = feeder();
    f.feed(at(70));
    expect(cues(f.feed(at(71, { targetPowerW: 231, intensity: 1.05 })))).toEqual(['target-up']);
    expect(cues(f.feed(at(72, { targetPowerW: 220, intensity: 1 })))).toEqual(['target-down']);
    expect(cues(f.feed(at(73, { targetPowerW: 224 })))).toEqual([]);
    expect(cues(f.feed(at(74, { targetPowerW: 250 }, { ftpW: 220 })))).toEqual(['target-up']);
  });

  it('episode: hard blocks have their own start and end', () => {
    const hardAt = (t: number) => t >= 60 && t < 300;
    const f = feeder();
    f.feed(at(50, {}, { hardAt }));
    expect(cues(f.feed(at(56, {}, { hardAt })))).toContain('hard-start');
    expect(cues(f.feed(at(296, {}, { hardAt }), 239_000))).toEqual([
      'tick',
      'tick',
      'tick',
      'hard-end',
    ]);
  });

  it('"hard now" in the middle of a step', () => {
    const f = feeder();
    f.feed(at(20, {}, { hardAt: () => false }));
    const inserted = at(
      20.25,
      { segmentElapsedS: 0.1, segmentRemainingS: 119.9, targetPowerW: 220 },
      { hardAt: (t) => t >= 20.1 && t < 140 },
    );
    expect(cues(f.feed(inserted))).toEqual(['hard-start']);
  });

  it('says each change once, 10 s ahead, and at once after a skip', () => {
    const f = feeder();
    f.feed(input(live('idle', { workout: workout(0, { started: false }) })));
    expect(said(f.feed(at(0)))).toEqual(['1 minute at 120 watts']);
    const ahead = [48, 49.9, 50.1, 50.35, 52, 56, 59.9, 60.1, 61].flatMap((t) => f.feed(at(t)));
    expect(said(ahead)).toEqual(['Next: 4 minutes at 220 watts']);
    expect(said(f.feed(at(300)))).toEqual(['Recovery, 2 minutes']);
    expect(said(f.feed(at(411), 111_000))).toEqual(['Last step: 1 minute at 90 watts']);
    expect(said(f.feed(at(480), 69_000))).toEqual(['Workout complete']);
  });

  it('chooses the tone from power', () => {
    const c = (fromW: number | null, toW: number | null) =>
      stepCue({ fromW, toW, ftpW: 200, last: false, fromHard: false, toHard: false });
    expect(c(100, 180)).toBe('step-harder');
    expect(c(220, 170)).toBe('step-easier');
    expect(c(220, 110)).toBe('step-recovery');
    expect(c(150, 151)).toBe('step-next');
    expect(c(150, null)).toBe('step-next');
  });
});

describe('power-ups and Rumble', () => {
  const pu = (over: Partial<PowerUpLive> = {}): PowerUpLive => ({
    blocked: null,
    held: null,
    hand: [],
    capacity: 1,
    canActivate: false,
    effect: null,
    challenge: null,
    upcoming: [],
    raceOffsetM: 0,
    picked: 0,
    used: 0,
    event: null,
    ...over,
  });
  const run = (states: PowerUpLive[]): string[][] => {
    const f = feeder();
    f.feed(input(live('riding', { powerUps: pu() })));
    return states.map((p) => cues(f.feed(input(live('riding', { powerUps: p })))));
  };
  const rumble = (over: Partial<NonNullable<PowerUpLive['rumble']>>) =>
    ({
      slots: [],
      slotNotes: [],
      slotTargets: [],
      hit: null,
      cape: null,
      protection: null,
      immuneS: 0,
      gainM: 0,
      lossM: 0,
      incoming: null,
      outgoing: null,
      puddles: [],
      ...over,
    }) as NonNullable<PowerUpLive['rumble']>;
  const effect = (kind: 'tailwind' | 'energyBar' | 'downhill', phase: 'armed' | 'active') => ({
    kind,
    phase,
    remainingS: 1,
    durationS: 15,
  });

  it('collect, use, run out', () => {
    expect(
      run([
        pu({ picked: 1, hand: ['tailwind'] }),
        pu({ picked: 1, used: 1, effect: effect('tailwind', 'active') }),
        pu({ picked: 1, used: 1 }),
      ]),
    ).toEqual([['item-collected'], ['item-used'], ['effect-ended']]);
  });

  it('mischief sounds different, the energy bar has its own end, an armed boost starts later', () => {
    expect(
      run([
        pu({ picked: 1, hand: ['tacks'] }),
        pu({ picked: 1, used: 1 }),
        pu({ picked: 1, used: 1, effect: effect('energyBar', 'active') }),
        pu({ picked: 1, used: 1 }),
        pu({ picked: 1, used: 1, effect: effect('downhill', 'armed') }),
        pu({ picked: 1, used: 1, effect: effect('downhill', 'active') }),
      ]),
    ).toEqual([['hazard-collected'], ['attack-used'], [], ['energy-low'], [], ['item-used']]);
  });

  it('hits, the cape, rough road, the team car', () => {
    const hit = (kind: 'tacks' | 'chain' | 'bottle' | 'hornets') =>
      pu({ rumble: rumble({ hit: { kind, by: 'B', remainingS: 5, durationS: 5 } }) });
    expect(run([hit('tacks')])).toEqual([['flat-tyre']]);
    expect(run([hit('chain'), pu({ rumble: rumble({}) })])).toEqual([
      ['chain-off'],
      ['effect-ended'],
    ]);
    expect(run([hit('bottle')])).toEqual([['hit-splash']]);
    expect(run([hit('hornets')])).toEqual([['hit-hornets']]);
    const blocked = { seq: 1, kind: 'bottle' as const, by: 'B', result: 'blocked' as const };
    expect(run([pu({ rumble: rumble({ incoming: blocked }) })])).toEqual([['hit-blocked']]);
    const terrain = { variant: 'gravel' as const, by: 'B' };
    expect(run([pu({ rumble: rumble({ terrain }) })])).toEqual([['rough-start']]);
    const supply = { seq: 1, kinds: ['tool' as const] };
    expect(run([pu({ used: 1, hand: ['tool'], rumble: rumble({ supply }) })])).toEqual([
      ['team-car'],
    ]);
  });
});

describe('ghost', () => {
  const g = (gapM: number, over: Partial<GhostLive> = {}): CueInput =>
    input(
      live('riding', {
        ghost: {
          status: 'racing',
          label: 'Best',
          gapM,
          gapS: gapM / 8,
          aheadM: -gapM,
          speedMps: 8,
          ghostDone: false,
          note: null,
          splits: [],
          ...over,
        },
      }),
    );
  const run = (states: CueInput[]) => {
    const f = feeder();
    f.feed(g(0));
    return states.flatMap((s) => cues(f.feed(s)));
  };

  it('passes need a clear gap, and the first side is not a pass', () => {
    expect(run([g(1), g(4), g(1), g(-1), g(2), g(-2), g(-4), g(-9), g(1), g(5)])).toEqual([
      'ghost-overtakes',
      'ghost-passed',
    ]);
  });

  it('the finish, won and lost', () => {
    expect(run([g(9), g(9, { status: 'finished' }), g(9, { status: 'finished' })])).toEqual([
      'ghost-beaten',
    ]);
    const done = { ghostDone: true };
    expect(run([g(-9), g(-9, done), g(-5, done), g(-9, { ...done, status: 'finished' })])).toEqual([
      'ghost-home',
    ]);
  });

  it('a jump along the route is not a pass', () => {
    const jumped = g(-200);
    jumped.live.routeControl = { jumps: 1 } as LiveState['routeControl'];
    expect(run([g(9), jumped])).toEqual([]);
  });
});

describe('friends', () => {
  it('riders joining and leaving, not those already there or briefly gone', () => {
    const f = feeder();
    const with_ = (peers: string[] | null) => input(live('idle'), { peers });
    f.feed(with_(null));
    expect(cues(f.feed(with_(['a'])))).toEqual([]);
    expect(cues(f.feed(with_(['a', 'b'])))).toEqual(['rider-joined']);
    expect(cues(f.feed(with_(['a'])))).toEqual([]);
    expect(cues(f.feed(with_(['a', 'b'])))).toEqual([]);
    f.feed(with_(['b']));
    expect(cues(f.feed(with_(['b']), 7000))).toEqual(['rider-left']);
  });

  it('a friend starts riding', () => {
    const f = feeder();
    const with_ = (...riding: boolean[]) =>
      input(live('idle'), { friends: riding.map((r, i) => ({ id: `${i}`, riding: r })) });
    expect(cues(f.feed(with_(true, false)))).toEqual([]);
    expect(cues(f.feed(with_(true, true)))).toEqual(['friend-riding']);
  });

  it('cheers and chalk once each', () => {
    const f = feeder();
    const cheer = (id: number, count = 1) =>
      input(
        live('riding', {
          social: { watching: 1, cheer: { id, emoji: '', text: '', from: 'A', count } },
        }),
        { chalkAhead: 'k|1' },
      );
    f.feed(input(live('riding')));
    expect(cues(f.feed(cheer(1)))).toEqual(['cheer', 'chalk-ahead']);
    expect(cues(f.feed(cheer(1, 2)))).toEqual([]);
    expect(cues(f.feed(cheer(2)))).toEqual(['cheer']);
  });
});

describe('devices', () => {
  const dev = (state: State, kind: DeviceKind, s: string | null) => {
    const l = live(state);
    (l.devices as Record<string, unknown>)[kind] = s === null ? null : device(s);
    return input(l);
  };

  it('lost and back during a ride, once each', () => {
    const f = feeder();
    f.feed(input(live('riding')));
    expect(cues(f.feed(dev('riding', 'trainer', 'reconnecting')))).toEqual(['trainer-lost']);
    expect(cues(f.feed(dev('riding', 'trainer', 'connecting')))).toEqual([]);
    expect(cues(f.feed(input(live('riding'))))).toEqual(['device-back']);
    expect(cues(f.feed(dev('riding', 'heartRate', 'disconnected')))).toEqual(['heart-rate-lost']);
  });

  it('not on the start screen, nor when a device is forgotten on purpose', () => {
    const f = feeder();
    f.feed(input(live('idle')));
    expect(cues(f.feed(dev('idle', 'trainer', 'reconnecting')))).toEqual([]);
    f.feed(input(live('riding')));
    expect(cues(f.feed(dev('riding', 'controller', null)))).toEqual([]);
  });

  it('a low battery once per ride', () => {
    const f = feeder();
    const low = input(live('riding'), { lowBatteries: ['heartRate'] });
    f.feed(input(live('idle')));
    expect(cues(f.feed(low))).toEqual(['ride-start', 'battery-low']);
    expect(cues(f.feed(low))).toEqual([]);
  });
});

describe('CueDetector: drafting and simulated groups', () => {
  const at = (saving: number, group: object | null = null) =>
    input(
      live('riding', {
        draft: { saving, savedW: 0, behind: 'group', timeS: 0, distanceM: 0 },
        passing: { active: group },
      } as unknown as Partial<LiveState>),
    );
  const g = (phase: string, turn: string | null = null, seq = 1) => ({
    seq,
    phase,
    turn: turn ? { phase: turn } : null,
  });

  it('a group once, however long it takes; the turn asked for and done', () => {
    const f = feeder();
    f.feed(at(0));
    expect(cues(f.feed(at(0, g('coming'))))).toEqual(['group-coming']);
    expect(cues(f.feed(at(0, g('coming'))))).toEqual([]);
    expect(cues(f.feed(at(0, g('in', 'asked'))))).toEqual(['group-turn']);
    expect(cues(f.feed(at(0, g('in', 'front'))))).toEqual([]);
    expect(cues(f.feed(at(0, g('in', 'back'))))).toEqual(['group-turn-done']);
    expect(cues(f.feed(at(0, g('in'))))).toEqual([]);
    expect(cues(f.feed(at(0, g('leaving'))))).toEqual([]);
    f.feed(at(0));
    expect(cues(f.feed(at(0, g('coming', null, 2))))).toEqual(['group-coming']);
  });

  it('in and out of the draft, not at its edge and not over and over', () => {
    const f = feeder();
    f.feed(at(0));
    expect(cues(f.feed(at(0.05)))).toEqual([]);
    expect(cues(f.feed(at(0.2)))).toEqual(['draft-on']);
    expect(cues(f.feed(at(0.04), 10_000))).toEqual([]);
    expect(cues(f.feed(at(0.01)))).toEqual(['draft-off']);
    // Back within a moment: said when it lasts.
    expect(cues(f.feed(at(0.2)))).toEqual([]);
    expect(cues(f.feed(at(0.01)))).toEqual([]);
    expect(cues(f.feed(at(0.2), 9_000))).toEqual(['draft-on']);
  });
});

describe('drink and eat reminders', () => {
  const at = (active: object | null): CueInput =>
    input(live('riding', { reminders: { active } } as unknown as Partial<LiveState>));
  const both = ['drink', 'eat'];

  it('one sound per reminder, for what has its sound on', () => {
    const { feed } = feeder();
    feed(at(null));
    expect(cues(feed(at({ seq: 1, kinds: ['drink'], sounds: ['drink'] })))).toEqual([
      'remind-drink',
    ]);
    expect(cues(feed(at({ seq: 1, kinds: ['drink'], sounds: ['drink'] })))).toEqual([]);
    expect(cues(feed(at(null)))).toEqual([]);
    expect(cues(feed(at({ seq: 2, kinds: both, sounds: both })))).toEqual(['remind-both']);
    expect(cues(feed(at({ seq: 3, kinds: both, sounds: ['eat'] })))).toEqual(['remind-eat']);
    expect(cues(feed(at({ seq: 4, kinds: both, sounds: [] })))).toEqual([]);
  });
});
