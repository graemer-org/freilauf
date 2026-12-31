/**
 * When to remind of drinking and eating (docs/reminders.md). Pure: ridden time and the carbohydrate
 * estimate in, reminders out. No timer, no clock and no way to touch the ride.
 *
 * Each kind counts from its last reminder. One that is due waits while something else needs the
 * rider (`busy`), but not for ever; `hold` keeps everything back for as long as it lasts.
 */
import type { ReminderKind, ReminderLive, ReminderSettings } from '../../shared/reminders';
import { REMINDER_KINDS } from '../../shared/reminders';

export interface ReminderConfig {
  /** Seconds a reminder stays. */
  showS: number;
  /** The rider's attention has been free for this long before one comes. */
  clearS: number;
  /** It waits at most this long (s of ridden time), then comes anyway. */
  maxDelayS: number;
  /** After a change of the settings nothing comes for this long: the rider is still choosing. */
  settleS: number;
  /** Tests and simulation mode: other intervals than the settings' (s, s, g). */
  drinkS?: number;
  eatS?: number;
  eatG?: number;
}

export const REMINDER_CONFIG: ReminderConfig = {
  showS: 8,
  clearS: 2,
  maxDelayS: 90,
  settleS: 20,
};

/** Valid numbers of a tuning (localStorage in simulation mode) over the defaults. */
export function reminderConfig(tuning: unknown): ReminderConfig {
  const out: ReminderConfig = { ...REMINDER_CONFIG };
  if (typeof tuning !== 'object' || tuning === null) return out;
  const t = tuning as Record<string, unknown>;
  const take = (key: keyof ReminderConfig, min: number): void => {
    const v = t[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= 7200) out[key] = v;
  };
  for (const key of ['clearS', 'maxDelayS', 'settleS'] as const) take(key, 0);
  for (const key of ['showS', 'drinkS', 'eatS', 'eatG'] as const) take(key, 1);
  return out;
}

export interface ReminderMoment {
  /** The ride runs (not paused). */
  riding: boolean;
  /** Ridden time (s), without pauses. */
  elapsedS: number;
  /** Any steady clock (s): a reminder on screen goes also while the ride is paused. */
  clockS: number;
  /** Estimated carbohydrate burned so far (g); null while there is no estimate. */
  carbG: number | null;
  /** Something else wants the rider's attention: a card, a change of step, a challenge. */
  busy: boolean;
  /** Not now at all, however long it takes (the hard part of an FTP test). */
  hold: boolean;
  /** Only drinking (an FTP test). */
  drinkOnly: boolean;
}

/** Later than this, the next one counts from now instead of from when this one was due (s). */
const LATE_S = 120;
/** The other kind comes along if it would be due within this share of its interval, or this (s). */
const TOGETHER_SHARE = 0.1;
const TOGETHER_S = 60;

interface Counter {
  /** Ridden time and grams its next reminder is counted from. */
  sinceS: number;
  sinceG: number;
  /** Not before this ridden time (after a change of the settings). */
  notBeforeS: number;
}

export class Reminders {
  #settings: ReminderSettings;
  #config: ReminderConfig;
  #counters: Record<ReminderKind, Counter> = {
    drink: { sinceS: 0, sinceG: 0, notBeforeS: 0 },
    eat: { sinceS: 0, sinceG: 0, notBeforeS: 0 },
  };
  #active: (ReminderLive & { untilS: number }) | null = null;
  #seq = 0;
  #elapsedS = 0;
  #carbG = 0;
  /** Ridden time when something else last wanted the rider, and since when a reminder waits. */
  #busyAt = -Infinity;
  #waitingS: number | null = null;

  constructor(settings: ReminderSettings, config: ReminderConfig = REMINDER_CONFIG) {
    this.#settings = settings;
    this.#config = config;
  }

  setSettings(next: ReminderSettings): void {
    const was = this.#settings;
    if (next === was) return;
    this.#settings = next;
    const changed: Record<ReminderKind, boolean> = {
      drink: next.drink.intervalMin !== was.drink.intervalMin,
      eat:
        next.eat.mode !== was.eat.mode ||
        next.eat.intervalMin !== was.eat.intervalMin ||
        next.eat.carbG !== was.eat.carbG,
    };
    for (const kind of REMINDER_KINDS) {
      const c = this.#counters[kind];
      if (next[kind].enabled && !was[kind].enabled) this.#count(c, this.#elapsedS, this.#carbG);
      else if (changed[kind]) c.notBeforeS = this.#elapsedS + this.#config.settleS;
    }
    if (this.#active?.kinds.some((k) => !next[k].enabled)) this.#active = null;
  }

  /** A reminder is on screen. */
  get present(): boolean {
    return this.#active !== null;
  }

  /** The rider has seen it; false when there is none. */
  dismiss(): boolean {
    const had = this.#active !== null;
    this.#active = null;
    return had;
  }

  /** Advances to this moment; returns the reminder that has just come, if any. */
  update(m: ReminderMoment): ReminderLive | null {
    this.#elapsedS = m.elapsedS;
    if (m.carbG !== null) this.#carbG = m.carbG;
    if (this.#active && m.clockS >= this.#active.untilS) this.#active = null;
    if (m.busy || m.hold) this.#busyAt = m.elapsedS;
    if (!m.riding || this.#active) return null;

    const left = {
      drink: this.#left('drink', m),
      eat: m.drinkOnly ? null : this.#left('eat', m),
    };
    const due = REMINDER_KINDS.some((k) => (left[k]?.s ?? 1) <= 0);
    if (!due) {
      this.#waitingS = null;
      return null;
    }
    // Time held back does not use up the patience for what follows it.
    if (m.hold || this.#waitingS === null) this.#waitingS = m.elapsedS;
    if (m.hold) return null;
    const clear = m.elapsedS - this.#busyAt >= this.#config.clearS;
    if (!clear && m.elapsedS - this.#waitingS < this.#config.maxDelayS) return null;

    const kinds = REMINDER_KINDS.filter((k) => {
      const l = left[k];
      return l !== null && l.s <= l.togetherS;
    });
    for (const kind of kinds) this.#reminded(kind, left[kind]!.s, m);
    this.#waitingS = null;
    const words = kinds.map((k) => this.#settings[k].text).filter((t) => t !== '');
    this.#active = {
      seq: ++this.#seq,
      kinds,
      text: words.join(' + '),
      sounds: kinds.filter((k) => this.#settings[k].sound),
      untilS: m.clockS + this.#config.showS,
    };
    return this.#live(this.#active);
  }

  toLive(): ReminderLive | null {
    return this.#active && this.#live(this.#active);
  }

  #live({ seq, kinds, text, sounds }: ReminderLive): ReminderLive {
    return { seq, kinds: [...kinds], text, sounds: [...sounds] };
  }

  /** What is counted for a kind: seconds, or grams while there is an estimate. */
  #interval(kind: ReminderKind, m: ReminderMoment): { grams: boolean; every: number } {
    const s = this.#settings;
    const c = this.#config;
    if (kind === 'drink') return { grams: false, every: c.drinkS ?? s.drink.intervalMin * 60 };
    if (s.eat.mode === 'energy' && m.carbG !== null)
      return { grams: true, every: c.eatG ?? s.eat.carbG };
    return { grams: false, every: c.eatS ?? s.eat.intervalMin * 60 };
  }

  /** How much is left until it is due (s or g; ≤ 0: due), and how little counts as together. */
  #left(kind: ReminderKind, m: ReminderMoment): { s: number; togetherS: number } | null {
    if (!this.#settings[kind].enabled) return null;
    const c = this.#counters[kind];
    if (m.elapsedS < c.notBeforeS) return null;
    const { grams, every } = this.#interval(kind, m);
    const share = every * TOGETHER_SHARE;
    return grams
      ? { s: c.sinceG + every - m.carbG!, togetherS: share }
      : { s: c.sinceS + every - m.elapsedS, togetherS: Math.min(TOGETHER_S, share) };
  }

  /** The next one keeps to the plan (every full quarter of an hour), unless this one came late. */
  #reminded(kind: ReminderKind, left: number, m: ReminderMoment): void {
    const { grams, every } = this.#interval(kind, m);
    const late = -left > (grams ? every / 4 : Math.min(LATE_S, every / 2));
    const ahead = late ? 0 : left;
    this.#count(
      this.#counters[kind],
      m.elapsedS + (grams ? 0 : ahead),
      this.#carbG + (grams ? ahead : 0),
    );
  }

  #count(c: Counter, sinceS: number, sinceG: number): void {
    c.sinceS = sinceS;
    c.sinceG = sinceG;
    c.notBeforeS = 0;
  }
}
