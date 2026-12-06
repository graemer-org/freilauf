/**
 * Reading the ride history for Freilauf Wrap (docs/wrap.md) without freezing the window: rides
 * are loaded one by one, turned into digests (digest.ts) and kept in memory, with progress and
 * cancellation; a finished Wrap is cached under a fingerprint of the ride list, so opening it
 * again (also after a restart) needs no ride to be read until a ride is added, changed or
 * deleted.
 */
import type { RecordedRide } from '@freilauf/session';
import type { DigestContext, RideDigest } from './digest';
import { DIGEST_VERSION, digestRide } from './digest';
import type { WrapPeriod } from './period';
import { periodKey } from './period';
import type { WrapStats } from './stats';

/** What the loader needs of a ride list entry. */
export interface WrapListItem {
  id: string;
  startedAt: number;
  durationS: number;
  distanceM: number;
  finished: boolean;
}

/** A short, stable fingerprint of a ride list: changes when any ride is added, changed or removed. */
export function rideListFingerprint(items: readonly WrapListItem[]): string {
  const parts = items
    .filter((i) => i.finished)
    .map((i) => `${i.id}:${i.startedAt}:${Math.round(i.durationS)}:${Math.round(i.distanceM)}`)
    .sort();
  // FNV-1a, 2 × 32 bit: plenty to tell ride lists apart; not a security measure.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) {
      const c = p.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    }
    h1 = Math.imul(h1 ^ 0x2c, 0x01000193) >>> 0;
  }
  return `${parts.length}-${h1.toString(36)}${h2.toString(36)}`;
}

export interface LoaderDeps {
  load(id: string): Promise<RecordedRide | null>;
  context(): DigestContext;
  /** Gives the UI a turn (default: a macrotask). */
  yieldToUi?: () => Promise<void>;
  /** Rides digested between two UI turns (default 4). */
  batch?: number;
}

export type Progress = (done: number, total: number) => void;

export class WrapCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'WrapCancelled';
  }
}

const sig = (i: WrapListItem): string =>
  `${DIGEST_VERSION}:${i.startedAt}:${Math.round(i.durationS)}:${Math.round(i.distanceM)}`;

/** Loads and digests rides, keeping every digest for the rest of the session. */
export class WrapLoader {
  readonly #deps: LoaderDeps;
  readonly #cache = new Map<string, { sig: string; digest: RideDigest | null }>();

  constructor(deps: LoaderDeps) {
    this.#deps = deps;
  }

  /** Digests kept in memory (for tests and diagnostics). */
  get cached(): number {
    return this.#cache.size;
  }

  /**
   * The digests of the finished rides that started before `untilMs` (all of them without),
   * oldest first. Rides already digested and unchanged are not read again.
   */
  async digests(
    items: readonly WrapListItem[],
    options: { untilMs?: number; onProgress?: Progress; signal?: AbortSignal } = {},
  ): Promise<RideDigest[]> {
    const wanted = items
      .filter((i) => i.finished && (options.untilMs === undefined || i.startedAt < options.untilMs))
      .sort((a, b) => a.startedAt - b.startedAt);
    const ids = new Set(items.map((i) => i.id));
    for (const id of this.#cache.keys()) if (!ids.has(id)) this.#cache.delete(id);
    const todo = wanted.filter((i) => this.#cache.get(i.id)?.sig !== sig(i));
    const total = todo.length;
    let done = 0;
    options.onProgress?.(0, total);
    const ctx = this.#deps.context();
    const batch = Math.max(1, this.#deps.batch ?? 4);
    const yieldToUi = this.#deps.yieldToUi ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
    for (const item of todo) {
      if (options.signal?.aborted) throw new WrapCancelled();
      let digest: RideDigest | null = null;
      try {
        const ride = await this.#deps.load(item.id);
        digest = ride ? digestRide(ride, ctx) : null;
      } catch {
        digest = null; // an unreadable ride is left out, like in the ride list
      }
      this.#cache.set(item.id, { sig: sig(item), digest });
      done++;
      if (done % batch === 0 || done === total) {
        options.onProgress?.(done, total);
        await yieldToUi();
      }
    }
    if (options.signal?.aborted) throw new WrapCancelled();
    return wanted
      .map((i) => this.#cache.get(i.id)?.digest ?? null)
      .filter((d): d is RideDigest => d !== null);
  }
}

/** Where cached results are kept (localStorage in the app; a Map in tests). */
export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const RESULT_CACHE_KEY = 'freilauf.wrap.results.v1';
/** Results kept at most (the newest win). */
export const RESULT_CACHE_SIZE = 6;

interface CacheEntry {
  key: string;
  stats: WrapStats;
}

/** The cache key of a Wrap: period, ride list, the day it was made and what else shaped it. */
export function resultKey(
  period: WrapPeriod,
  fingerprint: string,
  today: string,
  extra: string,
): string {
  return `${DIGEST_VERSION}|${periodKey(period)}|${fingerprint}|${today}|${extra}`;
}

/** Finished Wraps by key, a few at most. Never throws (a full or blocked storage keeps nothing). */
export class WrapResultCache {
  readonly #storage: CacheStorage | null;

  constructor(storage: CacheStorage | null) {
    this.#storage = storage;
  }

  #read(): CacheEntry[] {
    try {
      const raw = this.#storage?.getItem(RESULT_CACHE_KEY);
      const v = raw ? (JSON.parse(raw) as unknown) : null;
      return Array.isArray(v)
        ? v.filter(
            (e): e is CacheEntry =>
              !!e &&
              typeof e === 'object' &&
              typeof (e as CacheEntry).key === 'string' &&
              !!(e as CacheEntry).stats,
          )
        : [];
    } catch {
      return [];
    }
  }

  get(key: string): WrapStats | null {
    return this.#read().find((e) => e.key === key)?.stats ?? null;
  }

  put(key: string, stats: WrapStats): void {
    const entries = [{ key, stats }, ...this.#read().filter((e) => e.key !== key)].slice(
      0,
      RESULT_CACHE_SIZE,
    );
    try {
      this.#storage?.setItem(RESULT_CACHE_KEY, JSON.stringify(entries));
    } catch {
      // full or blocked: the Wrap is computed again next time
    }
  }
}
