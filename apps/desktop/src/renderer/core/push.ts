/**
 * "Tell friends' phones when I start riding" (ADR 0015) — the app-side logic that needs no
 * network: the phones' subscriptions per circle (persisted), the per-circle switch and rate
 * limit, when a ride counts as started, and the list the UI shows. Unit-tested in push.test.ts;
 * `main/companionService.ts` wires it to the meeting point and the main process's sender.
 */
import {
  PUSH_AFTER_RIDING_MS,
  PUSH_MIN_GAP_MS,
  PushSubscriptions,
  sanitizeName,
  type LivePushSubscription,
} from '@freilauf/p2p';
import type { KeyValueStorage } from './workoutLibrary';

export const PUSH_STORAGE_KEY = 'freilauf.push.v1';

interface CirclePush {
  /** "Tell friends' phones when I start riding" (default off). */
  notify: boolean;
  /** When this app last notified this circle (rate limit: once per 30 min). */
  lastSentAt: number;
  subs: PushSubscriptions;
}

/** The phones of every circle this app is in, and the per-circle switch. */
export class PushStore {
  readonly #storage: KeyValueStorage | null;
  readonly #circles = new Map<string, CirclePush>();
  #saved = '';

  constructor(storage: KeyValueStorage | null, now: number) {
    this.#storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(PUSH_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    try {
      const v = raw ? (JSON.parse(raw) as unknown) : null;
      const circles =
        typeof v === 'object' && v !== null ? (v as { circles?: unknown }).circles : null;
      if (typeof circles === 'object' && circles !== null) {
        for (const [id, c] of Object.entries(circles as Record<string, unknown>).slice(0, 16)) {
          if (!/^[a-z0-9]{4,24}$/.test(id) || typeof c !== 'object' || c === null) continue;
          const r = c as Record<string, unknown>;
          this.#circles.set(id, {
            notify: r['notify'] === true,
            lastSentAt:
              typeof r['lastSentAt'] === 'number' && Number.isFinite(r['lastSentAt'])
                ? Math.min(r['lastSentAt'], now)
                : 0,
            subs: new PushSubscriptions(Array.isArray(r['subs']) ? r['subs'] : [], now),
          });
        }
      }
    } catch {
      // malformed: start empty
    }
    this.#saved = this.#serialise();
  }

  circle(id: string): CirclePush {
    let c = this.#circles.get(id);
    if (!c) {
      c = { notify: false, lastSentAt: 0, subs: new PushSubscriptions() };
      this.#circles.set(id, c);
    }
    return c;
  }

  has(id: string): boolean {
    return this.#circles.has(id);
  }

  /** Circles with the switch on. */
  notifying(): string[] {
    return [...this.#circles.entries()].filter(([, c]) => c.notify).map(([id]) => id);
  }

  setNotify(id: string, on: boolean): void {
    this.circle(id).notify = on;
    this.save();
  }

  forget(id: string): void {
    this.#circles.delete(id);
    this.save();
  }

  /** Writes when something changed (cheap to call often). */
  save(): void {
    const next = this.#serialise();
    if (next === this.#saved) return;
    try {
      this.#storage?.setItem(PUSH_STORAGE_KEY, next);
      this.#saved = next;
    } catch {
      // storage full or denied: kept in memory for this session
    }
  }

  #serialise(): string {
    const circles: Record<string, unknown> = {};
    for (const [id, c] of this.#circles) {
      circles[id] = { notify: c.notify, lastSentAt: c.lastSentAt, subs: c.subs.toJSON() };
    }
    return JSON.stringify({ v: 1, circles });
  }
}

/**
 * When a ride is announced: once per ride, after 60 s of actual riding (pauses do not count), never
 * on a resume — the app calls `rideStarted` only for a new ride (after its countdown).
 */
export class RidePushTrigger {
  #ridingMs = 0;
  #lastAt: number | null = null;
  #armed = false;

  rideStarted(): void {
    this.#armed = true;
    this.#ridingMs = 0;
    this.#lastAt = null;
  }

  /** True once, when the ride has lasted long enough. */
  tick(state: 'idle' | 'riding' | 'paused', now: number): boolean {
    if (state === 'idle') {
      this.#armed = false;
      this.#lastAt = null;
      return false;
    }
    if (!this.#armed) return false;
    if (state === 'riding' && this.#lastAt !== null) {
      this.#ridingMs += Math.max(0, Math.min(5_000, now - this.#lastAt));
    }
    this.#lastAt = now;
    if (this.#ridingMs < PUSH_AFTER_RIDING_MS) return false;
    this.#armed = false;
    return true;
  }
}

/** May this circle be notified now (at most once per 30 min)? */
export function pushDue(lastSentAt: number, now: number): boolean {
  return now - lastSentAt >= PUSH_MIN_GAP_MS || lastSentAt > now;
}

function sameName(a: string, b: string): boolean {
  const x = sanitizeName(a).toLocaleLowerCase();
  return x !== '' && x === sanitizeName(b).toLocaleLowerCase();
}

/**
 * Who gets the notification: every live subscription of the circle except the rider's own phone,
 * recognised by the rider's name (the companion page has no other link to the app). Bounded.
 */
export function pushTargets(
  subs: readonly LivePushSubscription[],
  ownName: string,
  ownMemberId: string,
): LivePushSubscription[] {
  return subs.filter((s) => s.id !== ownMemberId && !sameName(s.name, ownName)).slice(0, 50);
}

export interface PhoneRow {
  id: string;
  name: string;
  /** "refreshed today", "refreshed 3 days ago". */
  refreshed: string;
  /** The rider's own phone (same name): not notified. */
  own: boolean;
}

export function phoneRows(
  subs: readonly LivePushSubscription[],
  ownName: string,
  ownMemberId: string,
  now: number,
): PhoneRow[] {
  return subs
    .map((s) => {
      const days = Math.max(0, Math.floor((now - s.updatedAt) / 86_400_000));
      return {
        id: s.id,
        name: s.name,
        refreshed:
          days === 0
            ? 'refreshed today'
            : days === 1
              ? 'refreshed yesterday'
              : `refreshed ${days} days ago`,
        own: s.id === ownMemberId || sameName(s.name, ownName),
      };
    })
    .sort((a, b) => Number(a.own) - Number(b.own) || a.name.localeCompare(b.name));
}

/** "12 min ago", "2 h ago" for "Last told friends' phones …". */
export function agoText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}
