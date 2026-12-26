/**
 * Every sound cue as data, and the registry. To add one: a new entry in BUILTIN_CUES (its name
 * becomes part of `CueName`), or `registerCue()` at run time; then `playCue(name)`. The engine
 * needs no change. All tones are notes of one D major pentatonic scale, so cues sound related;
 * up = more to do or something gained, down = less to do or something lost.
 */
import type { CueDef, SoundCategory, ToneVoice, Voice } from './types';

// The scale (Hz).
const D4 = 293.66;
const E4 = 329.63;
const FS4 = 369.99;
const A4 = 440;
const B4 = 493.88;
const D5 = 587.33;
const E5 = 659.26;
const FS5 = 739.99;
const A5 = 880;
const B5 = 987.77;
const D6 = 1174.66;
const E6 = 1318.51;
const FS6 = 1479.98;
const A6 = 1760;

/** One struck note: a triangle (or another wave) with a fast attack and a natural decay. */
const note = (
  freq: number,
  at: number,
  dur: number,
  gain = 0.5,
  extra: Partial<Omit<ToneVoice, 'kind'>> = {},
): ToneVoice => ({ kind: 'tone', wave: 'triangle', freq, at, dur, gain, ...extra });

/** Priorities by urgency (higher wins). */
export const PRIORITY = {
  /** Countdown ticks and the tone they lead to: never cut, never moved. */
  timing: 100,
  /** A device is gone: the ride itself is affected. */
  alarm: 90,
  /** The workout changed without a pre-roll, the ride paused or ended. */
  step: 80,
  /** Something the rider did or must react to. */
  action: 60,
  /** Good to know. */
  info: 40,
  /** Nice to have. */
  ambient: 20,
} as const;

const TIMING = { priority: PRIORITY.timing, minGapS: 0, maxWaitS: 0 };
const STEP = { priority: PRIORITY.step, minGapS: 0.5, maxWaitS: 1.5 };
const ACTION = { priority: PRIORITY.action, minGapS: 0.8, maxWaitS: 1.5 };
const INFO = { priority: PRIORITY.info, minGapS: 3, maxWaitS: 4 };

/** A drop into a bottle: a round tone that jumps up at once. */
const drop = (freq: number, at: number, gain = 0.42): Voice =>
  note(freq, at, 0.13, gain, { toFreq: freq * 1.75, wave: 'sine', attack: 0.012 });

/** A wrapper that crackles, quietly. */
const crackle = (at: number): Voice[] =>
  [0, 0.05, 0.09].map((t) => ({
    kind: 'noise',
    filter: 'bandpass',
    freq: 5200,
    q: 1.6,
    at: at + t,
    dur: 0.035,
    gain: 0.4,
    attack: 0.004,
  }));

/** Three falling pulses, the same for every lost device; what follows says which one. */
const deviceAlarm = (...signature: Voice[]): Voice[] => {
  const buzz = (freq: number, at: number): Voice =>
    note(freq, at, 0.13, 0.42, { wave: 'square', lowpass: 1800 });
  return [buzz(A5, 0), buzz(E5, 0.13), buzz(A4, 0.26), ...signature];
};

export const BUILTIN_CUES = {
  // ───────────── ride and workout ─────────────
  tick: {
    label: 'Tick',
    meaning: 'Three, two, one: the ride or the next workout step starts.',
    category: 'workout',
    ...TIMING,
    voices: [note(A5, 0, 0.07, 0.4)],
  },
  'ride-start': {
    label: 'Ride starts',
    meaning: 'Time and recording begin.',
    category: 'workout',
    ...TIMING,
    maxWaitS: 1,
    voices: [note(A5, 0, 0.16, 0.45), note(D6, 0.08, 0.4, 0.5), note(D5, 0.08, 0.4, 0.25)],
  },
  'ride-paused': {
    label: 'Ride paused',
    meaning: 'Time and recording stand still.',
    category: 'workout',
    ...STEP,
    voices: [note(D5, 0, 0.14, 0.45), note(A4, 0.14, 0.3, 0.45)],
  },
  'ride-resumed': {
    label: 'Ride resumed',
    meaning: 'Time and recording go on.',
    category: 'workout',
    ...STEP,
    voices: [note(A4, 0, 0.14, 0.45), note(D5, 0.14, 0.3, 0.5)],
  },
  'ride-finished': {
    label: 'Ride finished',
    meaning: 'The ride is over.',
    category: 'workout',
    ...STEP,
    maxWaitS: 2,
    voices: [note(D5, 0, 0.18, 0.45), note(A4, 0.16, 0.18, 0.45), note(D4, 0.32, 0.6, 0.5)],
    sample: { id: 'applause-big', dur: 2.6, gain: 0.5, at: 0.3 },
  },
  'step-harder': {
    label: 'Harder step',
    meaning: 'The next workout step asks for more power.',
    category: 'workout',
    ...STEP,
    voices: [note(D5, 0, 0.1, 0.45), note(FS5, 0.09, 0.1, 0.45), note(D6, 0.18, 0.4, 0.55)],
  },
  'step-easier': {
    label: 'Easier step',
    meaning: 'The next workout step asks for less power.',
    category: 'workout',
    ...STEP,
    voices: [note(D6, 0, 0.12, 0.4), note(B5, 0.11, 0.38, 0.45)],
  },
  'step-recovery': {
    label: 'Recovery',
    meaning: 'Time to spin easily.',
    category: 'workout',
    ...STEP,
    voices: [
      note(FS5, 0, 0.3, 0.4, { wave: 'sine', attack: 0.03 }),
      note(D5, 0.18, 0.55, 0.45, { wave: 'sine', attack: 0.04 }),
    ],
  },
  'step-last': {
    label: 'Last step',
    meaning: 'The last step of the workout begins.',
    category: 'workout',
    ...STEP,
    voices: [note(E6, 0, 0.09, 0.4), note(E6, 0.12, 0.09, 0.4), note(A5, 0.24, 0.4, 0.5)],
  },
  'step-next': {
    label: 'Next step',
    meaning: 'A step at the same power, or one you pace yourself.',
    category: 'workout',
    ...STEP,
    voices: [note(D6, 0, 0.32, 0.5)],
  },
  'hard-start': {
    label: 'Hard block starts',
    meaning: 'A hard part of an episode workout begins, or you pressed "hard now".',
    category: 'workout',
    ...STEP,
    voices: [
      note(D4, 0, 0.12, 0.5, { wave: 'sawtooth', lowpass: 1600 }),
      note(D4, 0.14, 0.12, 0.5, { wave: 'sawtooth', lowpass: 1600 }),
      note(A4, 0.28, 0.34, 0.5, { wave: 'sawtooth', lowpass: 2200 }),
    ],
  },
  'hard-end': {
    label: 'Hard block ends',
    meaning: 'The hard part is done; ease off.',
    category: 'workout',
    ...STEP,
    voices: [
      note(B4, 0, 0.14, 0.45, { wave: 'sine' }),
      note(FS4, 0.13, 0.14, 0.5, { wave: 'sine' }),
      note(D4, 0.26, 0.45, 0.6, { wave: 'sine' }),
    ],
  },
  'target-up': {
    label: 'Target raised',
    meaning: 'The target power went up within a step (intensity or FTP changed).',
    category: 'workout',
    ...ACTION,
    minGapS: 1.5,
    voices: [note(E5, 0, 0.3, 0.45, { toFreq: E6, wave: 'sine', attack: 0.04 })],
  },
  'target-down': {
    label: 'Target lowered',
    meaning: 'The target power went down within a step (intensity or FTP changed).',
    category: 'workout',
    ...ACTION,
    minGapS: 1.5,
    voices: [note(B5, 0, 0.3, 0.45, { toFreq: B4, wave: 'sine', attack: 0.04 })],
  },
  'workout-finished': {
    label: 'Workout complete',
    meaning: 'The workout is done; the ride goes on.',
    category: 'workout',
    ...STEP,
    voices: [
      note(D5, 0, 0.12, 0.4),
      note(FS5, 0.1, 0.12, 0.4),
      note(A5, 0.2, 0.12, 0.45),
      note(D6, 0.3, 0.5, 0.5),
    ],
    sample: { id: 'applause-big', dur: 2.6, gain: 0.45, at: 0.35, rate: 1.1 },
  },

  // ───────────── power-ups and Freilauf Rumble ─────────────
  'item-collected': {
    label: 'Item collected',
    meaning: 'You picked up a power-up that helps you.',
    category: 'powerUps',
    ...ACTION,
    voices: [note(B5, 0, 0.09, 0.4), note(FS6, 0.08, 0.26, 0.42)],
  },
  'hazard-collected': {
    label: 'Mischief collected',
    meaning: 'You picked up an item to use against the others.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      note(E5, 0, 0.1, 0.4, { wave: 'square', lowpass: 2400 }),
      note(B4, 0.1, 0.1, 0.4, { wave: 'square', lowpass: 2400 }),
      note(E5, 0.2, 0.18, 0.4, { wave: 'square', lowpass: 2400 }),
    ],
  },
  'item-used': {
    label: 'Power-up active',
    meaning: 'A power-up starts to work for you.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      note(D5, 0, 0.42, 0.42, { toFreq: D6, wave: 'sawtooth', lowpass: 2600, attack: 0.02 }),
      note(A6, 0.3, 0.2, 0.22, { wave: 'sine' }),
    ],
  },
  'attack-used': {
    label: 'Mischief used',
    meaning: 'You threw, dropped or sent an item at the others.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 2600,
        toFreq: 500,
        q: 1.4,
        at: 0,
        dur: 0.3,
        gain: 0.9,
        attack: 0.03,
      },
      note(E5, 0, 0.3, 0.3, { toFreq: E4, wave: 'sine', attack: 0.02 }),
    ],
  },
  'effect-ended': {
    label: 'Effect over',
    meaning: 'A power-up ran out, a hit wore off or the rough road ends.',
    category: 'powerUps',
    ...INFO,
    minGapS: 0.8,
    voices: [
      note(A5, 0, 0.09, 0.32, { wave: 'sine' }),
      note(E5, 0.09, 0.2, 0.36, { wave: 'sine' }),
    ],
  },
  'energy-low': {
    label: 'Energy bar used up',
    meaning: 'The fresh legs of the energy bar are gone.',
    category: 'powerUps',
    ...INFO,
    voices: [note(A4, 0, 0.5, 0.45, { toFreq: D4, wave: 'sawtooth', lowpass: 900, attack: 0.02 })],
  },
  'team-car': {
    label: 'Team car',
    meaning: 'Your team car filled your slots.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      note(FS4, 0, 0.14, 0.32, { wave: 'square', lowpass: 1500 }),
      note(A4, 0, 0.14, 0.32, { wave: 'square', lowpass: 1500 }),
      note(FS4, 0.2, 0.3, 0.32, { wave: 'square', lowpass: 1500 }),
      note(A4, 0.2, 0.3, 0.32, { wave: 'square', lowpass: 1500 }),
    ],
  },
  'hit-splash': {
    label: 'Splashed',
    meaning: 'A water bottle or a mud puddle slows you.',
    category: 'powerUps',
    ...ACTION,
    voices: [note(D5, 0, 0.18, 0.4, { toFreq: D4, wave: 'sine' })],
    sample: { id: 'splash', dur: 0.67, gain: 0.9 },
  },
  'hit-hornets': {
    label: 'Hornets',
    meaning: 'Hornets chase you.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      note(196, 0, 0.6, 0.35, { toFreq: 247, wave: 'sawtooth', lowpass: 2200, attack: 0.1 }),
      note(203, 0, 0.6, 0.35, { toFreq: 233, wave: 'sawtooth', lowpass: 2200, attack: 0.1 }),
    ],
  },
  'flat-tyre': {
    label: 'Flat tyre',
    meaning: 'You rode over tacks.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      { kind: 'noise', filter: 'highpass', freq: 2500, at: 0, dur: 0.03, gain: 0.9, attack: 0.001 },
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 7000,
        toFreq: 3200,
        q: 0.9,
        at: 0.03,
        dur: 0.75,
        gain: 0.8,
        attack: 0.02,
      },
    ],
  },
  'chain-off': {
    label: 'Dropped chain',
    meaning: 'Your chain came off.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      note(2093, 0, 0.05, 0.25, { wave: 'square', lowpass: 5000 }),
      note(1568, 0.07, 0.05, 0.25, { wave: 'square', lowpass: 5000 }),
      note(1245, 0.15, 0.08, 0.25, { wave: 'square', lowpass: 5000 }),
    ],
    sample: { id: 'ratchet', dur: 0.53, gain: 0.8, at: 0.05 },
  },
  'hit-blocked': {
    label: 'Cape held',
    meaning: 'Your rain cape kept off a hit.',
    category: 'powerUps',
    ...ACTION,
    voices: [
      { kind: 'noise', filter: 'lowpass', freq: 700, at: 0, dur: 0.12, gain: 0.9, attack: 0.002 },
      note(B5, 0.06, 0.25, 0.35, { wave: 'sine' }),
    ],
  },
  'rough-start': {
    label: 'Rough section',
    meaning: 'A rough section of road begins under your wheels.',
    category: 'powerUps',
    ...ACTION,
    minGapS: 5,
    voices: [0, 0.09, 0.17, 0.27, 0.35].map((at, i) => ({
      kind: 'noise' as const,
      filter: 'lowpass' as const,
      freq: i % 2 ? 260 : 340,
      at,
      dur: 0.07,
      gain: 1,
      attack: 0.004,
    })),
  },
  'challenge-offered': {
    label: 'Effort challenge',
    meaning: 'Hold a power for a short while to earn a power-up.',
    category: 'powerUps',
    ...INFO,
    voices: [
      note(A5, 0, 0.1, 0.35),
      note(E6, 0.12, 0.1, 0.35),
      note(A5, 0.24, 0.1, 0.35),
      note(E6, 0.36, 0.2, 0.38),
    ],
  },

  // ───────────── quick events ─────────────
  // One family per reaction: what is coming, made, missed (the last one never serious).
  'event-sprint': {
    label: 'Push!',
    meaning: 'A dog, a tractor, a barrier, a light or a town sign: push for a moment.',
    category: 'events',
    ...ACTION,
    // A gallop that rises, three times.
    voices: [
      note(D5, 0, 0.07, 0.45, { wave: 'square', lowpass: 2600 }),
      note(D5, 0.09, 0.07, 0.45, { wave: 'square', lowpass: 2600 }),
      note(FS5, 0.18, 0.1, 0.48, { wave: 'square', lowpass: 2800 }),
      note(FS5, 0.32, 0.07, 0.48, { wave: 'square', lowpass: 2800 }),
      note(A5, 0.41, 0.19, 0.5, { wave: 'square', lowpass: 3000 }),
    ],
  },
  'event-sprint-made': {
    label: 'Push made it',
    meaning: 'You were fast enough.',
    category: 'events',
    ...ACTION,
    voices: [
      note(A5, 0, 0.09, 0.42),
      note(D6, 0.08, 0.09, 0.44),
      note(FS6, 0.16, 0.34, 0.46),
      note(D6, 0.16, 0.34, 0.2),
    ],
  },
  'event-sprint-missed': {
    label: 'Push came to nothing',
    meaning: 'Too slow this time. Nothing is lost.',
    category: 'events',
    ...ACTION,
    // The sad trombone, but a short one.
    voices: [
      note(FS4, 0, 0.18, 0.4, { wave: 'sawtooth', lowpass: 1300, attack: 0.02 }),
      note(E4, 0.2, 0.18, 0.4, { wave: 'sawtooth', lowpass: 1200, attack: 0.02 }),
      note(D4, 0.4, 0.5, 0.42, { toFreq: 247, wave: 'sawtooth', lowpass: 1000, attack: 0.02 }),
    ],
  },
  'event-cadence': {
    label: 'Spin up!',
    meaning: 'A gust of wind: turn the legs faster for a moment.',
    category: 'events',
    ...ACTION,
    // A wheel that turns ever faster over the wind.
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 500,
        toFreq: 1600,
        q: 1.2,
        at: 0,
        dur: 0.6,
        gain: 0.7,
        attack: 0.25,
      },
      ...[0, 0.16, 0.29, 0.39, 0.47, 0.53].map((at, i) =>
        note(i % 2 ? E6 : B5, at, 0.07, 0.36, { wave: 'sine' }),
      ),
    ],
  },
  'event-cadence-made': {
    label: 'Spun through',
    meaning: 'Your legs were quick enough for the wind.',
    category: 'events',
    ...ACTION,
    voices: [
      note(B5, 0, 0.2, 0.36, { toFreq: E6, wave: 'sine', attack: 0.02 }),
      note(B5, 0.18, 0.08, 0.36),
      note(FS6, 0.26, 0.3, 0.42),
    ],
  },
  'event-cadence-missed': {
    label: 'Blown about',
    meaning: 'The gust took your cap.',
    category: 'events',
    ...ACTION,
    // A slide whistle: up, over, and gone.
    voices: [
      note(A5, 0, 0.16, 0.36, { toFreq: E6, wave: 'sine', attack: 0.02 }),
      note(E6, 0.17, 0.42, 0.36, { toFreq: D5, wave: 'sine', attack: 0.02 }),
    ],
  },
  'event-ease': {
    label: 'Ease off',
    meaning: 'A cow on the road or a car behind you: take the pressure off for a moment.',
    category: 'events',
    ...ACTION,
    // Slow and falling, the opposite of the push.
    voices: [
      note(A5, 0, 0.26, 0.42, { wave: 'sine', attack: 0.03 }),
      note(E5, 0.22, 0.26, 0.44, { wave: 'sine', attack: 0.03 }),
      note(B4, 0.44, 0.4, 0.48, { wave: 'sine', attack: 0.03 }),
    ],
  },
  'event-ease-made': {
    label: 'Eased off in time',
    meaning: 'All calm on the road again.',
    category: 'events',
    ...ACTION,
    voices: [
      note(B4, 0, 0.16, 0.38, { wave: 'sine', attack: 0.01 }),
      note(FS5, 0.13, 0.36, 0.42, { wave: 'sine', attack: 0.01 }),
    ],
  },
  'event-ease-missed': {
    label: 'Someone is offended',
    meaning: 'You did not ease off, and the cow or the driver lets you know.',
    category: 'events',
    ...ACTION,
    // Between a moo and a horn.
    voices: [
      note(165, 0, 0.6, 0.6, { toFreq: 131, wave: 'sawtooth', lowpass: 700, attack: 0.09 }),
      note(167, 0, 0.6, 0.45, { toFreq: 128, wave: 'square', lowpass: 500, attack: 0.09 }),
    ],
  },
  'event-dodge': {
    label: 'Watch out!',
    meaning: 'A pothole or a branch: press any button of the controller, or X.',
    category: 'events',
    ...ACTION,
    voices: [
      note(E6, 0, 0.08, 0.48, { wave: 'square', lowpass: 4200 }),
      note(E6, 0.13, 0.08, 0.48, { wave: 'square', lowpass: 4200 }),
      note(A5, 0.26, 0.16, 0.5, { wave: 'square', lowpass: 3600 }),
    ],
  },
  'event-dodge-made': {
    label: 'Dodged',
    meaning: 'You swung round it.',
    category: 'events',
    ...ACTION,
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 900,
        toFreq: 3400,
        q: 1.5,
        at: 0,
        dur: 0.2,
        gain: 0.7,
        attack: 0.06,
      },
      note(D6, 0.14, 0.3, 0.42),
    ],
  },
  'event-dodge-missed': {
    label: 'Clonk',
    meaning: 'Right through the middle. Nothing is broken.',
    category: 'events',
    ...ACTION,
    // The knock, then a spring.
    voices: [
      { kind: 'noise', filter: 'lowpass', freq: 320, at: 0, dur: 0.1, gain: 1, attack: 0.002 },
      note(D4, 0, 0.12, 0.55, { wave: 'square', lowpass: 900 }),
      ...[0.13, 0.24, 0.34, 0.43, 0.51].map((at, i) =>
        note(D5, at, 0.09, 0.4 - i * 0.05, { toFreq: 740, wave: 'triangle' }),
      ),
    ],
  },
  // ───────────── drafting and simulated groups (docs/drafting.md) ─────────────
  'group-coming': {
    label: 'Group coming',
    meaning: 'A simulated group comes from behind, or you catch up with one.',
    category: 'events',
    ...ACTION,
    // Two bells, one after the other: the second rider rings too.
    voices: [
      note(E6, 0, 0.12, 0.34, { wave: 'sine' }),
      note(E6, 0.1, 0.22, 0.34, { wave: 'sine' }),
      note(D6, 0.3, 0.1, 0.24, { wave: 'sine' }),
      note(D6, 0.38, 0.2, 0.24, { wave: 'sine' }),
    ],
  },
  'draft-on': {
    label: 'In the draft',
    meaning: 'You sit on a wheel, out of the wind.',
    category: 'events',
    ...INFO,
    // The wind goes quiet.
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 1500,
        toFreq: 420,
        q: 1.1,
        at: 0,
        dur: 0.34,
        gain: 0.5,
        attack: 0.03,
      },
      note(A5, 0.2, 0.22, 0.26, { wave: 'sine', attack: 0.02 }),
    ],
  },
  'draft-off': {
    label: 'Out of the draft',
    meaning: 'The wheel ahead is too far away: back in the wind.',
    category: 'events',
    ...INFO,
    // … and is back.
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 420,
        toFreq: 1500,
        q: 1.1,
        at: 0,
        dur: 0.38,
        gain: 0.5,
        attack: 0.08,
      },
      note(D5, 0, 0.2, 0.24, { wave: 'sine', attack: 0.02 }),
    ],
  },
  'group-turn': {
    label: 'Your turn?',
    meaning: 'The group asks whether you ride at the front for a while.',
    category: 'events',
    ...ACTION,
    voices: [
      note(D5, 0, 0.12, 0.4),
      note(D5, 0.16, 0.12, 0.4),
      note(A5, 0.32, 0.26, 0.42, { toFreq: B5 }),
    ],
  },
  'group-turn-done': {
    label: 'Turn done',
    meaning: 'Enough at the front: ease off and drop back in line.',
    category: 'events',
    ...ACTION,
    voices: [
      note(A5, 0, 0.12, 0.38),
      note(FS5, 0.11, 0.12, 0.38),
      note(D5, 0.22, 0.32, 0.42),
      note(A5, 0.22, 0.32, 0.18),
    ],
  },

  // ───────────── reminders ─────────────
  'remind-drink': {
    label: 'Time to drink',
    meaning: 'The drink reminder you set: two drops.',
    category: 'reminders',
    ...INFO,
    voices: [drop(D5, 0), drop(FS5, 0.17), note(A4, 0.17, 0.34, 0.16, { wave: 'sine' })],
  },
  'remind-eat': {
    label: 'Time to eat',
    meaning: 'The eat reminder you set: a wrapper and two warm notes.',
    category: 'reminders',
    ...INFO,
    voices: [
      ...crackle(0),
      note(A4, 0.14, 0.2, 0.36, { wave: 'sine', attack: 0.015 }),
      note(D4, 0.3, 0.3, 0.42, { wave: 'sine', attack: 0.015 }),
    ],
  },
  'remind-both': {
    label: 'Drink and eat',
    meaning: 'Both reminders at once: the drops, then the wrapper.',
    category: 'reminders',
    ...INFO,
    voices: [
      drop(D5, 0),
      drop(FS5, 0.17),
      ...crackle(0.36),
      note(D4, 0.46, 0.3, 0.4, { wave: 'sine', attack: 0.015 }),
    ],
  },

  // ───────────── ghost ─────────────
  'ghost-overtakes': {
    label: 'The ghost passes you',
    meaning: 'You are behind your ghost now.',
    category: 'ghost',
    ...INFO,
    minGapS: 10,
    voices: [note(E5, 0.1, 0.4, 0.3, { toFreq: B4, wave: 'sine', attack: 0.05 })],
    sample: { id: 'whoosh', dur: 0.62, gain: 0.8, rate: 0.84 },
  },
  'ghost-passed': {
    label: 'You pass the ghost',
    meaning: 'You are ahead of your ghost now.',
    category: 'ghost',
    ...INFO,
    minGapS: 10,
    voices: [note(E5, 0.08, 0.35, 0.34, { toFreq: E6, wave: 'sine', attack: 0.05 })],
    sample: { id: 'whoosh', dur: 0.42, gain: 0.8, rate: 1.25 },
  },
  'ghost-home': {
    label: 'The ghost is home',
    meaning: 'Your ghost reached the end of its ride before you.',
    category: 'ghost',
    ...INFO,
    voices: [
      note(B4, 0, 0.2, 0.4, { wave: 'sine', attack: 0.02 }),
      note(A4, 0.2, 0.2, 0.4, { wave: 'sine', attack: 0.02 }),
      note(E4, 0.4, 0.45, 0.5, { wave: 'sine', attack: 0.02 }),
    ],
  },
  'ghost-beaten': {
    label: 'Ghost beaten',
    meaning: 'You reached the end ahead of your ghost.',
    category: 'ghost',
    ...INFO,
    voices: [
      note(A5, 0, 0.12, 0.4),
      note(D6, 0.11, 0.12, 0.42),
      note(FS6, 0.22, 0.12, 0.42),
      note(A6, 0.33, 0.4, 0.4),
    ],
    sample: { id: 'applause-big', dur: 2.6, gain: 0.5, at: 0.2, rate: 1.05 },
  },

  // ───────────── friends ─────────────
  cheer: {
    label: 'Cheer',
    meaning: 'Someone cheers you on.',
    category: 'social',
    ...INFO,
    minGapS: 6,
    voices: [note(FS5, 0, 0.12, 0.25), note(B5, 0.1, 0.25, 0.28)],
    sample: { id: 'applause-small', dur: 1.6, gain: 0.7 },
  },
  'chalk-ahead': {
    label: 'Chalk on the road',
    meaning: 'A message from a friend comes up on the road.',
    category: 'social',
    ...INFO,
    minGapS: 8,
    voices: [
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 3800,
        q: 2.5,
        at: 0,
        dur: 0.12,
        gain: 0.8,
        attack: 0.03,
      },
      {
        kind: 'noise',
        filter: 'bandpass',
        freq: 4600,
        q: 2.5,
        at: 0.16,
        dur: 0.16,
        gain: 0.8,
        attack: 0.03,
      },
    ],
  },
  'rider-joined': {
    label: 'A rider joins',
    meaning: 'Someone joined the group ride.',
    category: 'social',
    ...INFO,
    voices: [note(D5, 0, 0.2, 0.2), note(A5, 0.12, 0.3, 0.22)],
    sample: { id: 'bell', dur: 0.9, gain: 0.7 },
  },
  'rider-left': {
    label: 'A rider leaves',
    meaning: 'Someone left the group ride.',
    category: 'social',
    ...INFO,
    voices: [note(A4, 0, 0.2, 0.25), note(D4, 0.18, 0.4, 0.4, { wave: 'sine' })],
    sample: { id: 'bell', dur: 1.2, gain: 0.5, rate: 0.75 },
  },
  'friend-riding': {
    label: 'A friend rides',
    meaning: 'A friend at the meeting point started a ride.',
    category: 'social',
    priority: PRIORITY.ambient,
    minGapS: 20,
    maxWaitS: 4,
    voices: [note(B5, 0, 0.25, 0.18)],
    sample: { id: 'bell', dur: 0.72, gain: 0.55, rate: 1.25 },
  },
  'group-start': {
    label: 'Start together',
    meaning: 'The countdown for the whole group begins.',
    category: 'social',
    priority: PRIORITY.step,
    minGapS: 3,
    maxWaitS: 1,
    // A cowbell: two detuned square waves, twice.
    voices: [0, 0.22].flatMap((at) => [
      note(562, at, 0.28, 0.32, { wave: 'square', lowpass: 3200, attack: 0.001 }),
      note(845, at, 0.28, 0.32, { wave: 'square', lowpass: 3200, attack: 0.001 }),
    ]),
  },

  // ───────────── devices ─────────────
  'trainer-lost': {
    label: 'Trainer disconnected',
    meaning: 'The alarm and one long low tone: no power until it is back.',
    category: 'devices',
    priority: PRIORITY.alarm,
    minGapS: 5,
    maxWaitS: 5,
    voices: deviceAlarm(note(D4, 0.42, 0.4, 0.55, { wave: 'sawtooth', lowpass: 900 })),
  },
  'heart-rate-lost': {
    label: 'Heart-rate sensor disconnected',
    meaning: 'The alarm and two dull beats, like a heart.',
    category: 'devices',
    priority: PRIORITY.alarm,
    minGapS: 5,
    maxWaitS: 5,
    voices: deviceAlarm(
      note(196, 0.42, 0.12, 0.75, { wave: 'sine' }),
      note(165, 0.56, 0.18, 0.75, { wave: 'sine' }),
    ),
  },
  'controller-lost': {
    label: 'Controller disconnected',
    meaning: 'The alarm and three high clicks.',
    category: 'devices',
    priority: PRIORITY.alarm,
    minGapS: 5,
    maxWaitS: 5,
    voices: deviceAlarm(...[0.42, 0.52, 0.62].map((at) => note(A6, at, 0.07, 0.4))),
  },
  'device-back': {
    label: 'Device reconnected',
    meaning: 'A lost device is back.',
    category: 'devices',
    priority: PRIORITY.alarm,
    minGapS: 1,
    maxWaitS: 5,
    voices: [note(A4, 0, 0.1, 0.4), note(E5, 0.1, 0.1, 0.42), note(A5, 0.2, 0.28, 0.45)],
  },
  'battery-low': {
    label: 'Battery low',
    meaning: 'A connected device may not last the ride.',
    category: 'devices',
    ...INFO,
    minGapS: 10,
    voices: [0, 0.2, 0.4].map((at) => note(E5, at, 0.12, 0.4, { toFreq: D5, wave: 'sine' })),
  },
} satisfies Record<string, CueDef>;

/** The names of the built-in cues. */
export type CueName = keyof typeof BUILTIN_CUES;

export interface CueInfo extends CueDef {
  name: string;
}

const registry = new Map<string, CueDef>(Object.entries(BUILTIN_CUES));

/** Adds a cue at run time (its name must be new). Returns a function that removes it again. */
export function registerCue(name: string, def: CueDef): () => void {
  if (registry.has(name)) throw new Error(`A cue named "${name}" already exists`);
  if (def.voices.length === 0) throw new Error(`Cue "${name}" has no voices`);
  registry.set(name, def);
  return () => void registry.delete(name);
}

export function getCue(name: string): CueDef | undefined {
  return registry.get(name);
}

/** The cues of a category (or all), in the order they are defined. */
export function listCues(category?: SoundCategory): CueInfo[] {
  return [...registry]
    .filter(([, d]) => category === undefined || d.category === category)
    .map(([name, d]) => ({ name, ...d }));
}
