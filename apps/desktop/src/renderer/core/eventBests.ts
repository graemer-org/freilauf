/**
 * The best time of each town-sign sprint (docs/events.md), kept on this computer only: one small
 * JSON map, the signs sprinted for longest ago going first.
 */
import type { BestTimes } from './rideEvents';
import type { KeyValueStorage } from './workoutLibrary';

export const EVENT_BESTS_KEY = 'freilauf.events.townSprints';
const MAX_SIGNS = 300;

export class EventBests implements BestTimes {
  readonly #storage: KeyValueStorage | null;
  #times: Map<string, number> | null = null;

  constructor(storage: KeyValueStorage | null) {
    this.#storage = storage;
  }

  #load(): Map<string, number> {
    if (this.#times) return this.#times;
    const times = new Map<string, number>();
    try {
      const raw = JSON.parse(this.#storage?.getItem(EVENT_BESTS_KEY) ?? '{}') as unknown;
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw))
        for (const [k, v] of Object.entries(raw))
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) times.set(k, v);
    } catch {
      /* damaged: every sign starts afresh */
    }
    this.#times = times;
    return times;
  }

  get(key: string): number | null {
    return this.#load().get(key) ?? null;
  }

  set(key: string, timeS: number): void {
    const times = this.#load();
    times.delete(key);
    times.set(key, timeS);
    for (const k of times.keys()) {
      if (times.size <= MAX_SIGNS) break;
      times.delete(k);
    }
    try {
      this.#storage?.setItem(EVENT_BESTS_KEY, JSON.stringify(Object.fromEntries(times)));
    } catch {
      /* full or not available: kept until the app closes */
    }
  }
}
