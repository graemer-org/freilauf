/**
 * Plays cues by name: settings and mute → limiter → backend. This is the one place other
 * features call (`playCue`); it never throws.
 */
import type { SoundSettings } from '../../../shared/contract';
import type { SoundBackend, PlayingCue } from './backend';
import type { CueName } from './cues';
import { PRIORITY, getCue, listCues } from './cues';
import type { CueInfo } from './cues';
import { CueLimiter } from './limiter';
import type { SoundCategory } from './types';
import { cueDuration } from './types';

export interface PlayCueOptions {
  /** Seconds from now (default 0). */
  delayS?: number;
  /** Cues of one sequence: they never push each other aside, and `cancel(group)` ends them all. */
  group?: string;
  /** This exact moment or not at all (a tone a countdown leads to). */
  timed?: boolean;
  /** 0…1, relative to the cue's own level (default 1). */
  gain?: number;
}

/** `off`: switched off or muted; `gap`, `busy`, `budget`: see CueLimiter; `silent`: no audio output. */
export type PlayCueResult = 'played' | 'off' | 'gap' | 'busy' | 'budget' | 'silent' | 'unknown';

export interface CueRecord {
  name: string;
  result: PlayCueResult;
  /** Clock milliseconds at which it starts (asked for, when it does not play). */
  atMs: number;
}

declare global {
  /** Test hook: while a test has put an array here, every cue asked for is appended to it. */
  // eslint-disable-next-line no-var
  var __freilaufCues: CueRecord[] | undefined;
}

/** Pause between two cues while Settings plays a category through. */
const DEMO_PAUSE_S = 0.45;

export interface SoundEngineOptions {
  backend: SoundBackend;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class SoundEngine {
  readonly #backend: SoundBackend;
  readonly #now: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #limiter = new CueLimiter();
  #playing = new Map<number, { cue: PlayingCue; endMs: number }>();
  #settings: SoundSettings | null = null;
  #muted = false;
  #demo: { timer: unknown; cue: PlayingCue | null; done: () => void } | null = null;

  constructor(options: SoundEngineOptions) {
    this.#backend = options.backend;
    this.#now = options.now ?? (() => performance.now());
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer =
      options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  setSettings(settings: SoundSettings): void {
    this.#settings = settings;
    this.#backend.setVolume(settings.volume);
    if (!settings.enabled) this.#silence();
  }

  get muted(): boolean {
    return this.#muted;
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    if (muted) this.#silence();
  }

  /** Whether cues of a category would sound now. */
  audible(category: SoundCategory): boolean {
    const s = this.#settings;
    return s !== null && s.enabled && !this.#muted && s.categories[category];
  }

  playCue(name: CueName | (string & {}), options: PlayCueOptions = {}): PlayCueResult {
    const nowMs = this.#now();
    const askedMs = nowMs + (options.delayS ?? 0) * 1000;
    const done = (result: PlayCueResult, atMs = askedMs): PlayCueResult => {
      globalThis.__freilaufCues?.push({ name, result, atMs });
      return result;
    };
    const def = getCue(name);
    if (!def) return done('unknown');
    if (!this.audible(def.category)) return done('off');
    const nowS = nowMs / 1000;
    const d = this.#limiter.request(
      {
        name,
        priority: options.timed ? PRIORITY.timing : def.priority,
        minGapS: options.timed ? 0 : def.minGapS,
        maxWaitS: options.timed ? 0 : def.maxWaitS,
        durationS: cueDuration(def),
        atS: askedMs / 1000,
        group: options.group,
      },
      nowS,
    );
    if (!d.play) return done(d.reason);
    for (const [id, p] of this.#playing) if (p.endMs < nowMs) this.#playing.delete(id);
    // A cue in the way is faded out when the new one starts, not before.
    for (const id of d.cut) this.#stop(id, d.startS - nowS);
    const cue = this.#backend.play(def, d.startS - nowS, options.gain ?? 1);
    if (!cue) return done('silent');
    this.#playing.set(d.id, { cue, endMs: (d.startS + cueDuration(def)) * 1000 });
    return done('played', d.startS * 1000);
  }

  /** Ends and unbooks every cue of a group. */
  cancel(group: string): void {
    for (const id of this.#limiter.cancel(group, this.#now() / 1000)) this.#stop(id, 0);
  }

  /** Settings: plays cues one after the other, whatever is switched off or muted; `onCue` names the current one, null at the end. */
  playThrough(
    which: SoundCategory | readonly string[],
    onCue: (cue: CueInfo | null) => void,
  ): () => void {
    this.stopPlayThrough();
    this.#backend.unlock();
    const all = listCues();
    const cues = all.filter((c) =>
      typeof which === 'string' ? c.category === which : which.includes(c.name),
    );
    const demo = {
      timer: null as unknown,
      cue: null as PlayingCue | null,
      done: () => onCue(null),
    };
    this.#demo = demo;
    const step = (i: number): void => {
      if (this.#demo !== demo) return;
      const cue = cues[i];
      if (!cue) {
        this.#demo = null;
        onCue(null);
        return;
      }
      onCue(cue);
      demo.cue = this.#backend.play(cue, 0, 1);
      globalThis.__freilaufCues?.push({
        name: cue.name,
        result: demo.cue ? 'played' : 'silent',
        atMs: this.#now(),
      });
      demo.timer = this.#setTimer(() => step(i + 1), (cueDuration(cue) + DEMO_PAUSE_S) * 1000);
    };
    step(0);
    return () => {
      if (this.#demo === demo) this.stopPlayThrough();
    };
  }

  stopPlayThrough(): void {
    const demo = this.#demo;
    if (!demo) return;
    this.#demo = null;
    this.#clearTimer(demo.timer);
    demo.cue?.stop();
    demo.done();
  }

  unlock(): void {
    this.#backend.unlock();
  }

  dispose(): void {
    this.stopPlayThrough();
    this.#silence();
    this.#backend.dispose();
  }

  #stop(id: number, inS: number): void {
    this.#playing.get(id)?.cue.stop(inS);
    this.#playing.delete(id);
  }

  #silence(): void {
    for (const { cue } of this.#playing.values()) cue.stop();
    this.#playing.clear();
  }
}
