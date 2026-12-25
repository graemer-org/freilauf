/**
 * The rules for asking Overpass servers politely, without the asking itself (the background
 * queue does that: apps/desktop/src/renderer/core/sceneryService.ts): what an answer means, which server to
 * ask next and how long to leave a busy one alone. Also the small cancel and sleep helpers
 * shared with the weather fetch.
 */
import { type OsmElement, parseOverpassJson } from './overpass';

/** What a cancellable operation listens to. */
export interface CancelSignal {
  readonly cancelled: boolean;
  /** Calls `fn` once on cancel (right away if already cancelled); returns an unsubscribe. */
  onCancel(fn: () => void): () => void;
}

export class CancelSource {
  #cancelled = false;
  readonly #listeners = new Set<() => void>();
  readonly signal: CancelSignal;

  constructor() {
    const isCancelled = (): boolean => this.#cancelled;
    const listeners = this.#listeners;
    this.signal = {
      get cancelled() {
        return isCancelled();
      },
      onCancel(fn) {
        if (isCancelled()) {
          fn();
          return () => undefined;
        }
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  }

  get cancelled(): boolean {
    return this.#cancelled;
  }

  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    for (const fn of [...this.#listeners]) {
      try {
        fn();
      } catch {
        // a listener's trouble is not the caller's
      }
    }
    this.#listeners.clear();
  }
}

export interface OverpassResponse {
  status: number;
  text: string;
  /** Seconds from a Retry-After header, if any. */
  retryAfterS?: number | null;
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

/** Timers without depending on DOM or Node typings (this package has neither). */
const timers = globalThis as unknown as {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export function cancellableSleep(ms: number, signal: CancelSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.cancelled) {
      reject(new CancelledError());
      return;
    }
    const timer = timers.setTimeout(() => {
      off();
      resolve();
    }, ms);
    const off = signal.onCancel(() => {
      timers.clearTimeout(timer);
      reject(new CancelledError());
    });
  });
}

/** Settles with `p`, or rejects as soon as the signal is cancelled (whatever `p` does). */
export function untilCancelled<T>(p: Promise<T>, signal: CancelSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const off = signal.onCancel(() => reject(new CancelledError()));
    p.then(
      (v) => {
        off();
        resolve(v);
      },
      (e: unknown) => {
        off();
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Whether a status is worth trying again later. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504 || status === 408;
}

/** What an answer means for the import. */
export type OverpassVerdict =
  | { kind: 'ok'; elements: OsmElement[] }
  /** Too much for one query: ask for smaller pieces. */
  | { kind: 'heavy' }
  /** Try again later, or elsewhere now. `limited`: this client used up its share (429). */
  | { kind: 'busy'; reason: string; limited: boolean; retryAfterS: number | null }
  /** This server will not answer this query, however often it is asked. */
  | { kind: 'refused'; reason: string };

export function judgeAnswer(res: OverpassResponse): OverpassVerdict {
  const retryAfterS =
    typeof res.retryAfterS === 'number' && Number.isFinite(res.retryAfterS)
      ? Math.max(0, res.retryAfterS)
      : null;
  if (res.status !== 200) {
    if (isRetryableStatus(res.status))
      return {
        kind: 'busy',
        reason: `HTTP ${res.status}`,
        limited: res.status === 429,
        retryAfterS,
      };
    return {
      kind: 'refused',
      reason:
        res.status === 400 ? 'did not accept the query (HTTP 400)' : `answered HTTP ${res.status}`,
    };
  }
  const parsed = parseOverpassJson(res.text);
  if (parsed.ok) return { kind: 'ok', elements: parsed.elements };
  if (parsed.heavy) return { kind: 'heavy' };
  if (parsed.retry) return { kind: 'busy', reason: parsed.error, limited: false, retryAfterS };
  return { kind: 'refused', reason: 'sent something that is not map data' };
}

/**
 * Seconds until this client may ask again, from an Overpass `/api/status` page; null when it
 * does not say (or says "now", which a 429 has just contradicted: the public address is several
 * machines, and the page may come from another one).
 */
export function slotWaitS(statusPage: string): number | null {
  if (/\b[1-9]\d* slots? available now/i.test(statusPage)) return null;
  const waits = [...statusPage.matchAll(/slot available after:[^\n]*?in (-?\d+) seconds/gi)].map(
    (m) => Number(m[1]),
  );
  return waits.length > 0 ? Math.max(1, Math.min(...waits)) : null;
}

export interface ServerPoolOptions {
  /** First wait after a busy answer (ms), doubled each time up to the maximum. */
  backoffMs?: number;
  maxBackoffMs?: number;
}

/** Which of the servers to ask next. Times are ms of any steady clock. */
export class ServerPool {
  readonly #backoff: number;
  readonly #max: number;
  readonly #servers: { strikes: number; readyAt: number; refused: boolean }[];
  #current = 0;

  constructor(count: number, options: ServerPoolOptions = {}) {
    this.#backoff = options.backoffMs ?? 5_000;
    this.#max = options.maxBackoffMs ?? 10 * 60_000;
    this.#servers = Array.from({ length: count }, () => ({
      strikes: 0,
      readyAt: 0,
      refused: false,
    }));
  }

  /**
   * The server to ask and how long to wait first: the one that answered last, else the first in
   * the list that is not resting, else the one that is ready soonest. Null when all refused.
   */
  next(now: number): { server: number; waitMs: number } | null {
    const usable = this.#servers.map((s, i) => ({ ...s, i })).filter((s) => !s.refused);
    if (usable.length === 0) return null;
    const ready = usable.filter((s) => s.readyAt <= now);
    const pick =
      ready.find((s) => s.i === this.#current) ??
      ready[0] ??
      usable.reduce((a, b) => (b.readyAt < a.readyAt ? b : a));
    return { server: pick.i, waitMs: Math.max(0, pick.readyAt - now) };
  }

  ok(server: number): void {
    this.#current = server;
    this.#servers[server]!.strikes = 0;
  }

  /** Leaves a busy server alone: as long as it asked for, else longer each time. */
  busy(server: number, now: number, retryAfterS: number | null = null): void {
    const s = this.#servers[server]!;
    const ms =
      retryAfterS !== null
        ? Math.min(retryAfterS * 1000, 3_600_000)
        : Math.min(this.#max, this.#backoff * 2 ** Math.min(20, s.strikes));
    s.strikes++;
    s.readyAt = now + ms;
  }

  /** Not asked again (until `reset`). */
  refuse(server: number): void {
    this.#servers[server]!.refused = true;
  }

  /** The rider says "try again": every server gets a fresh chance. */
  reset(): void {
    this.#current = 0;
    for (const s of this.#servers) Object.assign(s, { strikes: 0, readyAt: 0, refused: false });
  }
}
