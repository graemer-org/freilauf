import { generateEpisodeWorkout } from '@freilauf/workouts';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { DEFAULT_SETTINGS } from '../../shared/contract';
import type { LiveState, Settings } from '../../shared/contract';
import type { SoundBackend } from '../core/sound/backend';
import type { AppState } from './appStore';
import { SoundService, hardAt } from './soundService';

const live = (state: string): LiveState =>
  ({
    ride: { state },
    devices: { trainer: null, heartRate: null, controller: null },
    group: null,
    localName: 'Rider',
  }) as unknown as LiveState;

function world(settings: Settings = DEFAULT_SETTINGS) {
  const played: string[] = [];
  const backend: SoundBackend = {
    play: (def) => {
      played.push(def.label);
      return { stop: () => undefined };
    },
    setVolume: () => undefined,
    unlock: () => undefined,
    dispose: () => undefined,
  };
  const store = createStore<AppState>(
    () => ({ settings: null, live: null, group: { phase: 'idle' } }) as unknown as AppState,
  );
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const sound = new SoundService({ store, log, backend });
  store.setState({ settings });
  return { store, sound, played, log };
}

describe('SoundService', () => {
  it('plays what the store reports, and nothing while muted', () => {
    const { store, sound, played, log } = world();
    store.setState({ live: live('idle') });
    store.setState({ live: live('riding') });
    expect(played).toEqual(['Ride starts']);
    sound.toggleMute();
    expect(store.getState().soundMuted).toBe(true);
    store.setState({ live: live('paused') });
    expect(played).toHaveLength(1);
    sound.toggleMute();
    expect(store.getState().soundMuted).toBe(false);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('a broken state never throws into the store', () => {
    const { store, log } = world();
    store.setState({ live: live('riding') });
    expect(() => store.setState({ live: {} as LiveState })).not.toThrow();
    expect(() => store.setState({ live: {} as LiveState })).not.toThrow();
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('mute does nothing while sound is off in Settings', () => {
    const { store, sound } = world({
      ...DEFAULT_SETTINGS,
      sound: { ...DEFAULT_SETTINGS.sound, enabled: false },
    });
    sound.toggleMute();
    expect(store.getState().soundMuted).toBeUndefined();
  });

  it('knows the hard blocks of an episode plan', () => {
    const plan = generateEpisodeWorkout({ lengthMin: 42, effort: 'medium', pattern: 'spread' });
    let t = 0;
    plan.workout.steps.forEach((step, i) => {
      expect(hardAt(plan, t + 0.5)).toBe(plan.blocks[i] === 'hard');
      t += (step as { durationS: number }).durationS;
    });
    expect(plan.blocks).toContain('hard');
    expect(hardAt(plan, t + 1)).toBe(false);
  });
});
