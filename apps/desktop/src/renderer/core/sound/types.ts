/**
 * Sound cues (docs/sound.md, ADR 0018): the data model. A cue is plain data — synthesised
 * voices, and optionally a sample played with them — so it can be tested, listed in Settings and
 * rendered offline without an audio device.
 */

/** The switches in Settings → Sound; every cue belongs to one. */
export type SoundCategory =
  'workout' | 'powerUps' | 'events' | 'reminders' | 'ghost' | 'social' | 'devices';

export interface ToneVoice {
  kind: 'tone';
  wave: 'sine' | 'triangle' | 'square' | 'sawtooth';
  /** Hz; with `toFreq` it glides there over the voice's length. */
  freq: number;
  toFreq?: number;
  /** Start within the cue and length, seconds. */
  at: number;
  dur: number;
  /** Peak level, 0…1. */
  gain: number;
  /** Seconds to the peak (default 0.005); the rest decays exponentially. */
  attack?: number;
  /** Low-pass corner, Hz (softens square and sawtooth). */
  lowpass?: number;
}

export interface NoiseVoice {
  kind: 'noise';
  filter: 'lowpass' | 'highpass' | 'bandpass';
  freq: number;
  toFreq?: number;
  q?: number;
  at: number;
  dur: number;
  gain: number;
  attack?: number;
}

export type Voice = ToneVoice | NoiseVoice;

/** The audio files in `samples/` (see `samples/ASSETS.md`). */
export type SampleId = 'applause-small' | 'applause-big' | 'whoosh' | 'bell' | 'ratchet' | 'splash';

export interface SampleVoice {
  id: SampleId;
  /** Length in seconds as played (sets how long the cue occupies the channel). */
  dur: number;
  gain: number;
  at?: number;
  /** Playback rate (default 1; higher = shorter and brighter). */
  rate?: number;
}

export interface CueDef {
  /** Shown in Settings. */
  label: string;
  /** One line on when it plays. */
  meaning: string;
  category: SoundCategory;
  /** Higher wins: it cuts a lower one that is in its way (see CueLimiter). */
  priority: number;
  /** The same cue does not repeat within this many seconds; repeats are dropped. */
  minGapS: number;
  /** How long it may wait for a more important cue to end before it is dropped. */
  maxWaitS: number;
  /** Never empty: without the sample (not loaded, not decodable) these still tell what happened. */
  voices: readonly Voice[];
  sample?: SampleVoice;
}

/** Length of a cue in seconds. */
export function cueDuration(def: Pick<CueDef, 'voices' | 'sample'>): number {
  const s = def.sample;
  return Math.max(...def.voices.map((v) => v.at + v.dur), s ? (s.at ?? 0) + s.dur : 0);
}
