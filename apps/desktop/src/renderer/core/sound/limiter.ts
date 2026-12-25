/**
 * Decides whether, and exactly when, a cue plays (docs/sound.md "Never a pile-up"). Pure: it
 * only knows times. One cue sounds at a time:
 * - the same cue again within its `minGapS` is dropped (a burst becomes one cue);
 * - in the way of a less important cue, it cuts that one;
 * - in the way of an equal or more important one, it waits up to `maxWaitS`, else it is dropped;
 * - at most BUDGET cues below `step` importance start per BUDGET_WINDOW_S.
 * Countdown ticks are booked ahead with their exact times, so everything else fits around them.
 */
import { PRIORITY } from './cues';

export interface CueSlot {
  id: number;
  name: string;
  priority: number;
  startS: number;
  endS: number;
  group: string | undefined;
}

export interface CueRequest {
  name: string;
  priority: number;
  minGapS: number;
  maxWaitS: number;
  durationS: number;
  /** When it should start (clock seconds). */
  atS: number;
  group?: string | undefined;
}

export type LimiterDecision =
  | { play: true; id: number; startS: number; cut: number[] }
  | { play: false; reason: 'gap' | 'busy' | 'budget' };

/** Silence between two cues. */
export const CUE_SPACING_S = 0.05;
export const BUDGET = 4;
export const BUDGET_WINDOW_S = 6;

export class CueLimiter {
  #slots: CueSlot[] = [];
  #lastStart = new Map<string, number>();
  #minor: number[] = [];
  #id = 0;

  /** What is playing or booked (tests, diagnostics). */
  get slots(): readonly CueSlot[] {
    return this.#slots;
  }

  request(r: CueRequest, nowS: number): LimiterDecision {
    this.#slots = this.#slots.filter((s) => s.endS > nowS);
    const last = this.#lastStart.get(r.name);
    if (last !== undefined && Math.abs(r.atS - last) < r.minGapS) {
      return { play: false, reason: 'gap' };
    }
    const minor = r.priority < PRIORITY.step;
    if (minor) {
      this.#minor = this.#minor.filter((t) => t > nowS - BUDGET_WINDOW_S);
      if (this.#minor.length >= BUDGET) return { play: false, reason: 'budget' };
    }
    let startS = r.atS;
    let overlapping: CueSlot[];
    for (;;) {
      overlapping = this.#slots.filter(
        (s) => s.startS < startS + r.durationS + CUE_SPACING_S && s.endS + CUE_SPACING_S > startS,
      );
      const blocking = overlapping.filter((s) => s.priority >= r.priority);
      if (blocking.length === 0) break;
      // Cues that belong to one sequence (three ticks and the tone) never move each other.
      if (r.group !== undefined && blocking.every((s) => s.group === r.group)) break;
      startS = Math.max(...blocking.map((s) => s.endS)) + CUE_SPACING_S + 1e-6;
      if (startS - r.atS > r.maxWaitS) return { play: false, reason: 'busy' };
    }
    const cut = overlapping.filter((s) => s.priority < r.priority).map((s) => s.id);
    this.#slots = this.#slots.filter((s) => !cut.includes(s.id));
    const id = ++this.#id;
    this.#slots.push({
      id,
      name: r.name,
      priority: r.priority,
      startS,
      endS: startS + r.durationS,
      group: r.group,
    });
    this.#lastStart.set(r.name, startS);
    if (minor) this.#minor.push(startS);
    return { play: true, id, startS, cut };
  }

  /** Drops everything of a group that has not ended; returns the ids to silence. */
  cancel(group: string, nowS: number): number[] {
    const gone = this.#slots.filter((s) => s.group === group && s.endS > nowS);
    this.#slots = this.#slots.filter((s) => !gone.includes(s));
    // A cancelled cue that never sounded must not hold back its next request.
    for (const s of gone) if (s.startS > nowS) this.#lastStart.delete(s.name);
    return gone.map((s) => s.id);
  }
}
