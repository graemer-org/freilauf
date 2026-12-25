/**
 * Settings as the user sees them: what the main process (or the browser store) last confirmed, plus
 * the changes still on their way there. Without this a switch snaps back to its old state after a
 * click and moves only when the answer arrives. Pure bookkeeping, no I/O.
 */
import { applySettingsPatch } from '../../main/settings';
import type { DeepPartial, Settings } from '../../shared/contract';

export class OptimisticSettings {
  #confirmed: Settings | null = null;
  /** Counts the confirmations, so an answer older than the newest one is not taken for it. */
  #revision = 0;
  #pending: { patch: DeepPartial<Settings>; revision: number }[] = [];

  /** The confirmed settings with every pending change on top, validated like the real thing. */
  get view(): Settings | null {
    if (!this.#confirmed) return null;
    return this.#pending.reduce((s, p) => applySettingsPatch(s, p.patch), this.#confirmed);
  }

  /** The store reported its settings (at start, or after any change by anyone). */
  confirm(settings: Settings): void {
    this.#confirmed = settings;
    this.#revision++;
  }

  /**
   * A change was sent. Call the returned function once it is answered: with the settings it led
   * to, or with nothing if it failed, which takes the change back.
   */
  begin(patch: DeepPartial<Settings>): (answer?: Settings) => void {
    const entry = { patch, revision: this.#revision };
    this.#pending.push(entry);
    return (answer) => {
      this.#pending = this.#pending.filter((p) => p !== entry);
      // Normally the change was reported before its answer; if not, the answer is the newest news.
      if (answer && entry.revision === this.#revision) this.confirm(answer);
    };
  }
}
