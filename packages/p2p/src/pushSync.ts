/**
 * Moving phones' push subscriptions through a circle (ADR 0015, docs/p2p.md "Push
 * subscriptions") over the meeting point. A companion page announces its own subscription to
 * every rider app it meets (until each confirmed it); rider apps keep the circle's set
 * (`PushSubscriptions`, ≤ 50 phones) and reconcile it among themselves, so Ben's app also learns
 * Sam's phone although Sam only ever met Anna's app.
 *
 * Reconciliation is cheap because the set is small: apps exchange an 8-hex digest of
 * (id, updatedAt, removed) every 30 s and 2 s after a change; on a mismatch each side sends its
 * whole set (chunked, ≤ 8 KiB per message, at most once per 10 s per peer) and both merge
 * (newest record per phone wins, removals included).
 *
 * Wire messages (JSON text on the meeting point, only between peers whose presence announces
 * `"push":1`; ≤ 8 KiB each; `v` is the meeting point's message version):
 *
 *   {"v":1,"t":"push-sub","s":{…PushSubscriptionRecord}}   phone → app: its own record
 *   {"v":1,"t":"push-ack","id":"<member id>","u":<updatedAt>} app → phone: "I have it"
 *   {"v":1,"t":"push-sum","d":"<8 hex>","n":<records>}      app ↔ app: digest of the set
 *   {"v":1,"t":"push-set","i":0,"last":true,"s":[…records]} app ↔ app: the whole set (chunked)
 *
 * A phone may only announce (or remove) the record whose id is its own member id; records that
 * arrive in a `push-set` are taken as the circle's (the trust boundary is the circle link,
 * ADR 0013). Every record is validated (`sanitizePushSubscription`), every peer rate-limited.
 */
import { TokenBucket } from './cheers';
import {
  sanitizePushSubscription,
  type PushSubscriptionRecord,
  type PushSubscriptions,
} from './push';
import { defaultTimers, Events, type Timers, type Unsubscribe } from './runtime';

export const PUSH_WIRE_VERSION = 1;
export const PUSH_MAX_WIRE_BYTES = 8 * 1024;
/** Apps send their digest to each app this often (and 2 s after a change). */
export const PUSH_SUM_EVERY_MS = 30_000;
const SUM_AFTER_CHANGE_MS = 2_000;
/** The whole set to one peer at most this often. */
const SET_GAP_MS = 10_000;
/** A phone offers its record to an app that has not confirmed it again after this. */
export const PUSH_OFFER_RETRY_MS = 5 * 60_000;
const MAX_SET_RECORDS = 200;
const MAX_CHUNKS = 8;
const TICK_MS = 1_000;
const MEMBER_ID = /^[a-z0-9]{8,24}$/;

export type PushWire =
  | { t: 'push-sub'; s: unknown }
  | { t: 'push-ack'; id: string; u: number }
  | { t: 'push-sum'; d: string; n: number }
  | { t: 'push-set'; i: number; last: boolean; s: unknown[] };

/** Cheap test: a push-protocol message (the meeting point hands these to PushSync). */
export function isPushWire(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length <= PUSH_MAX_WIRE_BYTES &&
    raw.startsWith('{"v":1,"t":"push-')
  );
}

/** Parses one push-protocol message; null for anything else. Records are checked later. */
export function decodePushWire(raw: unknown): PushWire | null {
  if (!isPushWire(raw)) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  if (m['v'] !== PUSH_WIRE_VERSION) return null;
  switch (m['t']) {
    case 'push-sub':
      return typeof m['s'] === 'object' && m['s'] !== null ? { t: 'push-sub', s: m['s'] } : null;
    case 'push-ack': {
      const id = m['id'];
      const u = m['u'];
      return typeof id === 'string' &&
        MEMBER_ID.test(id) &&
        typeof u === 'number' &&
        Number.isInteger(u)
        ? { t: 'push-ack', id, u }
        : null;
    }
    case 'push-sum': {
      const d = m['d'];
      const n = m['n'];
      return typeof d === 'string' &&
        /^[0-9a-f]{8}$/.test(d) &&
        typeof n === 'number' &&
        Number.isInteger(n) &&
        n >= 0 &&
        n <= MAX_SET_RECORDS
        ? { t: 'push-sum', d, n }
        : null;
    }
    case 'push-set': {
      const i = m['i'];
      const s = m['s'];
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= MAX_CHUNKS) return null;
      if (!Array.isArray(s) || s.length > MAX_SET_RECORDS) return null;
      return { t: 'push-set', i, last: m['last'] === true, s };
    }
    default:
      return null;
  }
}

/** Packs records into `push-set` messages of ≤ 8 KiB each (≤ 8 chunks). */
export function pushSetMessages(records: readonly PushSubscriptionRecord[]): string[] {
  const parts: string[][] = [[]];
  let bytes = 0;
  const budget = PUSH_MAX_WIRE_BYTES - 64;
  for (const r of records) {
    const raw = JSON.stringify(r);
    if (bytes + raw.length + 1 > budget && parts.at(-1)!.length > 0) {
      if (parts.length >= MAX_CHUNKS) break;
      parts.push([]);
      bytes = 0;
    }
    parts.at(-1)!.push(raw);
    bytes += raw.length + 1;
  }
  return parts.map(
    (p, i) =>
      `{"v":${PUSH_WIRE_VERSION},"t":"push-set","i":${i},"last":${i === parts.length - 1},"s":[${p.join(',')}]}`,
  );
}

export function pushSubMessage(record: PushSubscriptionRecord): string {
  return JSON.stringify({ v: PUSH_WIRE_VERSION, t: 'push-sub', s: record });
}

// ─────────────────────────── the engine ───────────────────────────

/** A member of the meeting point that speaks the push protocol. */
export interface PushPeer {
  peerId: string;
  memberId: string;
  name: string;
  phone: boolean;
}

/** What the engine needs from the meeting point (`meetingPointPushLink`) or a test double. */
export interface PushLink {
  peers(): PushPeer[];
  send(peerId: string, raw: string): boolean;
  onMessage(listener: (peerId: string, raw: string) => void): Unsubscribe;
  onPeers(listener: () => void): Unsubscribe;
}

export type PushSyncOptions = {
  link: PushLink;
  timers?: Timers;
  now?: () => number;
} & (
  | {
      /** A rider app: keeps and reconciles the circle's set. */
      role: 'member';
      store: PushSubscriptions;
    }
  | {
      /** A companion page: announces its own record (null: nothing to announce). */
      role: 'phone';
      own: () => PushSubscriptionRecord | null;
    }
);

export interface PushAcked {
  memberId: string;
  name: string;
  updatedAt: number;
}

interface PushEvents {
  /** Apps: the set changed through a peer (persist it). */
  changed: { from: string };
  /** Phones: an app confirmed the current record. */
  acked: PushAcked;
}

interface PeerState {
  peer: PushPeer;
  in: TokenBucket;
  sumAt: number;
  sumDigest: string;
  setAt: number;
  chunks: { next: number; records: unknown[] } | null;
  /** Phones: the record key last offered to this app, when, and whether it was confirmed. */
  offeredKey: string;
  offeredAt: number;
  ackedKey: string;
}

export class PushSync {
  readonly role: 'member' | 'phone';
  readonly #link: PushLink;
  readonly #store: PushSubscriptions | null;
  readonly #own: (() => PushSubscriptionRecord | null) | null;
  readonly #timers: Timers;
  readonly #now: () => number;
  readonly #events = new Events<PushEvents>();
  readonly #peers = new Map<string, PeerState>();
  #interval: unknown;
  #off: Unsubscribe[];
  #closed = false;
  readonly stats = { sent: 0, received: 0, dropped: 0 };

  constructor(options: PushSyncOptions) {
    this.role = options.role;
    this.#link = options.link;
    this.#store = options.role === 'member' ? options.store : null;
    this.#own = options.role === 'phone' ? options.own : null;
    this.#timers = options.timers ?? defaultTimers;
    this.#now = options.now ?? Date.now;
    this.#off = [
      this.#link.onMessage((peerId, raw) => this.#onMessage(peerId, raw)),
      this.#link.onPeers(() => this.tick()),
    ];
    this.#interval = this.#timers.setInterval(() => this.tick(), TICK_MS);
    this.#syncPeers();
  }

  onChanged(listener: (e: { from: string }) => void): Unsubscribe {
    return this.#events.on('changed', listener);
  }

  onAcked(listener: (e: PushAcked) => void): Unsubscribe {
    return this.#events.on('acked', listener);
  }

  /** Something local changed (own record, a removal after 410): go out now, not in 30 s. */
  poke(): void {
    if (this.#closed) return;
    for (const p of this.#peers.values()) p.offeredAt = -Infinity;
    this.tick();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#timers.clearInterval(this.#interval);
    for (const off of this.#off) off();
    this.#off = [];
    this.#peers.clear();
    this.#events.clear();
  }

  /** Runs every second (exposed for tests). */
  tick(): void {
    if (this.#closed) return;
    this.#syncPeers();
    const now = this.#now();
    for (const p of this.#peers.values()) {
      if (this.#store) {
        if (!p.peer.phone) this.#offerSum(p, now);
      } else if (!p.peer.phone) this.#offerOwn(p, now);
    }
  }

  #syncPeers(): void {
    const seen = new Set<string>();
    for (const peer of this.#link.peers()) {
      seen.add(peer.peerId);
      const known = this.#peers.get(peer.peerId);
      if (known) {
        known.peer = peer;
        continue;
      }
      this.#peers.set(peer.peerId, {
        peer,
        in: new TokenBucket(12, 500),
        sumAt: -Infinity,
        sumDigest: '',
        setAt: -Infinity,
        chunks: null,
        offeredKey: '',
        offeredAt: -Infinity,
        ackedKey: '',
      });
    }
    for (const id of [...this.#peers.keys()]) if (!seen.has(id)) this.#peers.delete(id);
  }

  #send(p: PeerState, raw: string): void {
    if (this.#link.send(p.peer.peerId, raw)) this.stats.sent++;
  }

  // ── apps ──

  #offerSum(p: PeerState, now: number): void {
    const store = this.#store!;
    const d = store.digest(now);
    const due =
      now - p.sumAt >= PUSH_SUM_EVERY_MS ||
      (d !== p.sumDigest && now - p.sumAt >= SUM_AFTER_CHANGE_MS);
    if (!due) return;
    p.sumAt = now;
    p.sumDigest = d;
    this.#send(
      p,
      JSON.stringify({ v: PUSH_WIRE_VERSION, t: 'push-sum', d, n: store.all(now).length }),
    );
  }

  #sendSet(p: PeerState, now: number): void {
    if (now - p.setAt < SET_GAP_MS) return;
    p.setAt = now;
    for (const raw of pushSetMessages(this.#store!.all(now))) this.#send(p, raw);
  }

  #mergeAll(records: readonly unknown[], from: PushPeer, now: number): void {
    let changed = false;
    for (const r of records) {
      const res = this.#store!.merge(r, now);
      if (res === 'added' || res === 'updated') changed = true;
    }
    if (changed) this.#events.emit('changed', { from: from.memberId });
  }

  // ── phones ──

  #offerOwn(p: PeerState, now: number): void {
    const own = this.#own?.() ?? null;
    if (!own) return;
    const key = `${own.id}:${own.updatedAt}:${own.removed ? 1 : 0}`;
    if (p.ackedKey === key) return;
    if (p.offeredKey === key && now - p.offeredAt < PUSH_OFFER_RETRY_MS) return;
    p.offeredKey = key;
    p.offeredAt = now;
    this.#send(p, pushSubMessage(own));
  }

  // ── incoming ──

  #onMessage(peerId: string, raw: string): void {
    if (this.#closed) return;
    let p = this.#peers.get(peerId);
    if (!p) {
      this.#syncPeers();
      p = this.#peers.get(peerId);
      if (!p) return;
    }
    const now = this.#now();
    if (!p.in.take(now)) {
      this.stats.dropped++;
      return;
    }
    const w = decodePushWire(raw);
    if (!w) return;
    this.stats.received++;
    const store = this.#store;
    switch (w.t) {
      case 'push-sub': {
        // Apps accept a phone's own record only.
        if (!store || !p.peer.phone) return;
        const rec = sanitizePushSubscription(w.s, now);
        if (!rec || rec.id !== p.peer.memberId) return;
        const res = store.merge(rec, now);
        if (res === 'refused' || res === 'older') return;
        this.#send(
          p,
          JSON.stringify({ v: PUSH_WIRE_VERSION, t: 'push-ack', id: rec.id, u: rec.updatedAt }),
        );
        if (res !== 'same') this.#events.emit('changed', { from: p.peer.memberId });
        return;
      }
      case 'push-ack': {
        if (store || p.peer.phone) return;
        const own = this.#own?.();
        if (!own || own.id !== w.id || own.updatedAt !== w.u) return;
        p.ackedKey = `${own.id}:${own.updatedAt}:${own.removed ? 1 : 0}`;
        this.#events.emit('acked', {
          memberId: p.peer.memberId,
          name: p.peer.name,
          updatedAt: w.u,
        });
        return;
      }
      case 'push-sum':
        if (!store || p.peer.phone) return;
        if (w.d !== store.digest(now)) this.#sendSet(p, now);
        return;
      case 'push-set': {
        if (!store || p.peer.phone) return;
        let acc = p.chunks;
        if (w.i === 0 || !acc) acc = { next: 0, records: [] };
        if (w.i !== acc.next) {
          p.chunks = null;
          return;
        }
        acc.records.push(...w.s);
        acc.next++;
        p.chunks = w.last ? null : acc;
        if (!w.last && acc.records.length <= MAX_SET_RECORDS) return;
        p.chunks = null;
        this.#mergeAll(acc.records.slice(0, MAX_SET_RECORDS), p.peer, now);
        // Tell them our digest soon: if they still lack something, they ask by sending theirs.
        p.sumAt = Math.min(p.sumAt, now - PUSH_SUM_EVERY_MS + SUM_AFTER_CHANGE_MS);
        return;
      }
    }
  }
}
