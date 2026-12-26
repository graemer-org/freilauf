import { describe, expect, it } from 'vitest';
import type { ReminderSettings } from '../../shared/reminders';
import { DEFAULT_REMINDERS, cleanReminderText, reminderTitle } from '../../shared/reminders';
import type { ReminderConfig, ReminderMoment } from './reminders';
import { REMINDER_CONFIG, Reminders, reminderConfig } from './reminders';

type Patch = { drink?: Partial<ReminderSettings['drink']>; eat?: Partial<ReminderSettings['eat']> };
const settings = (p: Patch = {}): ReminderSettings => ({
  drink: { ...DEFAULT_REMINDERS.drink, ...p.drink },
  eat: { ...DEFAULT_REMINDERS.eat, ...p.eat },
});
const NO_EAT: Patch = { eat: { enabled: false } };

/** A ride in steps of a second; `at` says what is different at a ridden second. */
function ride(p: Patch = {}, config: Partial<ReminderConfig> = {}) {
  const engine = new Reminders(settings(p), { ...REMINDER_CONFIG, ...config });
  let elapsedS = 0;
  let clockS = 1000;
  const came: { atS: number; what: string }[] = [];
  const step = (over: Partial<ReminderMoment> = {}): void => {
    clockS += 1;
    if (over.riding !== false) elapsedS += 1;
    const r = engine.update({
      riding: true,
      elapsedS,
      clockS,
      carbG: null,
      busy: false,
      hold: false,
      drinkOnly: false,
      ...over,
    });
    if (r) came.push({ atS: elapsedS, what: r.kinds.join('+') });
  };
  return {
    engine,
    came,
    to(untilS: number, at: (s: number) => Partial<ReminderMoment> = () => ({})) {
      while (elapsedS < untilS) step(at(elapsedS + 1));
      return came;
    },
    pause(seconds: number) {
      for (let i = 0; i < seconds; i++) step({ riding: false });
    },
  };
}
const list = (came: { atS: number; what: string }[]): [number, string][] =>
  came.map((c) => [c.atS, c.what]);

describe('drink and eat reminders', () => {
  it('drink every 15 minutes, eat every 45; due together they come as one', () => {
    expect(list(ride().to(95 * 60))).toEqual([
      [900, 'drink'],
      [1800, 'drink'],
      [2700, 'drink+eat'],
      [3600, 'drink'],
      [4500, 'drink'],
      [5400, 'drink+eat'],
    ]);
  });

  it('a ride shorter than the first interval has none; switched off there are none', () => {
    expect(ride().to(899)).toEqual([]);
    expect(ride({ drink: { enabled: false }, eat: { enabled: false } }).to(3 * 3600)).toEqual([]);
  });

  it('almost due counts as together, and the plan of the second one stays', () => {
    const came = ride({ drink: { intervalMin: 20 }, eat: { intervalMin: 21 } }).to(42 * 60);
    expect(list(came)).toEqual([
      [1200, 'drink+eat'],
      [2400, 'drink'],
      [2520, 'eat'],
    ]);
  });

  it('pauses do not count, and nothing comes in one', () => {
    const r = ride(NO_EAT);
    r.to(600);
    r.pause(3600);
    expect(r.came).toEqual([]);
    expect(list(r.to(1000))).toEqual([[900, 'drink']]);
  });

  it('stays 8 seconds, also into a pause; R puts it away at once', () => {
    const r = ride(NO_EAT);
    r.to(900);
    expect(r.engine.toLive()).toEqual({ seq: 1, kinds: ['drink'], text: '', sounds: ['drink'] });
    r.pause(7);
    expect(r.engine.toLive()).not.toBeNull();
    r.pause(1);
    expect(r.engine.toLive()).toBeNull();
    expect(r.engine.dismiss()).toBe(false);
    r.to(1800);
    expect(r.engine.dismiss()).toBe(true);
    expect(r.engine.toLive()).toBeNull();
    expect(list(r.to(2700)).at(-1)).toEqual([2700, 'drink']);
  });

  it('waits until the rider has been free for two seconds, and keeps to the plan', () => {
    const r = ride(NO_EAT);
    r.to(2000, (s) => ({ busy: s >= 890 && s < 930 }));
    expect(list(r.came)).toEqual([
      [931, 'drink'],
      [1800, 'drink'],
    ]);
  });

  it('comes anyway after 90 seconds of waiting', () => {
    expect(list(ride(NO_EAT).to(1000, (s) => ({ busy: s > 600 })))).toEqual([[990, 'drink']]);
  });

  it('what is due while it waits comes along', () => {
    const r = ride({ drink: { intervalMin: 15 }, eat: { intervalMin: 16 } });
    r.to(1000, (s) => ({ busy: s >= 890 && s < 965 }));
    expect(list(r.came)).toEqual([[966, 'drink+eat']]);
  });

  it('held back for as long as it takes, then after what follows; the next one counts from there', () => {
    const r = ride(NO_EAT);
    r.to(3000, (s) => ({ hold: s >= 800 && s < 1500, busy: s >= 1500 && s < 1510 }));
    expect(list(r.came)).toEqual([
      [1511, 'drink'],
      [2411, 'drink'],
    ]);
  });

  it('only drinking in an FTP test; eating is due once it is over', () => {
    const r = ride({ drink: { enabled: false } });
    expect(r.to(3000, () => ({ drinkOnly: true }))).toEqual([]);
    expect(list(r.to(3100))).toEqual([[3001, 'eat']]);
  });

  describe('by energy', () => {
    const energy: Patch = { drink: { enabled: false }, eat: { mode: 'energy', carbG: 60 } };
    it('every 60 g of the estimate, whatever the time', () => {
      // 90 g/h, then 180 g/h.
      const g = (s: number): number => (s <= 3600 ? s / 40 : 90 + (s - 3600) / 20);
      const came = ride(energy).to(2 * 3600, (s) => ({ carbG: g(s) }));
      expect(list(came)).toEqual([
        [2400, 'eat'],
        [4200, 'eat'],
        [5400, 'eat'],
        [6600, 'eat'],
      ]);
    });

    it('goes by time while there is no estimate', () => {
      expect(list(ride(energy).to(3000))).toEqual([[2700, 'eat']]);
    });

    it('comes along with a drink when nearly there', () => {
      const r = ride({ eat: { mode: 'energy', carbG: 60 } });
      expect(list(r.to(920, (s) => ({ carbG: (s / 900) * 55 })))).toEqual([[900, 'drink+eat']]);
    });

    it('changing over counts what was burned since the last one', () => {
      const r = ride({ drink: { enabled: false } });
      const burn = (s: number) => ({ carbG: s / 40 });
      r.to(2700, burn);
      r.engine.setSettings(settings(energy));
      r.to(5200, burn);
      expect(list(r.came)).toEqual([
        [2700, 'eat'],
        [5100, 'eat'],
      ]);
    });
  });

  describe('settings during the ride', () => {
    it('a longer interval counts from the last reminder', () => {
      const r = ride(NO_EAT);
      r.to(1000);
      r.engine.setSettings(settings({ ...NO_EAT, drink: { intervalMin: 30 } }));
      expect(list(r.to(3000)).slice(1)).toEqual([[2700, 'drink']]);
    });

    it('a shorter one already over comes soon, not with every step of the field', () => {
      const r = ride(NO_EAT);
      r.to(800);
      for (const intervalMin of [14, 13, 12, 11, 10]) {
        r.engine.setSettings(settings({ ...NO_EAT, drink: { intervalMin } }));
        r.to(r.came.length + 800 + (15 - intervalMin));
      }
      expect(r.came).toEqual([]);
      expect(list(r.to(1500))).toEqual([
        [824, 'drink'],
        [1424, 'drink'],
      ]);
    });

    it('switched on, it counts from then; switched off, it is gone at once', () => {
      const r = ride({ drink: { enabled: false }, eat: { enabled: false } });
      r.to(2000);
      r.engine.setSettings(settings(NO_EAT));
      expect(list(r.to(2900))).toEqual([[2900, 'drink']]);
      r.engine.setSettings(settings({ drink: { enabled: false }, eat: { enabled: false } }));
      expect(r.engine.toLive()).toBeNull();
    });

    it('words and sound do not move anything', () => {
      const r = ride();
      r.to(890);
      r.engine.setSettings(
        settings({ drink: { text: 'Bottle', sound: false }, eat: { text: 'Gel' } }),
      );
      r.to(900);
      expect(r.engine.toLive()).toMatchObject({ text: 'Bottle', sounds: [] });
      r.to(2700);
      expect(r.engine.toLive()).toMatchObject({ text: 'Bottle + Gel', sounds: ['eat'] });
    });
  });

  it('the tuning takes valid numbers only', () => {
    expect(reminderConfig(null)).toEqual(REMINDER_CONFIG);
    expect(reminderConfig({ drinkS: 8, eatS: 'x', showS: 0, clearS: 0, other: 1 })).toEqual({
      ...REMINDER_CONFIG,
      drinkS: 8,
      clearS: 0,
    });
  });

  it('the words: one short line without invisible characters', () => {
    expect(cleanReminderText('  Bottle\n\t 2 ')).toBe('Bottle 2');
    expect(cleanReminderText('a\u0000b\u202Ec\u200Bd')).toBe('abcd');
    expect(cleanReminderText('é'.repeat(40))).toBe('é'.repeat(24));
    expect(cleanReminderText('🍌'.repeat(30))).toBe('🍌'.repeat(24));
    expect(reminderTitle(['drink'])).toBe('Time to drink');
    expect(reminderTitle(['drink', 'eat'])).toBe('Drink and eat');
  });
});
