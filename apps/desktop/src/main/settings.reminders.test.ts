import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, DEFAULT_SOUND } from '../shared/contract';
import { DEFAULT_REMINDERS } from '../shared/reminders';
import { applySettingsPatch, migrateSettings, sanitizeSettings } from './settings';

describe('reminder settings', () => {
  it('a file from before them gets the defaults, also for their sounds', () => {
    const { reminders: _, ...categories } = DEFAULT_SOUND.categories;
    const old = {
      rider: { name: 'Anna' },
      sound: { ...DEFAULT_SOUND, categories: { ...categories, ghost: false } },
    };
    const s = sanitizeSettings(migrateSettings(old));
    expect(s.reminders).toEqual(DEFAULT_REMINDERS);
    expect(s.sound.categories).toEqual({ ...DEFAULT_SOUND.categories, ghost: false });
    expect(s.rider.name).toBe('Anna');
  });

  it('drink and eat are on: 15 and 45 minutes, 60 g', () => {
    expect(DEFAULT_REMINDERS.drink).toMatchObject({ enabled: true, intervalMin: 15 });
    expect(DEFAULT_REMINDERS.eat).toMatchObject({
      enabled: true,
      mode: 'time',
      intervalMin: 45,
      carbG: 60,
    });
  });

  it('one field changes, the others stay; whole numbers, cleaned words', () => {
    const s = applySettingsPatch(DEFAULT_SETTINGS, {
      reminders: { drink: { intervalMin: 20.4 }, eat: { mode: 'energy', text: ' Gel\n ' } },
    });
    expect(s.reminders).toEqual({
      drink: { ...DEFAULT_REMINDERS.drink, intervalMin: 20 },
      eat: { ...DEFAULT_REMINDERS.eat, mode: 'energy', text: 'Gel' },
    });
    expect(applySettingsPatch(s, { reminders: { eat: { text: '' } } }).reminders.eat.text).toBe('');
  });

  it('ignores what is out of range or no setting', () => {
    const raw = {
      reminders: {
        drink: { enabled: 'yes', intervalMin: 4, text: 7, sound: 1 },
        eat: { mode: 'moon', intervalMin: 500, carbG: 19 },
      },
    };
    expect(sanitizeSettings(raw).reminders).toEqual(DEFAULT_REMINDERS);
    expect(sanitizeSettings({ reminders: [] }).reminders).toEqual(DEFAULT_REMINDERS);
  });
});
