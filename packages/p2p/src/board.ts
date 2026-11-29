/**
 * The public, anonymous "Riding now" board (ADR 0016, docs/companion.md "Riding now",
 * docs/p2p.md "Riding now"): who is riding Freilauf right now, anywhere — without a backend and
 * without a WebRTC mesh. Riders who opt in publish a small, short-lived Nostr event to the public
 * relays every minute; anyone (the app, the browser version, the companion page) subscribes and
 * lists them. Viewers may send text-free cheers back.
 *
 * Wire format (all JSON is NIP-01 event `content`; see docs/p2p.md for the full description):
 *
 *   ride heartbeat  kind 30078 (NIP-78 application data, addressable)
 *                   tags [["d",<ride id>],["t","freilauf-riding-v1"],["expiration",<now+150>]]
 *                   content {"v":1,"el":1830,"mode":"route","km":12.4,"up":340,
 *                            "name":"Kai","loc":[47.5,11],"cheers":1}
 *                   ended: {"v":1,"end":1} (same address, expires after 60 s)
 *   cheer           kind 21078 (ephemeral: relays forward it, never store it)
 *                   tags [["p",<ride pubkey>],["t","freilauf-cheer-v1"]]
 *                   content {"v":1,"kind":"clap"}
 *
 * Identity: a fresh random key per ride signs its heartbeats (the pubkey *is* the ride on the
 * board), and a fresh key per viewing session signs cheers. Nothing links two rides, a ride to a
 * circle, or a cheer to a person.
 *
 * Nothing here can be verified to come from a real Freilauf rider — there is no server to vouch
 * for anyone. Readers therefore treat every event as untrusted: strict schema, sanity bounds,
 * timestamps near now, one entry per key, a cap on entries, and display-only use.
 */
import {
  CHEER_KINDS,
  isCheerKind,
  TokenBucket,
  type CheerKind,
  type CheerSendResult,
} from './cheers';
import {
  generateNostrKey,
  signEvent,
  tagValue,
  type NostrEvent,
  type NostrFilter,
  type NostrKey,
  type NostrSubscription,
} from './nostr';
import { RIDE_MODES, type PresenceRideMode } from './presence';
import {
  defaultTimers,
  Events,
  randomBytes,
  reportError,
  type Timers,
  type Unsubscribe,
} from './runtime';

export const BOARD_VERSION = 1;
/** NIP-78 "application-specific data": addressable, so a relay keeps only the latest per ride. */
export const BOARD_KIND = 30078;
/** Ephemeral range (20000–29999): relays pass cheers on and do not store them. */
export const BOARD_CHEER_KIND = 21078;
export const BOARD_TAG = 'freilauf-riding-v1';
export const BOARD_CHEER_TAG = 'freilauf-cheer-v1';

/** A rider repeats the heartbeat this often while riding. */
export const BOARD_HEARTBEAT_MS = 60_000;
/** A reader drops an entry this long after its last heartbeat. */
export const BOARD_EXPIRE_MS = 150_000;
/** NIP-40 `expiration` of a heartbeat (seconds after created_at), and of the "ended" event. */
export const BOARD_EVENT_TTL_S = 150;
export const BOARD_END_TTL_S = 60;
/** Events dated further in the future than this are dropped (clock skew allowance). */
export const BOARD_MAX_FUTURE_S = 60;
/** Rides longer than this are not shown (and not announced). */
export const BOARD_MAX_ELAPSED_S = 12 * 3600;
/** Most entries a reader keeps. */
export const MAX_BOARD_ENTRIES = 300;
export const BOARD_PSEUDONYM_MAX = 20;
/** Coarse location grid (degrees): ≈ 55 km north–south. */
export const BOARD_GRID_DEG = 0.5;
const MAX_CONTENT = 400;
const RIDE_ID = /^[0-9a-f]{16}$/;
/** Highest plausible average speed (km/h) and climbing rate (m/s) for the sanity bounds. */
const MAX_AVG_KMH = 100;
const MAX_CLIMB_MPS = 1;
/** Cheer limits at the rider: per sender, and for all senders together. */
export const PUBLIC_CHEER_SENDER_BURST = 3;
export const PUBLIC_CHEER_SENDER_REFILL_MS = 5_000;
export const PUBLIC_CHEER_GLOBAL_BURST = 6;
export const PUBLIC_CHEER_GLOBAL_REFILL_MS = 5_000;
const MAX_CHEER_SENDERS = 256;
const CHEER_MAX_AGE_S = 60;

// ─────────────────────────── values ───────────────────────────

/**
 * A pseudonym as shown on the board: one line, ≤ 20 characters, no control or invisible
 * formatting characters, and nothing that looks like an address (URL, e-mail, domain) — those
 * make the whole pseudonym go (null → "A rider"), so the board cannot carry links.
 */
export function sanitizePseudonym(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  let s = raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, ' ');
  s = s.replace(/\s+/gu, ' ').trim();
  s = [...s].slice(0, BOARD_PSEUDONYM_MAX).join('').trim();
  if (s === '') return null;
  if (/:\/\/|www\.|[@/\\]|https?:/iu.test(s)) return null;
  // "name.tld" (a dot right before two letters): a domain. "St. Moritz" (a space) is fine.
  if (/[\p{L}\p{N}]\s?[.。．]\p{L}{2,}/u.test(s)) return null;
  return s;
}

/** A position rounded to the board's 0.5° grid, or null for anything unusable. */
export function gridLocation(lat: number, lon: number): [number, number] | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const step = 1 / BOARD_GRID_DEG;
  const glat = Math.max(-90, Math.min(90, Math.round(lat * step) / step));
  let glon = Math.round(lon * step) / step;
  if (glon > 180) glon -= 360;
  if (glon <= -180) glon += 360;
  // −0 → 0 (one serialisation)
  return [glat === 0 ? 0 : glat, glon === 0 ? 0 : glon];
}

function onGrid(v: unknown, limit: number): v is number {
  return (
    typeof v === 'number' &&
    Number.isFinite(v) &&
    Math.abs(v) <= limit &&
    Number.isInteger(v / BOARD_GRID_DEG)
  );
}

/** What a rider's app knows about the ride (before rounding). */
export interface BoardStats {
  /** Riding time, seconds. */
  elapsedS: number;
  distanceM: number;
  /** Elevation gained so far, metres. */
  gainM: number;
  mode: PresenceRideMode;
  /** The optional pseudonym (sanitised again here). */
  name?: string | null;
  /** The route's start, for "show my area" (rounded here to the grid). */
  start?: { lat: number; lon: number } | null;
}

/** The content of a heartbeat, exactly as sent (rounded, sanitised). */
export interface BoardContent {
  v: 1;
  el: number;
  mode: PresenceRideMode;
  km: number;
  up: number;
  name?: string;
  loc?: [number, number];
  cheers?: 1;
}

export function boardContent(stats: BoardStats, publicCheers: boolean): BoardContent {
  const el = Math.max(0, Math.min(BOARD_MAX_ELAPSED_S, Math.floor(stats.elapsedS) || 0));
  const km = Math.max(0, Math.round((stats.distanceM || 0) / 100) / 10);
  const up = Math.max(0, Math.round((stats.gainM || 0) / 10) * 10);
  const out: BoardContent = {
    v: 1,
    el,
    mode: (RIDE_MODES as readonly string[]).includes(stats.mode) ? stats.mode : 'free',
    // Never more than the bounds readers apply (a spin-up glitch must not hide the ride).
    km: Math.min(km, maxKm(el)),
    up: Math.min(up, maxUp(el)),
  };
  const name = sanitizePseudonym(stats.name ?? '');
  if (name) out.name = name;
  const loc = stats.start ? gridLocation(stats.start.lat, stats.start.lon) : null;
  if (loc) out.loc = loc;
  if (publicCheers) out.cheers = 1;
  return out;
}

function maxKm(el: number): number {
  return Math.floor((1 + (el / 3600) * MAX_AVG_KMH) * 10) / 10;
}

function maxUp(el: number): number {
  return Math.floor((50 + el * MAX_CLIMB_MPS) / 10) * 10;
}

/** The unsigned heartbeat event (what the settings preview shows, minus id/pubkey/sig). */
export function boardTemplate(
  rideId: string,
  content: BoardContent,
  nowS: number,
): { kind: number; created_at: number; tags: string[][]; content: string } {
  return {
    kind: BOARD_KIND,
    created_at: nowS,
    tags: [
      ['d', rideId],
      ['t', BOARD_TAG],
      ['expiration', String(nowS + BOARD_EVENT_TTL_S)],
    ],
    content: JSON.stringify(content),
  };
}

function endTemplate(rideId: string, nowS: number) {
  return {
    kind: BOARD_KIND,
    created_at: nowS,
    tags: [
      ['d', rideId],
      ['t', BOARD_TAG],
      ['expiration', String(nowS + BOARD_END_TTL_S)],
    ],
    content: JSON.stringify({ v: 1, end: 1 }),
  };
}

export function cheerTemplate(ridePubkey: string, kind: CheerKind, nowS: number) {
  return {
    kind: BOARD_CHEER_KIND,
    created_at: nowS,
    tags: [
      ['p', ridePubkey],
      ['t', BOARD_CHEER_TAG],
    ],
    content: JSON.stringify({ v: 1, kind }),
  };
}

export function newRideId(random: (n: number) => Uint8Array = randomBytes): string {
  let out = '';
  for (const b of random(8)) out += b.toString(16).padStart(2, '0');
  return out;
}

// ─────────────────────────── reading (untrusted) ───────────────────────────

export type ParsedBoardEvent =
  | {
      type: 'ride';
      pubkey: string;
      rideId: string;
      createdAt: number;
      content: BoardContent;
    }
  | { type: 'ended'; pubkey: string; rideId: string; createdAt: number };

function plainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Validates a board event (structure and signature are the pool's job): kind, tags, a timestamp
 * near now, an unexpired `expiration`, and the content's schema and sanity bounds. Optional
 * fields that are malformed are dropped (no pseudonym, no location); anything else malformed
 * drops the event. Never throws.
 */
export function parseBoardEvent(ev: NostrEvent, nowS: number): ParsedBoardEvent | null {
  if (ev.kind !== BOARD_KIND) return null;
  if (!ev.tags.some((t) => t[0] === 't' && t[1] === BOARD_TAG)) return null;
  const rideId = tagValue(ev, 'd');
  if (!rideId || !RIDE_ID.test(rideId)) return null;
  if (ev.created_at > nowS + BOARD_MAX_FUTURE_S) return null;
  if (ev.created_at < nowS - BOARD_EXPIRE_MS / 1000) return null;
  const exp = tagValue(ev, 'expiration');
  if (exp !== null) {
    if (!/^\d{1,12}$/.test(exp)) return null;
    const at = Number(exp);
    if (at <= nowS || at > ev.created_at + 3600) return null;
  }
  if (ev.content.length > MAX_CONTENT) return null;
  let c: unknown;
  try {
    c = JSON.parse(ev.content);
  } catch {
    return null;
  }
  if (!plainObject(c) || c['v'] !== BOARD_VERSION) return null;
  if (c['end'] === 1) return { type: 'ended', pubkey: ev.pubkey, rideId, createdAt: ev.created_at };
  const { el, km, up, mode } = c;
  if (typeof el !== 'number' || !Number.isInteger(el) || el < 0 || el > BOARD_MAX_ELAPSED_S)
    return null;
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0 || km > maxKm(el)) return null;
  if (typeof up !== 'number' || !Number.isInteger(up) || up < 0 || up > maxUp(el)) return null;
  if (typeof mode !== 'string' || !(RIDE_MODES as readonly string[]).includes(mode)) return null;
  const content: BoardContent = {
    v: 1,
    el,
    mode: mode as PresenceRideMode,
    km: Math.round(km * 10) / 10,
    up,
  };
  if (c['name'] !== undefined) {
    const name = sanitizePseudonym(c['name']);
    if (name) content.name = name;
  }
  const loc = c['loc'];
  if (Array.isArray(loc) && loc.length === 2 && onGrid(loc[0], 90) && onGrid(loc[1], 180)) {
    content.loc = [loc[0], loc[1]];
  }
  if (c['cheers'] === 1) content.cheers = 1;
  return { type: 'ride', pubkey: ev.pubkey, rideId, createdAt: ev.created_at, content };
}

/** A cheer for `ownPubkey`, or null. Text-free: only the fixed cheer kinds pass. */
export function parseBoardCheer(ev: NostrEvent, ownPubkey: string, nowS: number): CheerKind | null {
  if (ev.kind !== BOARD_CHEER_KIND || ev.pubkey === ownPubkey) return null;
  if (!ev.tags.some((t) => t[0] === 't' && t[1] === BOARD_CHEER_TAG)) return null;
  const p = ev.tags.filter((t) => t[0] === 'p');
  if (p.length !== 1 || p[0]![1] !== ownPubkey) return null;
  if (ev.created_at > nowS + BOARD_MAX_FUTURE_S || ev.created_at < nowS - CHEER_MAX_AGE_S)
    return null;
  if (ev.content.length > 64) return null;
  let c: unknown;
  try {
    c = JSON.parse(ev.content);
  } catch {
    return null;
  }
  if (!plainObject(c) || c['v'] !== BOARD_VERSION || Object.keys(c).length !== 2) return null;
  return isCheerKind(c['kind']) ? c['kind'] : null;
}

/** The rider's limits on public cheers: per sender key and for all senders together. */
export class PublicCheerInbox {
  readonly #senders = new Map<string, TokenBucket>();
  readonly #global = new TokenBucket(PUBLIC_CHEER_GLOBAL_BURST, PUBLIC_CHEER_GLOBAL_REFILL_MS);

  accept(sender: string, now: number): boolean {
    let bucket = this.#senders.get(sender);
    if (!bucket) {
      if (this.#senders.size >= MAX_CHEER_SENDERS) {
        const oldest = this.#senders.keys().next().value;
        if (oldest !== undefined) this.#senders.delete(oldest);
      }
      bucket = new TokenBucket(PUBLIC_CHEER_SENDER_BURST, PUBLIC_CHEER_SENDER_REFILL_MS);
      this.#senders.set(sender, bucket);
    }
    // The sender's own limit first: a flooding key never eats the shared allowance.
    if (bucket.waitMs(now) > 0) return false;
    if (!this.#global.take(now)) return false;
    bucket.take(now);
    return true;
  }
}

// ─────────────────────────── the pool, as the board needs it ───────────────────────────

/** The part of `NostrPool` the board uses (tests inject their own). */
export interface BoardPool {
  readonly openCount: number;
  publish(ev: NostrEvent, retainAs?: string): number;
  release(retainAs: string): void;
  subscribe(sub: NostrSubscription): Unsubscribe;
  on?(event: 'state', fn: (v: { open: number }) => void): Unsubscribe;
  close(): void;
}

export interface BoardClock {
  now?: () => number;
  timers?: Timers;
}

// ─────────────────────────── the rider's side ───────────────────────────

export interface RideBroadcastOptions extends BoardClock {
  pool: BoardPool;
  /** Accept anonymous cheers (and announce `"cheers":1`). */
  publicCheers: boolean;
  /** Default: fresh. Tests pass fixed ones. */
  key?: NostrKey;
  rideId?: string;
  heartbeatMs?: number;
}

export interface PublicCheer {
  kind: CheerKind;
  /** Local clock, epoch ms. */
  at: number;
}

/**
 * One ride on the board: a fresh key, a heartbeat every minute while `update` is called, an
 * "ended" event on `end()`, and (optionally) the cheers addressed to this ride.
 */
export class RideBroadcaster {
  readonly key: NostrKey;
  readonly rideId: string;
  readonly #pool: BoardPool;
  readonly #now: () => number;
  readonly #timers: Timers;
  readonly #heartbeatMs: number;
  readonly #cheerListeners = new Events<{ cheer: PublicCheer; sent: BoardContent }>();
  readonly #inbox = new PublicCheerInbox();
  #stats: BoardStats | null = null;
  #publicCheers: boolean;
  #timer: unknown = null;
  #cheerSub: Unsubscribe | null = null;
  #ended = false;
  #sent = 0;
  #last: BoardContent | null = null;

  constructor(options: RideBroadcastOptions) {
    this.#pool = options.pool;
    this.#now = options.now ?? Date.now;
    this.#timers = options.timers ?? defaultTimers;
    this.#heartbeatMs = options.heartbeatMs ?? BOARD_HEARTBEAT_MS;
    this.key = options.key ?? generateNostrKey();
    this.rideId = options.rideId ?? newRideId();
    this.#publicCheers = options.publicCheers;
    if (this.#publicCheers) this.#subscribeCheers();
  }

  get pubkey(): string {
    return this.key.pubkey;
  }

  /** Heartbeats published so far. */
  get sent(): number {
    return this.#sent;
  }

  /** The content of the last heartbeat. */
  get last(): BoardContent | null {
    return this.#last;
  }

  get ended(): boolean {
    return this.#ended;
  }

  onCheer(fn: (c: PublicCheer) => void): Unsubscribe {
    return this.#cheerListeners.on('cheer', fn);
  }

  /** A heartbeat went out (to the relays that are open). */
  onSent(fn: (content: BoardContent) => void): Unsubscribe {
    return this.#cheerListeners.on('sent', fn);
  }

  /** The latest numbers; the first call publishes at once, then every heartbeat interval. */
  update(stats: BoardStats): void {
    if (this.#ended) return;
    const first = this.#stats === null;
    this.#stats = stats;
    if (stats.elapsedS > BOARD_MAX_ELAPSED_S) {
      void this.end();
      return;
    }
    if (first) {
      void this.#beat();
      this.#timer = this.#timers.setInterval(() => void this.#beat(), this.#heartbeatMs);
    }
  }

  setPublicCheers(on: boolean): void {
    if (this.#ended || on === this.#publicCheers) return;
    this.#publicCheers = on;
    if (on) this.#subscribeCheers();
    else {
      this.#cheerSub?.();
      this.#cheerSub = null;
    }
    if (this.#stats) void this.#beat();
  }

  /** Publishes "ended" (when anything was announced) and stops. */
  async end(): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    this.#stop();
    if (this.#sent === 0) return;
    try {
      const ev = await signEvent(endTemplate(this.rideId, this.#nowS()), this.key);
      this.#pool.publish(ev, `ride:${this.rideId}`);
    } catch (err) {
      reportError('board: could not sign the end of the ride', err);
    }
  }

  /** Stops without an "ended" event (the entry expires on readers). */
  close(): void {
    this.#ended = true;
    this.#stop();
    this.#pool.release(`ride:${this.rideId}`);
  }

  #stop(): void {
    if (this.#timer !== null) this.#timers.clearInterval(this.#timer);
    this.#timer = null;
    this.#cheerSub?.();
    this.#cheerSub = null;
    this.#cheerListeners.clear();
  }

  #nowS(): number {
    return Math.floor(this.#now() / 1000);
  }

  async #beat(): Promise<void> {
    const stats = this.#stats;
    if (!stats || this.#ended) return;
    const content = boardContent(stats, this.#publicCheers);
    try {
      const ev = await signEvent(boardTemplate(this.rideId, content, this.#nowS()), this.key);
      if (this.#ended) return;
      this.#pool.publish(ev, `ride:${this.rideId}`);
      this.#sent += 1;
      this.#last = content;
      this.#cheerListeners.emit('sent', content);
    } catch (err) {
      reportError('board: could not sign the heartbeat', err);
    }
  }

  #subscribeCheers(): void {
    const pubkey = this.key.pubkey;
    this.#cheerSub = this.#pool.subscribe({
      filters: () => [
        {
          kinds: [BOARD_CHEER_KIND],
          '#p': [pubkey],
          since: this.#nowS() - 10,
        },
      ],
      accept: (ev) => parseBoardCheer(ev, pubkey, this.#nowS()) !== null,
      onEvent: (ev) => {
        if (this.#ended || !this.#publicCheers) return;
        const kind = parseBoardCheer(ev, pubkey, this.#nowS());
        const now = this.#now();
        if (!kind || !this.#inbox.accept(ev.pubkey, now)) return;
        this.#cheerListeners.emit('cheer', { kind, at: now });
      },
    });
  }
}

// ─────────────────────────── the viewer's side ───────────────────────────

/** One ride on the board, as shown. */
export interface BoardEntry {
  /** The ride's public key (its identity on the board; also what a mute remembers). */
  id: string;
  rideId: string;
  /** The pseudonym, or null ("A rider"). */
  name: string | null;
  mode: PresenceRideMode;
  /** Riding time now (extrapolated from the last heartbeat), seconds. */
  elapsedS: number;
  km: number;
  up: number;
  loc: { lat: number; lon: number } | null;
  /** The rider accepts anonymous cheers. */
  cheers: boolean;
}

interface Tracked {
  rideId: string;
  content: BoardContent;
  createdAt: number;
  /** Local clock: when the heartbeat was made, as far as we can tell (≤ receipt). */
  beatAt: number;
}

export interface RidingBoardOptions extends BoardClock {
  pool: BoardPool;
  /** Ride keys this viewer muted (kept by the caller). */
  muted?: Iterable<string>;
  maxEntries?: number;
  /** The key cheers are signed with (default: fresh for this board). */
  key?: NostrKey;
}

/**
 * The board as one viewer sees it: subscribes to heartbeats on the pool, keeps one entry per
 * ride key (the newest heartbeat wins), drops entries 150 s after their last heartbeat or on
 * "ended", and sends anonymous cheers.
 */
export class RidingBoard {
  readonly #pool: BoardPool;
  readonly #now: () => number;
  readonly #timers: Timers;
  readonly #max: number;
  readonly #rides = new Map<string, Tracked>();
  readonly #ended = new Map<string, number>();
  readonly #muted: Set<string>;
  readonly #events = new Events<{ change: void }>();
  readonly #key: NostrKey;
  readonly #cheerBuckets = new Map<string, TokenBucket>();
  #sub: Unsubscribe | null;
  #sweep: unknown;
  #closed = false;
  #dropped = 0;

  constructor(options: RidingBoardOptions) {
    this.#pool = options.pool;
    this.#now = options.now ?? Date.now;
    this.#timers = options.timers ?? defaultTimers;
    this.#max = options.maxEntries ?? MAX_BOARD_ENTRIES;
    this.#muted = new Set(options.muted ?? []);
    this.#key = options.key ?? generateNostrKey();
    this.#sub = this.#pool.subscribe({
      filters: () => [
        {
          kinds: [BOARD_KIND],
          '#t': [BOARD_TAG],
          since: this.#nowS() - BOARD_EXPIRE_MS / 1000,
          limit: this.#max,
        } satisfies NostrFilter,
      ],
      accept: (ev) => parseBoardEvent(ev, this.#nowS()) !== null,
      onEvent: (ev) => this.#onEvent(ev),
    });
    this.#sweep = this.#timers.setInterval(() => this.#prune(true), 5_000);
  }

  get relaysOpen(): number {
    return this.#pool.openCount;
  }

  /** Heartbeats turned away because the board was full. */
  get dropped(): number {
    return this.#dropped;
  }

  onChange(fn: () => void): Unsubscribe {
    return this.#events.on('change', fn);
  }

  /** The rides now, longest-riding first (muted ones left out). */
  entries(): BoardEntry[] {
    this.#prune(false);
    const now = this.#now();
    const out: BoardEntry[] = [];
    for (const [id, t] of this.#rides) {
      if (this.#muted.has(id)) continue;
      const c = t.content;
      // Extrapolated a little (between heartbeats), never beyond one heartbeat and a half.
      const since = Math.max(0, Math.min(90, (now - t.beatAt) / 1000));
      out.push({
        id,
        rideId: t.rideId,
        name: c.name ?? null,
        mode: c.mode,
        elapsedS: Math.min(BOARD_MAX_ELAPSED_S, Math.floor(c.el + since)),
        km: c.km,
        up: c.up,
        loc: c.loc ? { lat: c.loc[0], lon: c.loc[1] } : null,
        cheers: c.cheers === 1,
      });
    }
    return out.sort((a, b) => b.elapsedS - a.elapsedS || a.id.localeCompare(b.id));
  }

  get count(): number {
    return this.entries().length;
  }

  mute(id: string): void {
    this.#muted.add(id);
    this.#events.emit('change', undefined);
  }

  unmute(id: string): void {
    if (this.#muted.delete(id)) this.#events.emit('change', undefined);
  }

  get muted(): string[] {
    return [...this.#muted];
  }

  /** Milliseconds until this viewer may cheer that ride again (0: now). */
  cheerWaitMs(id: string): number {
    return this.#cheerBuckets.get(id)?.waitMs(this.#now()) ?? 0;
  }

  /** Sends an anonymous cheer: bursts of 3, then one per 5 s per ride (as in rides). */
  cheer(id: string, kind: CheerKind): CheerSendResult {
    if (this.#closed) return { ok: false, reason: 'closed' };
    if (!(CHEER_KINDS as readonly string[]).includes(kind))
      return { ok: false, reason: 'invalid-kind' };
    const ride = this.#rides.get(id);
    if (!ride || ride.content.cheers !== 1) return { ok: false, reason: 'not-a-rider' };
    if (this.#pool.openCount === 0) return { ok: false, reason: 'not-connected' };
    let bucket = this.#cheerBuckets.get(id);
    if (!bucket) {
      bucket = new TokenBucket();
      this.#cheerBuckets.set(id, bucket);
    }
    const now = this.#now();
    if (!bucket.take(now))
      return { ok: false, reason: 'rate-limited', retryInMs: bucket.waitMs(now) };
    void signEvent(cheerTemplate(id, kind, this.#nowS()), this.#key).then(
      (ev) => this.#pool.publish(ev),
      (err: unknown) => reportError('board: could not sign a cheer', err),
    );
    return { ok: true };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#sub?.();
    this.#sub = null;
    if (this.#sweep !== null) this.#timers.clearInterval(this.#sweep);
    this.#sweep = null;
    this.#events.clear();
  }

  #nowS(): number {
    return Math.floor(this.#now() / 1000);
  }

  #onEvent(ev: NostrEvent): void {
    if (this.#closed) return;
    const nowS = this.#nowS();
    const p = parseBoardEvent(ev, nowS);
    if (!p) return;
    const known = this.#rides.get(p.pubkey);
    if (known && known.createdAt > p.createdAt) return; // an older one, from a slower relay
    if (p.type === 'ended') {
      this.#ended.set(p.pubkey, p.createdAt);
      if (this.#rides.delete(p.pubkey)) this.#events.emit('change', undefined);
      return;
    }
    const endedAt = this.#ended.get(p.pubkey);
    if (endedAt !== undefined && endedAt >= p.createdAt) return;
    if (!known) {
      this.#prune(false);
      if (this.#rides.size >= this.#max) {
        this.#dropped += 1;
        return;
      }
    }
    const age = Math.max(0, Math.min(BOARD_EXPIRE_MS / 1000, nowS - p.createdAt));
    this.#rides.set(p.pubkey, {
      rideId: p.rideId,
      content: p.content,
      createdAt: p.createdAt,
      beatAt: this.#now() - age * 1000,
    });
    this.#events.emit('change', undefined);
  }

  #prune(emit: boolean): void {
    const now = this.#now();
    let removed = false;
    for (const [id, t] of this.#rides) {
      if (now - t.beatAt > BOARD_EXPIRE_MS) {
        this.#rides.delete(id);
        removed = true;
      }
    }
    const nowS = this.#nowS();
    for (const [id, at] of this.#ended) if (nowS - at > 600) this.#ended.delete(id);
    if (this.#cheerBuckets.size > MAX_BOARD_ENTRIES * 2) {
      for (const id of this.#cheerBuckets.keys()) {
        if (!this.#rides.has(id)) this.#cheerBuckets.delete(id);
      }
    }
    if (removed && emit) this.#events.emit('change', undefined);
  }
}

/** "A rider" for entries without a pseudonym (or when pseudonyms are hidden). */
export function boardName(entry: Pick<BoardEntry, 'name'>, hideNames = false): string {
  return !hideNames && entry.name ? entry.name : 'A rider';
}
