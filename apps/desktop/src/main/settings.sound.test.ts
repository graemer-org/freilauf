import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, DEFAULT_SOUND } from '../shared/contract';
import { applySettingsPatch, sanitizeSettings } from './settings';

describe('sound settings', () => {
  it('are on by default, also for a file from before them; speech is off', () => {
    expect(sanitizeSettings({ rider: { name: 'Anna' } }).sound).toEqual(DEFAULT_SOUND);
    expect(DEFAULT_SOUND.enabled).toBe(true);
    expect(DEFAULT_SOUND.speech).toBe(false);
  });

  it('patch one category and keep the others', () => {
    const s = applySettingsPatch(DEFAULT_SETTINGS, { sound: { categories: { ghost: false } } });
    expect(s.sound.categories).toEqual({ ...DEFAULT_SOUND.categories, ghost: false });
    expect(s.sound.volume).toBe(DEFAULT_SOUND.volume);
  });

  it('the voice can be chosen and cleared', () => {
    const s = applySettingsPatch(DEFAULT_SETTINGS, { sound: { voice: 'urn:v' } });
    expect(s.sound.voice).toBe('urn:v');
    expect(applySettingsPatch(s, { sound: { voice: null } }).sound.voice).toBeNull();
  });

  it('ignores invalid values', () => {
    const raw = { sound: { enabled: 'yes', volume: 3, categories: { devices: 1 }, voice: 5 } };
    expect(sanitizeSettings(raw).sound).toEqual(DEFAULT_SOUND);
  });
});
