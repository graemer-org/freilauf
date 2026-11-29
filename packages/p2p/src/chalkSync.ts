/**
 * Moving chalk messages between the members of a circle (ADR 0014, docs/p2p.md "Chalk messages")
 * over the meeting point, without a backend: whenever two members are online together their
 * apps reconcile the sets of message ids they hold and send each other what the other lacks —
 * also messages written by someone else (store and forward), so a message written while only Ben
 * was online reaches Anna later through Ben. A companion page keeps its own outbox and hands its
 * messages to every rider app it meets until each confirmed them ("delivered to Anna").
 *
 * Wire messages (JSON text on the meeting point, only between peers whose presence announces
 * `"chalk":1`; ≤ 8 KiB each; `v` is the meeting point's message version):
 *
 *   {"v":1,"t":"chalk-sum","d":"<16 × 8 hex>","n":123}      digest of the ids held, per bucket
 *   {"v":1,"t":"chalk-ids","b":3,"i":0,"last":true,"ids":[…]} ids held in one bucket (chunked)
 *   {"v":1,"t":"chalk","m":[{…ChalkMessage},…]}              messages (≤ 40 per batch)
 *   {"v":1,"t":"chalk-ack","ids":[…]}                        "I have these now"
 *   {"v":1,"t":"routes","r":[{…catalogue route},…]}          a rider's routes, to phones only
 *
 * Apps reconcile with apps; phones never receive the circle's messages (only acks and the route
 * catalogue). Every peer is rate-limited in both directions; everything is validated.
 */
import {
  CHALK_BUCKETS,
  chalkBucket,
  chalkDigest,
  decodeCatalogueRoute,
  differingBuckets,
  encodeCatalogueRoute,
  ROUTE_CATALOGUE_MAX,
  type ChalkAcceptResult,
  type ChalkMessage,
  type RouteCatalogueEntry,
} from './chalk';
import { TokenBucket } from './cheers';
import { defaultTimers, Events, type Timers, type Unsubscribe } from './runtime';

export const CHALK_WIRE_VERSION = 1;
/** Capability announced in the presence record (`"chalk":1`). */
export const CHALK_PROTOCOL = 1;
export const CHALK_MAX_WIRE_BYTES = 8 * 1024;
const MAX_BATCH = 40;
const MAX_IDS_PER_CHUNK = 300;
const MAX_ACK_IDS = 200;
const MAX_CHUNKS = 8;
/** An app sends its digest this often to each app it meets (and soon after a change). */
export const CHALK_SUM_EVERY_MS = 20_000;
const SUM_AFTER_CHANGE_MS = 2_000;
/** One bucket's ids at most this often per peer. */
const IDS_GAP_MS = 10_000;
/** A phone offers its unconfirmed messages to an app again after this. */
export const CHALK_OUTBOX_RETRY_MS = 15_000;
/** The route catalogue goes to a phone on meeting and when it changes, else this often. */
const CATALOGUE_EVERY_MS = 5 * 60_000;
const TICK_MS = 250;
/** Sender: at most 4 messages per second per peer (bursts of 8); the receiver allows 5 (16). */
const OUT_BURST = 8;
const OUT_REFILL_MS = 250;
const IN_BURST = 16;
const IN_REFILL_MS = 200;
const MAX_QUEUE = 200;
const ID = /^[a-z0-9]{10,20}$/;

function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export type ChalkWire =
  | { t: 'chalk-sum'; d: string; n: number }
  | { t: 'chalk-ids'; b: number; i: number; last: boolean; ids: string[] }
  | { t: 'chalk'; m: unknown[] }
  | { t: 'chalk-ack'; ids: string[] }
  | { t: 'routes'; r: RouteCatalogueEntry[] };

/** Cheap test: a chalk-protocol message (the meeting point hands these to ChalkSync). */
export function isChalkWire(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length <= CHALK_MAX_WIRE_BYTES &&
    (raw.startsWith('{"v":1,"t":"chalk') || raw.startsWith('{"v":1,"t":"routes"'))
  );
}

function idList(v: unknown, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: string[] = [];
  for (const id of v) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    out.push(id);
  }
  return out;
}

/** Parses one chalk-protocol message; null for anything else. Records are checked later. */
export function decodeChalkWire(raw: unknown): ChalkWire | null {
  if (!isChalkWire(raw)) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  if (m['v'] !== CHALK_WIRE_VERSION) return null;
  switch (m['t']) {
    case 'chalk-sum': {
      const d = m['d'];
      const n = m['n'];
      if (typeof d !== 'string' || !/^[0-9a-f]+$/.test(d) || d.length !== CHALK_BUCKETS * 8)
        return null;
      return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100_000
        ? { t: 'chalk-sum', d, n }
        : null;
    }
    case 'chalk-ids': {
      const b = m['b'];
      const i = m['i'];
      const ids = idList(m['ids'], MAX_IDS_PER_CHUNK);
      if (!ids || typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b >= CHALK_BUCKETS)
        return null;
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= MAX_CHUNKS) return null;
      return { t: 'chalk-ids', b, i, last: m['last'] === true, ids };
    }
    case 'chalk': {
      const list = m['m'];
      return Array.isArray(list) && list.length > 0 && list.length <= MAX_BATCH
        ? { t: 'chalk', m: list }
        : null;
    }
    case 'chalk-ack': {
      const ids = idList(m['ids'], MAX_ACK_IDS);
      return ids && ids.length > 0 ? { t: 'chalk-ack', ids } : null;
    }
    case 'routes': {
      const list = m['r'];
      if (!Array.isArray(list) || list.length > ROUTE_CATALOGUE_MAX) return null;
      const r: RouteCatalogueEntry[] = [];
      for (const x of list) {
        const route = decodeCatalogueRoute(x);
        if (route && !r.some((y) => y.id === route.id)) r.push(route);
      }
      return { t: 'routes', r };
    }
    default:
      return null;
  }
}

/** Packs records into `chalk` messages of ≤ 40 records and ≤ 8 KiB each. */
export function chalkBatches(messages: readonly ChalkMessage[]): string[] {
  const out: string[] = [];
  let parts: string[] = [];
  let bytes = 0;
  const head = `{"v":${CHALK_WIRE_VERSION},"t":"chalk","m":[`;
  const flush = (): void => {
    if (parts.length > 0) out.push(`${head}${parts.join(',')}]}`);
    parts = [];
    bytes = utf8Length(head) + 2;
  };
  flush();
  for (const m of messages) {
    const raw = JSON.stringify(m);
    const len = utf8Length(raw) + 1;
    if (parts.length >= MAX_BATCH || bytes + len > CHALK_MAX_WIRE_BYTES) flush();
    parts.push(raw);
    bytes += len;
  }
  flush();
  return out;
}

/** Packs a catalogue into `routes` messages of ≤ 8 KiB (≤ 30 routes in all). */
export function catalogueMessages(routes: readonly RouteCatalogueEntry[]): string[] {
  const wire = routes
    .slice(0, ROUTE_CATALOGUE_MAX)
    .map(encodeCatalogueRoute)
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const out: string[] = [];
  let parts: string[] = [];
  const head = `{"v":${CHALK_WIRE_VERSION},"t":"routes","r":[`;
  let bytes = head.length + 2;
  for (const r of wire) {
    const raw = JSON.stringify(r);
    if (parts.length > 0 && bytes + raw.length + 1 > CHALK_MAX_WIRE_BYTES) {
      out.push(`${head}${parts.join(',')}]}`);
      parts = [];
      bytes = head.length + 2;
    }
    parts.push(raw);
    bytes += raw.length + 1;
  }
  if (parts.length > 0) out.push(`${head}${parts.join(',')}]}`);
  return out;
}

// ─────────────────────────── the engine ───────────────────────────

/** A member of the meeting point that speaks the chalk protocol. */
export interface ChalkPeer {
  peerId: string;
  memberId: string;
  name: string;
  /** A companion page: gets the route catalogue, never the circle's messages. */
  phone: boolean;
}

/** What the engine needs from the meeting point (`meetingPointChalkLink`) or a test double. */
export interface ChalkLink {
  peers(): ChalkPeer[];
  send(peerId: string, raw: string): boolean;
  onMessage(listener: (peerId: string, raw: string) => void): Unsubscribe;
  onPeers(listener: () => void): Unsubscribe;
}

/** The engine's view of the local messages of one circle. */
export interface ChalkSyncStore {
  /** Changes whenever the set changes (digest caching). */
  readonly revision: number;
  /** Messages offered to others: an app's whole set, a phone's unconfirmed outbox. */
  relayable(now: number): ChalkMessage[];
  /** Ids others need not send here (held, or refused here). Apps only. */
  knownIds(now: number): string[];
  /** A record that arrived (validated by the store). Phones refuse everything. */
  accept(raw: unknown, now: number): ChalkAcceptResult;
  /** Phones: member ids that already confirmed a message (persisted by the page). */
  confirmedBy?(id: string): readonly string[];
}

export interface ChalkSyncOptions {
  link: ChalkLink;
  store: ChalkSyncStore;
  /** 'member': an app (stores, relays, reconciles); 'outbox': a companion page. */
  role: 'member' | 'outbox';
  /** Apps: the routes offered to companion pages. */
  catalogue?: () => readonly RouteCatalogueEntry[];
  timers?: Timers;
  now?: () => number;
}

export interface ChalkReceived {
  memberId: string;
  name: string;
  added: ChalkMessage[];
}

export interface ChalkDelivered {
  memberId: string;
  name: string;
  ids: string[];
}

export interface ChalkCatalogue {
  memberId: string;
  name: string;
  routes: RouteCatalogueEntry[];
}

interface ChalkEvents {
  received: ChalkReceived;
  delivered: ChalkDelivered;
  catalogue: ChalkCatalogue;
}

interface PeerSync {
  peer: ChalkPeer;
  inBucket: TokenBucket;
  outBucket: TokenBucket;
  queue: string[];
  sumAt: number;
  sumDigest: string;
  idsAt: number[];
  chunks: Map<number, { ids: Set<string>; next: number }>;
  catalogueKey: string;
  catalogueAt: number;
  pushedAt: number;
  confirmed: Set<string>;
}

export class ChalkSync {
  readonly role: 'member' | 'outbox';
  readonly #link: ChalkLink;
  readonly #store: ChalkSyncStore;
  readonly #catalogue: (() => readonly RouteCatalogueEntry[]) | null;
  readonly #timers: Timers;
  readonly #now: () => number;
  readonly #events = new Events<ChalkEvents>();
  readonly #peers = new Map<string, PeerSync>();
  #digest = { revision: -1, at: 0, value: '', count: 0, known: new Set<string>() };
  #interval: unknown;
  #off: Unsubscribe[];
  #closed = false;
  /** Counters for tests and the diagnostic log. */
  readonly stats = { sent: 0, received: 0, dropped: 0 };

  constructor(options: ChalkSyncOptions) {
    this.role = options.role;
    this.#link = options.link;
    this.#store = options.store;
    this.#catalogue = options.catalogue ?? null;
    this.#timers = options.timers ?? defaultTimers;
    this.#now = options.now ?? Date.now;
    this.#off = [
      this.#link.onMessage((peerId, raw) => this.#onMessage(peerId, raw)),
      this.#link.onPeers(() => this.#syncPeers()),
    ];
    this.#interval = this.#timers.setInterval(() => this.tick(), TICK_MS);
    this.#syncPeers();
  }

  onReceived(listener: (r: ChalkReceived) => void): Unsubscribe {
    return this.#events.on('received', listener);
  }

  onDelivered(listener: (d: ChalkDelivered) => void): Unsubscribe {
    return this.#events.on('delivered', listener);
  }

  onCatalogue(listener: (c: ChalkCatalogue) => void): Unsubscribe {
    return this.#events.on('catalogue', listener);
  }

  /** Something local changed (a message written, the catalogue): go out soon, not in 20 s. */
  poke(): void {
    if (this.#closed) return;
    for (const p of this.#peers.values()) {
      p.pushedAt = -Infinity;
      if (p.peer.phone) p.catalogueAt = -Infinity;
    }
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

  /** Runs every 250 ms (exposed for tests): summaries, outbox offers, the catalogue, the queues. */
  tick(): void {
    if (this.#closed) return;
    this.#syncPeers();
    const now = this.#now();
    for (const p of this.#peers.values()) {
      if (this.role === 'member') {
        if (p.peer.phone) this.#offerCatalogue(p, now);
        else this.#offerSum(p, now);
      } else if (!p.peer.phone) this.#offerOutbox(p, now);
      this.#drain(p, now);
    }
  }

  // ── peers ──

  #syncPeers(): void {
    if (this.#closed) return;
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
        inBucket: new TokenBucket(IN_BURST, IN_REFILL_MS),
        outBucket: new TokenBucket(OUT_BURST, OUT_REFILL_MS),
        queue: [],
        sumAt: -Infinity,
        sumDigest: '',
        idsAt: new Array<number>(CHALK_BUCKETS).fill(-Infinity),
        chunks: new Map(),
        catalogueKey: '',
        catalogueAt: -Infinity,
        pushedAt: -Infinity,
        confirmed: new Set(),
      });
    }
    for (const id of [...this.#peers.keys()]) if (!seen.has(id)) this.#peers.delete(id);
  }

  #enqueue(p: PeerSync, raw: string): void {
    if (p.queue.length >= MAX_QUEUE) {
      this.stats.dropped++;
      return;
    }
    p.queue.push(raw);
  }

  #drain(p: PeerSync, now: number): void {
    while (p.queue.length > 0 && p.outBucket.take(now)) {
      const raw = p.queue.shift()!;
      if (this.#link.send(p.peer.peerId, raw)) this.stats.sent++;
      else {
        // Not connected right now: the next summary or offer tries again.
        p.queue = [];
        return;
      }
    }
  }

  // ── apps: digests and reconciliation ──

  #digestNow(now: number): { value: string; count: number; known: Set<string> } {
    const d = this.#digest;
    // Expiry moves without a revision change: recompute at least once a minute.
    if (d.revision !== this.#store.revision || now - d.at > 60_000) {
      const ids = this.#store.knownIds(now);
      this.#digest = {
        revision: this.#store.revision,
        at: now,
        value: chalkDigest(ids),
        count: ids.length,
        known: new Set(ids),
      };
    }
    return this.#digest;
  }

  #offerSum(p: PeerSync, now: number): void {
    const d = this.#digestNow(now);
    const changed = d.value !== p.sumDigest;
    const due =
      now - p.sumAt >= CHALK_SUM_EVERY_MS || (changed && now - p.sumAt >= SUM_AFTER_CHANGE_MS);
    if (!due) return;
    p.sumAt = now;
    p.sumDigest = d.value;
    this.#enqueue(
      p,
      JSON.stringify({ v: CHALK_WIRE_VERSION, t: 'chalk-sum', d: d.value, n: d.count }),
    );
  }

  #sendIds(p: PeerSync, bucket: number, now: number): void {
    if (now - p.idsAt[bucket]! < IDS_GAP_MS) return;
    p.idsAt[bucket] = now;
    const ids = [...this.#digestNow(now).known].filter((id) => chalkBucket(id) === bucket).sort();
    const chunks = Math.max(1, Math.min(MAX_CHUNKS, Math.ceil(ids.length / MAX_IDS_PER_CHUNK)));
    for (let i = 0; i < chunks; i++) {
      this.#enqueue(
        p,
        JSON.stringify({
          v: CHALK_WIRE_VERSION,
          t: 'chalk-ids',
          b: bucket,
          i,
          last: i === chunks - 1,
          ids: ids.slice(i * MAX_IDS_PER_CHUNK, (i + 1) * MAX_IDS_PER_CHUNK),
        }),
      );
    }
  }

  #onSum(p: PeerSync, d: string, now: number): void {
    const mine = this.#digestNow(now).value;
    for (const b of differingBuckets(mine, d)) this.#sendIds(p, b, now);
  }

  #onIds(p: PeerSync, w: Extract<ChalkWire, { t: 'chalk-ids' }>, now: number): void {
    let acc = p.chunks.get(w.b);
    if (w.i === 0 || !acc) acc = { ids: new Set(), next: 0 };
    if (w.i !== acc.next) {
      p.chunks.delete(w.b);
      return;
    }
    for (const id of w.ids) acc.ids.add(id);
    acc.next++;
    p.chunks.set(w.b, acc);
    if (!w.last) return;
    p.chunks.delete(w.b);
    const theirs = acc.ids;
    const missing = this.#store
      .relayable(now)
      .filter((m) => chalkBucket(m.id) === w.b && !theirs.has(m.id));
    for (const raw of chalkBatches(missing)) this.#enqueue(p, raw);
    // They hold something we do not: tell them what we have, so they send it.
    const known = this.#digestNow(now).known;
    if ([...theirs].some((id) => !known.has(id))) this.#sendIds(p, w.b, now);
  }

  // ── apps: the catalogue for phones ──

  #offerCatalogue(p: PeerSync, now: number): void {
    if (!this.#catalogue) return;
    const routes = this.#catalogue();
    const key = routes.map((r) => `${r.id}:${r.name}:${r.lengthM}`).join('|');
    if (key === p.catalogueKey && now - p.catalogueAt < CATALOGUE_EVERY_MS) return;
    p.catalogueKey = key;
    p.catalogueAt = now;
    for (const raw of catalogueMessages(routes)) this.#enqueue(p, raw);
  }

  // ── phones: the outbox ──

  #offerOutbox(p: PeerSync, now: number): void {
    if (now - p.pushedAt < CHALK_OUTBOX_RETRY_MS) return;
    const member = p.peer.memberId;
    const pending = this.#store
      .relayable(now)
      .filter(
        (m) => !p.confirmed.has(m.id) && !(this.#store.confirmedBy?.(m.id) ?? []).includes(member),
      );
    if (pending.length === 0) return;
    p.pushedAt = now;
    for (const raw of chalkBatches(pending)) this.#enqueue(p, raw);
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
    if (!p.inBucket.take(now)) {
      this.stats.dropped++;
      return;
    }
    const w = decodeChalkWire(raw);
    if (!w) return;
    this.stats.received++;
    switch (w.t) {
      case 'chalk-sum':
        if (this.role === 'member' && !p.peer.phone) this.#onSum(p, w.d, now);
        return;
      case 'chalk-ids':
        if (this.role === 'member' && !p.peer.phone) this.#onIds(p, w, now);
        return;
      case 'chalk': {
        if (this.role !== 'member') return;
        const added: ChalkMessage[] = [];
        const have: string[] = [];
        for (const rec of w.m) {
          const result = this.#store.accept(rec, now);
          const id = (rec as { id?: unknown } | null)?.id;
          if (result === 'refused' || typeof id !== 'string') continue;
          have.push(id);
          if (result === 'added') {
            const m = this.#store.relayable(now).find((x) => x.id === id);
            if (m) added.push(m);
          }
        }
        if (have.length > 0) {
          for (let i = 0; i < have.length; i += MAX_ACK_IDS) {
            this.#enqueue(
              p,
              JSON.stringify({
                v: CHALK_WIRE_VERSION,
                t: 'chalk-ack',
                ids: have.slice(i, i + MAX_ACK_IDS),
              }),
            );
          }
          this.#drain(p, now);
        }
        if (added.length > 0) {
          this.#events.emit('received', { memberId: p.peer.memberId, name: p.peer.name, added });
        }
        return;
      }
      case 'chalk-ack':
        for (const id of w.ids) p.confirmed.add(id);
        this.#events.emit('delivered', {
          memberId: p.peer.memberId,
          name: p.peer.name,
          ids: w.ids,
        });
        return;
      case 'routes':
        if (this.role !== 'outbox' || p.peer.phone) return;
        this.#events.emit('catalogue', {
          memberId: p.peer.memberId,
          name: p.peer.name,
          routes: w.r,
        });
        return;
    }
  }
}
