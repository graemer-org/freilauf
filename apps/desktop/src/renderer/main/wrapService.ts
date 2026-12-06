/**
 * Freilauf Wrap for the window (docs/wrap.md): reads the ride history (WrapLoader), computes
 * and caches the Wrap of a period, offers the periods, the demo history, the start screen's
 * season card and "Save as image". Everything stays on this computer.
 */
import type { RecordedRide } from '@freilauf/session';
import { dayKey } from '@freilauf/community';
import type { RideListItem, Settings } from '../../shared/contract';
import type { ScopedLog } from '../core/logger';
import { NULL_LOG } from '../core/logger';
import { demoHistory } from '../core/wrap/demo';
import type { CacheStorage, Progress } from '../core/wrap/loader';
import { WrapLoader, WrapResultCache, resultKey, rideListFingerprint } from '../core/wrap/loader';
import type { PeriodOption, WrapPeriod } from '../core/wrap/period';
import { periodKey, periodOptions } from '../core/wrap/period';
import type { WrapMemory } from '../core/wrap/season';
import {
  chalkWrittenIn,
  countChalkWritten,
  readWrapMemory,
  seasonalCard,
  writeWrapMemory,
} from '../core/wrap/season';
import type { WrapStats } from '../core/wrap/stats';
import { computeWrap } from '../core/wrap/stats';

export interface WrapServiceDeps {
  rides: { list(): Promise<RideListItem[]>; load(id: string): Promise<RecordedRide | null> };
  routeName(routeId: string): string | undefined;
  rider(): Settings['rider'] | null;
  saveImage(fileName: string, bytes: Uint8Array): Promise<string | null>;
  log?: ScopedLog;
  /** Where results and the small Wrap memory are kept (default: the window's localStorage). */
  storage?: CacheStorage | null;
  now?: () => number;
  utcOffsetMin?: (ms: number) => number;
}

function defaultStorage(): CacheStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const DAY_MS = 86_400_000;

/** First instant after the period (with a day's margin for time zones). */
function periodEndMs(p: WrapPeriod): number {
  const end = p.kind === 'year' ? Date.UTC(p.year + 1, 0, 1) : Date.UTC(p.year, p.month, 1);
  return end + DAY_MS;
}

export class WrapService {
  readonly #deps: WrapServiceDeps;
  readonly #loader: WrapLoader;
  readonly #cache: WrapResultCache;
  readonly #storage: CacheStorage | null;
  readonly #now: () => number;
  readonly #offset: (ms: number) => number;
  readonly #log: ScopedLog;

  constructor(deps: WrapServiceDeps) {
    this.#deps = deps;
    this.#storage = deps.storage === undefined ? defaultStorage() : deps.storage;
    this.#now = deps.now ?? Date.now;
    this.#offset = deps.utcOffsetMin ?? ((ms) => -new Date(ms).getTimezoneOffset());
    this.#log = deps.log ?? NULL_LOG;
    this.#cache = new WrapResultCache(this.#storage);
    this.#loader = new WrapLoader({
      load: (id) => deps.rides.load(id),
      context: () => ({
        utcOffsetMin: this.#offset,
        routeName: (id) => deps.routeName(id),
        rider: deps.rider(),
      }),
    });
  }

  /** Today's local day, `2026-12-06`. */
  today(): string {
    const now = this.#now();
    return dayKey(now, this.#offset(now));
  }

  /** The periods to pick from, for a ride list. */
  periods(rides: readonly RideListItem[]): { years: PeriodOption[]; months: PeriodOption[] } {
    return periodOptions(
      rides.filter((r) => r.finished).map((r) => r.startedAt),
      this.#now(),
      this.#offset,
    );
  }

  /**
   * The start screen's card ("Your 2026 Wrap is ready"), or null. `demo`: for the demo history
   * (simulation mode) instead of the rides.
   */
  seasonCard(rides: readonly RideListItem[], demo = false): { year: number; title: string } | null {
    const now = this.#now();
    const times = demo
      ? demoHistory(Number(this.today().slice(0, 4)) - 1, now).map((d) => d.startedAt)
      : rides.filter((r) => r.finished).map((r) => r.startedAt);
    return seasonalCard(now, this.#offset, times, this.memory().dismissed);
  }

  /** The periods of the demo history (simulation mode). */
  demoPeriods(): { years: PeriodOption[]; months: PeriodOption[] } {
    const now = this.#now();
    return periodOptions(
      demoHistory(Number(this.today().slice(0, 4)) - 1, now).map((d) => d.startedAt),
      now,
      this.#offset,
    );
  }

  memory(): WrapMemory {
    return readWrapMemory(this.#storage);
  }

  /** Hides the start screen's card until the next season. */
  dismissSeason(year: number): void {
    const mem = this.memory();
    if (!mem.dismissed.includes(year)) {
      writeWrapMemory(this.#storage, { dismissed: [...mem.dismissed, year] });
    }
  }

  setShowName(on: boolean): void {
    writeWrapMemory(this.#storage, { showName: on });
  }

  /** A chalk message was written (counted per month for the Wrap). */
  countChalkWritten(): void {
    const now = this.#now();
    countChalkWritten(this.#storage, now, this.#offset(now));
  }

  /**
   * The Wrap of a period. Real rides: from the cache when the ride list is unchanged, else read
   * (only rides up to the period's end) with progress. `demo`: the generated demo history —
   * never stored, never mixed with real rides.
   */
  async compute(
    period: WrapPeriod,
    options: { demo?: boolean; onProgress?: Progress; signal?: AbortSignal } = {},
  ): Promise<WrapStats> {
    const today = this.today();
    if (options.demo) {
      const history = demoHistory(period.year - 1, Math.min(this.#now(), periodEndMs(period)));
      return computeWrap(history, period, today, { chalkWritten: period.kind === 'year' ? 7 : 1 });
    }
    const items = await this.#deps.rides.list();
    const chalkWritten = chalkWrittenIn(this.memory(), periodKey(period));
    const key = resultKey(period, rideListFingerprint(items), today, `c${chalkWritten}`);
    const cached = this.#cache.get(key);
    if (cached) {
      this.#log.info('wrap from cache', { period: periodKey(period) });
      return cached;
    }
    const started = this.#now();
    const digests = await this.#loader.digests(items, {
      untilMs: periodEndMs(period),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const stats = computeWrap(digests, period, today, { chalkWritten });
    this.#cache.put(key, stats);
    this.#log.info('wrap computed', {
      period: periodKey(period),
      rides: stats.rides,
      history: digests.length,
      ms: this.#now() - started,
    });
    return stats;
  }

  saveImage(fileName: string, bytes: Uint8Array): Promise<string | null> {
    return this.#deps.saveImage(fileName, bytes);
  }
}
