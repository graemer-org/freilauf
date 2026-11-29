/**
 * The smallest Nostr client the public "Riding now" board needs (ADR 0016, docs/p2p.md
 * "Riding now"): NIP-01 events — serialisation, id, BIP-340 Schnorr signatures over secp256k1 —
 * and a pool of relay WebSockets speaking `EVENT` / `REQ` / `EOSE` / `CLOSE` (plus `OK`,
 * `NOTICE`, `CLOSED` from the relay).
 *
 * The curve arithmetic is `@noble/secp256k1` (MIT, ~5 KB gzipped, no dependencies) — the very
 * library the relay library (Trystero's Nostr strategy) already ships, so it adds no new code to
 * the dependency tree. SHA-256 is the platform's Web Crypto (`crypto.subtle`, browsers and
 * Node ≥ 22), reached through `globalThis` because this package is type-checked without DOM.
 *
 * Everything a relay sends is untrusted: frames are size-capped and rate-capped per relay,
 * events are checked for shape before their signature is verified (verification is the costly
 * part), duplicates across relays are dropped by event id, and nothing is delivered unverified.
 */
import { schnorr } from '@noble/secp256k1';
import { TokenBucket } from './cheers';
import { defaultTimers, Events, randomBytes, type Timers, type Unsubscribe } from './runtime';
import {
  defaultWebSocketFactory,
  type WebSocketFactory,
  type WebSocketLike,
} from './signalling/websocket';

// ─────────────────────────── events (NIP-01) ───────────────────────────

export interface NostrEvent {
  /** 32-byte lowercase hex: SHA-256 of the serialised event. */
  id: string;
  /** 32-byte lowercase hex: the x-only public key (BIP-340). */
  pubkey: string;
  /** Unix time, seconds. */
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  /** 64-byte lowercase hex: BIP-340 signature of the id. */
  sig: string;
}

export type EventTemplate = Pick<NostrEvent, 'kind' | 'created_at' | 'tags' | 'content'>;

/** A key pair for signing (a fresh one per ride; nothing persists it). */
export interface NostrKey {
  secretKey: Uint8Array;
  /** x-only public key, lowercase hex. */
  pubkey: string;
}

/** Hard bounds for any event we accept from a relay (ours are far smaller). */
export const MAX_EVENT_CONTENT = 2048;
const MAX_TAGS = 16;
const MAX_TAG_ITEMS = 4;
const MAX_TAG_ITEM = 128;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

interface SubtleLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
}

function subtle(): SubtleLike {
  const s = (globalThis as unknown as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!s) throw new Error('Web Crypto is not available.');
  return s;
}

function utf8(text: string): Uint8Array {
  const Encoder = (
    globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }
  ).TextEncoder;
  return new Encoder().encode(text);
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('Not hex.');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', data));
}

/**
 * NIP-01 serialisation: `[0, pubkey, created_at, kind, tags, content]` as JSON without
 * whitespace. `JSON.stringify` escapes exactly what NIP-01 asks for in the strings we produce
 * (quotes, backslashes, control characters); our contents never carry other control characters.
 */
export function serializeEvent(pubkey: string, t: EventTemplate): string {
  return JSON.stringify([0, pubkey, t.created_at, t.kind, t.tags, t.content]);
}

export async function eventId(pubkey: string, t: EventTemplate): Promise<string> {
  return toHex(await sha256(utf8(serializeEvent(pubkey, t))));
}

/** A fresh random key pair (BIP-340: the public key is the x coordinate only). */
export function generateNostrKey(): NostrKey {
  for (;;) {
    const secretKey = randomBytes(32);
    try {
      return { secretKey, pubkey: toHex(schnorr.getPublicKey(secretKey)) };
    } catch {
      // 0 or ≥ n (probability ~2⁻¹²⁸): draw again
    }
  }
}

/** The key for a known secret (tests, BIP-340 vectors). */
export function nostrKeyFrom(secretKey: Uint8Array): NostrKey {
  return { secretKey, pubkey: toHex(schnorr.getPublicKey(secretKey)) };
}

/** Signs a template: id = SHA-256 of the serialisation, sig = BIP-340 Schnorr over the id. */
export async function signEvent(t: EventTemplate, key: NostrKey): Promise<NostrEvent> {
  const id = await eventId(key.pubkey, t);
  const sig = await schnorr.signAsync(fromHex(id), key.secretKey, randomBytes(32));
  return {
    id,
    pubkey: key.pubkey,
    created_at: t.created_at,
    kind: t.kind,
    tags: t.tags.map((tag) => [...tag]),
    content: t.content,
    sig: toHex(sig),
  };
}

/** Structure only (cheap): field types, hex lengths and size bounds. */
export function isNostrEventShape(value: unknown): value is NostrEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  if (typeof e['id'] !== 'string' || !HEX64.test(e['id'])) return false;
  if (typeof e['pubkey'] !== 'string' || !HEX64.test(e['pubkey'])) return false;
  if (typeof e['sig'] !== 'string' || !HEX128.test(e['sig'])) return false;
  const at = e['created_at'];
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at > 2 ** 40) return false;
  const kind = e['kind'];
  if (typeof kind !== 'number' || !Number.isInteger(kind) || kind < 0 || kind > 65535) return false;
  if (typeof e['content'] !== 'string' || e['content'].length > MAX_EVENT_CONTENT) return false;
  const tags = e['tags'];
  if (!Array.isArray(tags) || tags.length > MAX_TAGS) return false;
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > MAX_TAG_ITEMS) return false;
    for (const item of tag) {
      if (typeof item !== 'string' || item.length > MAX_TAG_ITEM) return false;
    }
  }
  return true;
}

/** Full check: shape, the id matches the content, and the signature is valid for the pubkey. */
export async function verifyEvent(value: unknown): Promise<boolean> {
  if (!isNostrEventShape(value)) return false;
  try {
    const id = await eventId(value.pubkey, value);
    if (id !== value.id) return false;
    return await schnorr.verifyAsync(fromHex(value.sig), fromHex(id), fromHex(value.pubkey));
  } catch {
    return false;
  }
}

/** The first value of a tag (`["d", "…"]` → "…"), or null. */
export function tagValue(ev: Pick<NostrEvent, 'tags'>, name: string): string | null {
  const tag = ev.tags.find((t) => t[0] === name);
  return tag && typeof tag[1] === 'string' ? tag[1] : null;
}

// ─────────────────────────── filters (REQ) ───────────────────────────

export interface NostrFilter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  /** Tag filters: `#t`, `#p`, `#d`, … */
  [tag: `#${string}`]: string[] | undefined;
}

// ─────────────────────────── the relay pool ───────────────────────────

export interface NostrPoolOptions {
  urls: readonly string[];
  createWebSocket?: WebSocketFactory;
  timers?: Timers;
  /** 0..1 for backoff jitter (default Math.random). */
  random?: () => number;
  /** Largest frame accepted from a relay (bytes of text); larger ones are dropped. */
  maxFrameBytes?: number;
  /** Frames per second accepted from one relay on average (bursts of twice that). */
  maxFramesPerSecond?: number;
  /** First reconnect delay (doubles, ±25 % jitter, up to `maxReconnectMs`). */
  reconnectMs?: number;
  maxReconnectMs?: number;
}

export interface NostrPoolLog {
  level: 'info' | 'warn';
  message: string;
  data?: Record<string, string | number | boolean | null>;
}

interface PoolEvents {
  state: { open: number };
  log: NostrPoolLog;
}

export interface NostrSubscription {
  /** A function is called again for every (re)connect, e.g. for a fresh `since`. */
  filters: NostrFilter[] | (() => NostrFilter[]);
  /**
   * Cheap gate before the signature is checked (e.g. schema validation); the event is dropped
   * when it returns false.
   */
  accept?: (ev: NostrEvent) => boolean;
  onEvent: (ev: NostrEvent, relay: string) => void;
}

interface RelayConn {
  url: string;
  socket: WebSocketLike | null;
  open: boolean;
  attempts: number;
  retry: unknown;
  bucket: TokenBucket;
  dropped: number;
  rejected: number;
}

const OPEN = 1;
const DEFAULT_MAX_FRAME = 8 * 1024;
const DEFAULT_RATE = 20;
const SEEN_MAX = 2048;
/** Most signature checks waiting at once (beyond: dropped, as a relay flood would be). */
const MAX_PENDING_VERIFY = 64;

/**
 * A set of relay connections that publish to all of them and subscribe on all of them.
 * Reconnects each relay on its own with backoff; subscriptions and retained events (the latest
 * heartbeat) are sent again on every (re)connect.
 */
export class NostrPool {
  readonly urls: readonly string[];
  readonly #opts: NostrPoolOptions;
  readonly #timers: Timers;
  readonly #events = new Events<PoolEvents>();
  readonly #relays: RelayConn[];
  readonly #subs = new Map<string, NostrSubscription>();
  readonly #retained = new Map<string, NostrEvent>();
  readonly #seen = new Set<string>();
  readonly #verifying = new Set<string>();
  #nextSub = 1;
  #closed = false;

  constructor(options: NostrPoolOptions) {
    this.#opts = options;
    this.#timers = options.timers ?? defaultTimers;
    const urls = [...new Set(options.urls.filter((u) => /^wss?:\/\/[^\s/?#]+/i.test(u)))];
    this.urls = urls;
    const rate = options.maxFramesPerSecond ?? DEFAULT_RATE;
    this.#relays = urls.map((url) => ({
      url,
      socket: null,
      open: false,
      attempts: 0,
      retry: null,
      bucket: new TokenBucket(rate * 2, 1000 / rate),
      dropped: 0,
      rejected: 0,
    }));
    for (const r of this.#relays) this.#connect(r);
  }

  /** Relays open right now. */
  get openCount(): number {
    return this.#relays.filter((r) => r.open).length;
  }

  get closed(): boolean {
    return this.#closed;
  }

  on<K extends keyof PoolEvents>(event: K, fn: (v: PoolEvents[K]) => void): Unsubscribe {
    return this.#events.on(event, fn);
  }

  /**
   * Sends an event to every open relay. With `retainAs`, it is also kept (replacing an earlier
   * one under the same name) and sent to every relay that connects later — the current
   * heartbeat, so a relay that was down still learns it. Returns the relays it went to now.
   */
  publish(ev: NostrEvent, retainAs?: string): number {
    if (this.#closed) return 0;
    if (retainAs) this.#retained.set(retainAs, ev);
    const frame = JSON.stringify(['EVENT', ev]);
    let n = 0;
    for (const r of this.#relays) if (this.#send(r, frame)) n++;
    return n;
  }

  /** Forgets a retained event (it is not re-sent on reconnects any more). */
  release(retainAs: string): void {
    this.#retained.delete(retainAs);
  }

  subscribe(sub: NostrSubscription): Unsubscribe {
    if (this.#closed) return () => {};
    const id = `fl${(this.#nextSub++).toString(36)}`;
    this.#subs.set(id, sub);
    const frame = reqFrame(id, sub);
    for (const r of this.#relays) this.#send(r, frame);
    return () => {
      if (!this.#subs.delete(id)) return;
      const close = JSON.stringify(['CLOSE', id]);
      for (const r of this.#relays) this.#send(r, close);
    };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const r of this.#relays) {
      if (r.retry !== null) this.#timers.clearTimeout(r.retry);
      r.retry = null;
      const s = r.socket;
      r.socket = null;
      r.open = false;
      if (s) {
        s.onopen = s.onmessage = s.onerror = s.onclose = null;
        try {
          s.close(1000, 'bye');
        } catch {
          // already closed
        }
      }
    }
    this.#subs.clear();
    this.#retained.clear();
    this.#events.clear();
  }

  // ---- internals -----------------------------------------------------------------------------

  #send(r: RelayConn, frame: string): boolean {
    const s = r.socket;
    if (!r.open || !s || s.readyState !== OPEN) return false;
    try {
      s.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  #connect(r: RelayConn): void {
    if (this.#closed) return;
    let socket: WebSocketLike;
    try {
      socket = (this.#opts.createWebSocket ?? defaultWebSocketFactory)(r.url);
    } catch (err) {
      this.#log('warn', 'relay socket could not be created', {
        relay: host(r.url),
        error: String(err),
      });
      this.#scheduleReconnect(r);
      return;
    }
    r.socket = socket;
    socket.onopen = () => {
      if (r.socket !== socket || this.#closed) return;
      r.open = true;
      r.attempts = 0;
      this.#log('info', 'relay open', { relay: host(r.url) });
      for (const [id, sub] of this.#subs) this.#send(r, reqFrame(id, sub));
      for (const ev of this.#retained.values()) this.#send(r, JSON.stringify(['EVENT', ev]));
      this.#events.emit('state', { open: this.openCount });
    };
    socket.onmessage = (e) => {
      if (r.socket !== socket || this.#closed) return;
      this.#onFrame(r, e.data);
    };
    socket.onerror = () => {
      // onclose follows
    };
    socket.onclose = () => {
      if (r.socket !== socket || this.#closed) return;
      const was = r.open;
      r.open = false;
      r.socket = null;
      if (was) this.#events.emit('state', { open: this.openCount });
      this.#scheduleReconnect(r);
    };
  }

  #scheduleReconnect(r: RelayConn): void {
    if (this.#closed || r.retry !== null) return;
    const base = this.#opts.reconnectMs ?? 2_000;
    const max = this.#opts.maxReconnectMs ?? 300_000;
    const jitter = 0.75 + 0.5 * (this.#opts.random ?? Math.random)();
    const delay = Math.min(max, base * 2 ** Math.min(r.attempts, 16)) * jitter;
    r.attempts += 1;
    r.retry = this.#timers.setTimeout(() => {
      r.retry = null;
      this.#connect(r);
    }, delay);
  }

  #onFrame(r: RelayConn, data: unknown): void {
    if (typeof data !== 'string') return;
    // A misbehaving relay can only waste its own share: frames beyond the rate are dropped.
    if (!r.bucket.take(Date.now())) {
      r.dropped += 1;
      if (r.dropped === 1 || r.dropped % 500 === 0) {
        this.#log('warn', 'relay sends too fast; dropping', {
          relay: host(r.url),
          dropped: r.dropped,
        });
      }
      return;
    }
    if (data.length > (this.#opts.maxFrameBytes ?? DEFAULT_MAX_FRAME)) return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!Array.isArray(msg) || typeof msg[0] !== 'string') return;
    switch (msg[0]) {
      case 'EVENT': {
        const sub = typeof msg[1] === 'string' ? this.#subs.get(msg[1]) : undefined;
        const ev: unknown = msg[2];
        if (!sub || !isNostrEventShape(ev)) return;
        // The same event from another relay (verified already, or being verified).
        if (this.#seen.has(ev.id) || this.#verifying.has(ev.id)) return;
        // A relay may not send what we did not ask for (times are the caller's to check).
        if (!matchesAny(ev, filtersOf(sub), false)) return;
        if (sub.accept && !sub.accept(ev)) return;
        if (this.#verifying.size >= MAX_PENDING_VERIFY) return;
        this.#verifying.add(ev.id);
        void verifyEvent(ev).then((ok) => {
          this.#verifying.delete(ev.id);
          if (!ok || this.#closed || this.#seen.has(ev.id)) return;
          this.#remember(ev.id);
          // The subscription may have ended while we verified.
          if ([...this.#subs.values()].includes(sub)) sub.onEvent(ev, r.url);
        });
        return;
      }
      case 'OK':
        if (msg[2] === false) {
          r.rejected += 1;
          if (r.rejected <= 3) {
            this.#log('warn', 'relay rejected an event', {
              relay: host(r.url),
              reason: typeof msg[3] === 'string' ? msg[3].slice(0, 120) : null,
            });
          }
        }
        return;
      case 'CLOSED':
        this.#log('warn', 'relay closed a subscription', {
          relay: host(r.url),
          reason: typeof msg[2] === 'string' ? msg[2].slice(0, 120) : null,
        });
        return;
      case 'NOTICE':
      case 'EOSE':
      default:
        return;
    }
  }

  #remember(id: string): void {
    this.#seen.add(id);
    if (this.#seen.size > SEEN_MAX) {
      const first = this.#seen.values().next().value;
      if (first !== undefined) this.#seen.delete(first);
    }
  }

  #log(level: NostrPoolLog['level'], message: string, data?: NostrPoolLog['data']): void {
    this.#events.emit('log', data ? { level, message, data } : { level, message });
  }
}

function filtersOf(sub: NostrSubscription): NostrFilter[] {
  return typeof sub.filters === 'function' ? sub.filters() : sub.filters;
}

function reqFrame(id: string, sub: NostrSubscription): string {
  return JSON.stringify(['REQ', id, ...filtersOf(sub)]);
}

/**
 * NIP-01 filter matching (what we need of it: ids, authors, kinds, since, until, #tags).
 * `times: false` ignores since/until.
 */
export function matchesFilter(ev: NostrEvent, f: NostrFilter, times = true): boolean {
  if (f.ids && !f.ids.includes(ev.id)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (times && f.since !== undefined && ev.created_at < f.since) return false;
  if (times && f.until !== undefined && ev.created_at > f.until) return false;
  for (const [key, values] of Object.entries(f)) {
    if (!key.startsWith('#') || !Array.isArray(values)) continue;
    const name = key.slice(1);
    if (!ev.tags.some((t) => t[0] === name && typeof t[1] === 'string' && values.includes(t[1])))
      return false;
  }
  return true;
}

export function matchesAny(ev: NostrEvent, filters: readonly NostrFilter[], times = true): boolean {
  return filters.some((f) => matchesFilter(ev, f, times));
}

function host(url: string): string {
  return /^wss?:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase() ?? url;
}
