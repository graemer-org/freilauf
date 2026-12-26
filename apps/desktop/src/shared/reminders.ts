/**
 * Drink and eat reminders during a ride (docs/reminders.md): the data every window shares. They
 * only say something; nothing in the ride reads them.
 */

export type ReminderKind = 'drink' | 'eat';
export const REMINDER_KINDS: readonly ReminderKind[] = ['drink', 'eat'];

/** By ridden time, or by the estimated carbohydrate burned (docs/energy.md). */
export type EatMode = 'time' | 'energy';

/** Settings → Reminders. */
export interface ReminderSettings {
  drink: {
    enabled: boolean;
    /** Whole minutes of ridden time (DRINK_MINUTES). */
    intervalMin: number;
    /** What to reach for, shown next to the reminder; '' = nothing. */
    text: string;
    sound: boolean;
  };
  eat: {
    enabled: boolean;
    mode: EatMode;
    /** Whole minutes of ridden time (EAT_MINUTES); also used while there is no estimate. */
    intervalMin: number;
    /** Whole grams of estimated carbohydrate (EAT_GRAMS). */
    carbG: number;
    text: string;
    sound: boolean;
  };
}

export const DRINK_MINUTES = { min: 5, max: 60 } as const;
export const EAT_MINUTES = { min: 15, max: 120 } as const;
export const EAT_GRAMS = { min: 20, max: 120 } as const;
export const MAX_REMINDER_TEXT = 24;

export const DEFAULT_REMINDERS: ReminderSettings = {
  drink: { enabled: true, intervalMin: 15, text: '', sound: true },
  eat: { enabled: true, mode: 'time', intervalMin: 45, carbG: 60, text: '', sound: true },
};

/** One short line of plain text: no control or invisible characters, no runs of spaces. */
export function cleanReminderText(raw: string): string {
  const plain = raw
    .replace(/\s+/gu, ' ')
    .replace(/[\p{C}\u2028\u2029]/gu, '')
    .replace(/ +/g, ' ')
    .trim();
  return Array.from(plain).slice(0, MAX_REMINDER_TEXT).join('').trimEnd();
}

/** The reminder on screen now. */
export interface ReminderLive {
  /** Counts up per reminder of the ride. */
  seq: number;
  /** What it is about; both when they came due together. */
  kinds: ReminderKind[];
  /** The rider's own words ("Bottle", "Bottle + gel"); '' without any. */
  text: string;
  /** Which of them have their sound on. */
  sounds: ReminderKind[];
}

export interface RemindersLive {
  active: ReminderLive | null;
}

export const REMINDER_KEY = 'R';

export function reminderTitle(kinds: readonly ReminderKind[]): string {
  if (kinds.length > 1) return 'Drink and eat';
  return kinds[0] === 'eat' ? 'Time to eat' : 'Time to drink';
}
