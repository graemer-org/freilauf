import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SOUND } from '../../../shared/contract';
import type { SoundBackend } from './backend';
import { WebAudioBackend } from './backend';
import { SoundEngine } from './soundEngine';
import type { CueDef } from './types';

function world() {
  let nowMs = 1000;
  const played: { label: string; delayS: number; stops: number[] }[] = [];
  const backend: SoundBackend & { volume: number } = {
    volume: 0,
    play: (def: CueDef, delayS: number) => {
      const entry = { label: def.label, delayS, stops: [] as number[] };
      played.push(entry);
      return { stop: (inS = 0) => void entry.stops.push(inS) };
    },
    setVolume(v) {
      this.volume = v;
    },
    unlock: vi.fn(),
    dispose: vi.fn(),
  };
  const timers: { fn: () => void; ms: number }[] = [];
  const engine = new SoundEngine({
    backend,
    now: () => nowMs,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => undefined,
  });
  engine.setSettings(DEFAULT_SOUND);
  return { engine, backend, played, timers, advance: (ms: number) => (nowMs += ms) };
}

afterEach(() => {
  globalThis.__freilaufCues = undefined;
});

describe('SoundEngine', () => {
  it('plays a cue and says why it does not', () => {
    const { engine, played, backend } = world();
    globalThis.__freilaufCues = [];
    expect(backend.volume).toBe(DEFAULT_SOUND.volume);
    expect(engine.playCue('item-collected')).toBe('played');
    expect(engine.playCue('item-collected')).toBe('gap');
    expect(engine.playCue('no-such-cue')).toBe('unknown');
    expect(played.map((p) => p.label)).toEqual(['Item collected']);
    expect(globalThis.__freilaufCues!.map((c) => c.result)).toEqual(['played', 'gap', 'unknown']);
  });

  it('respects the master switch, the categories and the mute', () => {
    const { engine } = world();
    engine.setSettings({
      ...DEFAULT_SOUND,
      categories: { ...DEFAULT_SOUND.categories, ghost: false },
    });
    expect(engine.playCue('ghost-home')).toBe('off');
    expect(engine.playCue('cheer')).toBe('played');
    engine.setMuted(true);
    expect(engine.playCue('trainer-lost')).toBe('off');
    engine.setMuted(false);
    engine.setSettings({ ...DEFAULT_SOUND, enabled: false });
    expect(engine.playCue('trainer-lost')).toBe('off');
  });

  it('muting silences what is booked, cancelling ends a group', () => {
    const { engine, played } = world();
    engine.playCue('tick', { delayS: 1, group: 'step', timed: true });
    engine.playCue('step-harder', { delayS: 2, group: 'step', timed: true });
    engine.cancel('step');
    expect(played.map((p) => p.stops)).toEqual([[0], [0]]);
    engine.playCue('trainer-lost');
    engine.setMuted(true);
    expect(played[2]!.stops).toEqual([0]);
  });

  it('fades a lesser cue only when the more important one starts', () => {
    const { engine, played } = world();
    engine.playCue('cheer');
    engine.playCue('tick', { delayS: 1, group: 'step', timed: true });
    expect(played[0]!.stops).toHaveLength(1);
    expect(played[0]!.stops[0]).toBeCloseTo(1);
  });

  it('plays a category through by name, whatever is switched off', () => {
    const { engine, played, timers } = world();
    engine.setSettings({ ...DEFAULT_SOUND, enabled: false });
    const names: (string | null)[] = [];
    engine.playThrough('devices', (c) => names.push(c?.label ?? null));
    for (let i = 0; i < 5; i++) timers.at(-1)!.fn();
    expect(names).toEqual([
      'Trainer disconnected',
      'Heart-rate sensor disconnected',
      'Controller disconnected',
      'Device reconnected',
      'Battery low',
      null,
    ]);
    expect(played).toHaveLength(5);
  });
});

describe('WebAudioBackend without a working audio output', () => {
  const def: CueDef = {
    label: 'x',
    meaning: 'x',
    category: 'workout',
    priority: 1,
    minGapS: 0,
    maxWaitS: 0,
    voices: [{ kind: 'tone', wave: 'sine', freq: 440, at: 0, dur: 0.1, gain: 0.5 }],
  };

  it('is silent where there is no Web Audio', () => {
    const b = new WebAudioBackend();
    expect(b.play(def, 0, 1)).toBeNull();
    expect(() => {
      b.unlock();
      b.setVolume(1);
      b.dispose();
    }).not.toThrow();
  });

  it('survives a context that cannot be made, and reports it once', () => {
    const onError = vi.fn();
    const b = new WebAudioBackend({
      createContext: () => {
        throw new Error('no device');
      },
      onError,
    });
    expect(b.play(def, 0, 1)).toBeNull();
    expect(b.play(def, 0, 1)).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
