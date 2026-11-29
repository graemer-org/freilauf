/**
 * "X is riding now" on friends' phones without a backend (ADR 0015, docs/companion.md): standard
 * Web Push (RFC 8030 / 8291 / 8292) with the rider's desktop app as the application server.
 *
 * This file holds what the app, the companion page and the desktop main process share, with no
 * dependency beyond the circle (it is imported by the main process as `@freilauf/p2p/push`):
 *
 * - the circle's **VAPID key pair**, derived from the circle secret (HKDF-SHA-256 → a P-256
 *   private scalar, retried while out of range), so every member computes the same keys without
 *   exchanging them; its public key is the companion's `applicationServerKey`;
 * - the **subscription record** a phone announces in the meeting point, its validation, and the
 *   bounded per-circle set (`PushSubscriptions`) every rider app keeps and reconciles;
 * - the **endpoint allowlist** (known push services only, so the app cannot be used to send
 *   requests anywhere else);
 * - the **payload** of a "riding" notification, its encoding (≤ 3000 bytes) and validation.
 *
 * Type-checked against the plain ES lib (no DOM, no Node); Web Crypto and URL are reached through
 * `globalThis` as in circle.ts.
 */
import { normaliseCircleSecret } from './circle';

// The main process imports only this file (`@freilauf/p2p/push`); it needs the secret check too.
export { isValidCircleSecret } from './circle';
import { sanitizeName } from './transport';

/** Capability announced in the presence record (`"push":1`). */
export const PUSH_PROTOCOL = 1;
/** Phones kept per circle (live subscriptions). */
export const MAX_PUSH_SUBSCRIPTIONS = 50;
/** Removal markers kept per circle (so a removal travels, and is not undone by an old copy). */
export const MAX_PUSH_TOMBSTONES = 100;
/** A subscription not refreshed by its phone for this long is dropped. */
export const PUSH_SUBSCRIPTION_EXPIRE_MS = 60 * 24 * 3600 * 1000;
/** A phone refreshes its record (new `updatedAt`) at most this often. */
export const PUSH_REFRESH_EVERY_MS = 24 * 3600 * 1000;
/** Records claiming to be from further in the future are refused. */
const MAX_FUTURE_MS = 24 * 3600 * 1000;
/** VAPID `sub`: a generic contact for the push services, with no personal data (RFC 8292 §2.1). */
export const PUSH_VAPID_SUBJECT = 'https://github.com/graemer-org/freilauf';
/** The push service drops an undelivered notification after this (RFC 8030 §5.2). */
export const PUSH_TTL_S = 20 * 60;
/** Plaintext limit (a record of 4096 bytes minus header, tag and padding delimiter, rounded). */
export const PUSH_MAX_PAYLOAD_BYTES = 3000;
/** One notification per circle at most this often. */
export const PUSH_MIN_GAP_MS = 30 * 60_000;
/** A ride is announced after this much riding (short test spins are not). */
export const PUSH_AFTER_RIDING_MS = 60_000;
const MAX_ENDPOINT_LENGTH = 1024;
const MEMBER_ID = /^[a-z0-9]{8,24}$/;

// ─────────────────────────── bytes ───────────────────────────

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const len = Math.min(3, bytes.length - i);
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]!;
    if (len > 1) out += B64URL[(n >> 6) & 63]!;
    if (len > 2) out += B64URL[n & 63]!;
  }
  return out;
}

/** base64url (padding and the standard alphabet's `+/` tolerated); null when malformed. */
export function fromBase64Url(text: string): Uint8Array | null {
  const s = text.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c = [0, 1, 2, 3].map((k) => (i + k < s.length ? B64URL.indexOf(s[i + k]!) : 0));
    const n = (c[0]! << 18) | (c[1]! << 12) | (c[2]! << 6) | c[3]!;
    out[o++] = (n >> 16) & 255;
    if (i + 2 < s.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < s.length) out[o++] = n & 255;
  }
  return out.slice(0, o);
}

function utf8(text: string): Uint8Array {
  const Enc = (
    globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }
  ).TextEncoder;
  return new Enc().encode(text);
}

function utf8Length(s: string): number {
  return utf8(s).length;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}

function bigIntToBytes(n: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}

// ─────────────────────────── P-256 (public key from a private scalar) ───────────────────────────

/** NIST P-256 (secp256r1), SEC 2 §2.4.2. */
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
/** Group order. */
export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const A = P - 3n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

const mod = (a: bigint): bigint => ((a % P) + P) % P;

function inverse(a: bigint): bigint {
  // Extended Euclid (P is prime, a ≠ 0).
  let [r0, r1] = [mod(a), P];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return mod(s0);
}

/** Jacobian coordinates (X, Y, Z); Z = 0 is the point at infinity. */
type Jacobian = [bigint, bigint, bigint];

function double([x, y, z]: Jacobian): Jacobian {
  if (z === 0n || y === 0n) return [0n, 1n, 0n];
  const yy = mod(y * y);
  const s = mod(4n * x * yy);
  const zz = mod(z * z);
  const m = mod(3n * x * x + A * zz * zz);
  const x3 = mod(m * m - 2n * s);
  return [x3, mod(m * (s - x3) - 8n * yy * yy), mod(2n * y * z)];
}

function add(p: Jacobian, q: Jacobian): Jacobian {
  if (p[2] === 0n) return q;
  if (q[2] === 0n) return p;
  const z1z1 = mod(p[2] * p[2]);
  const z2z2 = mod(q[2] * q[2]);
  const u1 = mod(p[0] * z2z2);
  const u2 = mod(q[0] * z1z1);
  const s1 = mod(p[1] * q[2] * z2z2);
  const s2 = mod(q[1] * p[2] * z1z1);
  if (u1 === u2) return s1 === s2 ? double(p) : [0n, 1n, 0n];
  const h = mod(u2 - u1);
  const r = mod(s2 - s1);
  const hh = mod(h * h);
  const hhh = mod(h * hh);
  const v = mod(u1 * hh);
  const x3 = mod(r * r - hhh - 2n * v);
  return [x3, mod(r * (v - x3) - s1 * hhh), mod(p[2] * q[2] * h)];
}

/**
 * The uncompressed public key (0x04 ‖ X ‖ Y, 65 bytes) of a P-256 private scalar (32 bytes,
 * 1 ≤ d < n). Pure BigInt arithmetic, so the companion page needs no Web Crypto support for
 * importing bare private keys; checked against Node's ECDH in the tests. Not constant-time: it is
 * only ever run on the circle's shared VAPID key, which every member holds anyway.
 */
export function p256PublicKey(privateKey: Uint8Array): Uint8Array {
  const d = bytesToBigInt(privateKey);
  if (privateKey.length !== 32 || d <= 0n || d >= P256_ORDER) {
    throw new Error('P-256 private key out of range.');
  }
  let acc: Jacobian = [0n, 1n, 0n];
  for (let i = 255; i >= 0; i--) {
    acc = double(acc);
    if ((d >> BigInt(i)) & 1n) acc = add(acc, [GX, GY, 1n]);
  }
  const zi = inverse(acc[2]);
  const zi2 = mod(zi * zi);
  const out = new Uint8Array(65);
  out[0] = 4;
  out.set(bigIntToBytes(mod(acc[0] * zi2), 32), 1);
  out.set(bigIntToBytes(mod(acc[1] * zi2 * zi), 32), 33);
  return out;
}

// ─────────────────────────── the circle's VAPID keys ───────────────────────────

interface HkdfSubtle {
  importKey(
    format: 'raw',
    key: Uint8Array,
    algorithm: 'HKDF',
    extractable: false,
    usages: ['deriveBits'],
  ): Promise<unknown>;
  deriveBits(
    algorithm: { name: 'HKDF'; hash: 'SHA-256'; salt: Uint8Array; info: Uint8Array },
    key: unknown,
    length: number,
  ): Promise<ArrayBuffer>;
  digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer>;
}

function subtle(): HkdfSubtle {
  const s = (globalThis as unknown as { crypto?: { subtle?: HkdfSubtle } }).crypto?.subtle;
  if (!s) throw new Error('Web Crypto is not available (a secure context is needed).');
  return s;
}

export interface VapidKeys {
  /** P-256 private scalar, 32 bytes. */
  privateKey: Uint8Array;
  /** Uncompressed public key, 65 bytes (the `applicationServerKey`). */
  publicKey: Uint8Array;
}

/**
 * The circle's VAPID key pair: HKDF-SHA-256(ikm = the normalised secret, salt =
 * "freilauf/push-vapid/v1", info = "p256 <counter>") gives 32 bytes; a value of 0 or ≥ the group
 * order (probability ~2⁻³²) is rejected and the next counter tried. Deterministic, so every app
 * and phone of the circle computes the same keys.
 */
export async function circleVapidKeys(secret: string): Promise<VapidKeys> {
  const s = subtle();
  const key = await s.importKey('raw', utf8(normaliseCircleSecret(secret)), 'HKDF', false, [
    'deriveBits',
  ]);
  for (let counter = 0; counter < 64; counter++) {
    const bits = new Uint8Array(
      await s.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: utf8('freilauf/push-vapid/v1'),
          info: utf8(`p256 ${counter}`),
        },
        key,
        256,
      ),
    );
    const d = bytesToBigInt(bits);
    if (d > 0n && d < P256_ORDER) return { privateKey: bits, publicKey: p256PublicKey(bits) };
  }
  throw new Error('Could not derive a VAPID key.');
}

/**
 * A short tag naming the circle in a notification (16 hex characters of SHA-256 over a
 * domain-separated secret): the phone matches it against its stored circle; it reveals nothing.
 */
export async function circlePushTag(secret: string): Promise<string> {
  const digest = new Uint8Array(
    await subtle().digest(
      'SHA-256',
      utf8(`freilauf/push-circle/v1:${normaliseCircleSecret(secret)}`),
    ),
  );
  let out = '';
  for (const b of digest.slice(0, 8)) out += b.toString(16).padStart(2, '0');
  return out;
}

// ─────────────────────────── where pushes may go ───────────────────────────

/**
 * The push services browsers use today. Only these hosts (https, default port) are ever sent to,
 * so a circle member cannot make friends' apps send requests anywhere else.
 */
export const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  '*.push.apple.com',
  'updates.push.services.mozilla.com',
  '*.notify.windows.com',
] as const;

export function isPushServiceHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!/^[a-z0-9.-]{1,253}$/.test(h) || h.includes('..')) return false;
  return PUSH_SERVICE_HOSTS.some((pattern) =>
    pattern.startsWith('*.')
      ? h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1
      : h === pattern,
  );
}

interface UrlLike {
  protocol: string;
  hostname: string;
  port: string;
  username: string;
  password: string;
  origin: string;
  hash: string;
}

function parseUrl(text: string): UrlLike | null {
  const Url = (globalThis as unknown as { URL?: new (s: string) => UrlLike }).URL;
  if (!Url) return null;
  try {
    return new Url(text);
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * An endpoint the app may keep and pass on: https on a known push service (default port, no
 * credentials, no fragment) — or a loopback address, which only local tests use (the main
 * process never sends there unless started with its test-only option).
 */
export function isAcceptablePushEndpoint(endpoint: string): boolean {
  if (endpoint.length > MAX_ENDPOINT_LENGTH || /\s/.test(endpoint)) return false;
  const u = parseUrl(endpoint);
  if (!u || u.username || u.password || u.hash) return false;
  if (LOOPBACK.has(u.hostname)) return u.protocol === 'http:' || u.protocol === 'https:';
  return u.protocol === 'https:' && u.port === '' && isPushServiceHost(u.hostname);
}

/** The push service of an endpoint, for display ("Android", "iPhone", …), never shown raw. */
export function pushServiceKind(
  endpoint: string,
): 'android' | 'apple' | 'mozilla' | 'windows' | 'other' {
  const h = parseUrl(endpoint)?.hostname ?? '';
  if (h === 'fcm.googleapis.com') return 'android';
  if (h.endsWith('.push.apple.com')) return 'apple';
  if (h === 'updates.push.services.mozilla.com') return 'mozilla';
  if (h.endsWith('.notify.windows.com')) return 'windows';
  return 'other';
}

// ─────────────────────────── subscriptions ───────────────────────────

/**
 * A phone's push subscription as announced in the circle. `id` is the phone's member id in the
 * meeting point (one subscription per phone and circle). A removal is the same record with
 * `removed: true` and no endpoint or keys, kept until it would have expired.
 */
export interface PushSubscriptionRecord {
  id: string;
  name: string;
  /** Phone's clock: when it last subscribed or refreshed (ms since 1970). */
  updatedAt: number;
  endpoint?: string;
  /** The browser's P-256 public key (65 bytes, base64url). */
  p256dh?: string;
  /** The browser's authentication secret (16 bytes, base64url). */
  auth?: string;
  removed?: true;
}

/** A live record (not a removal). */
export type LivePushSubscription = PushSubscriptionRecord & {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export function isLivePush(r: PushSubscriptionRecord): r is LivePushSubscription {
  return !r.removed && !!r.endpoint && !!r.p256dh && !!r.auth;
}

/** Validates an untrusted record; null when anything is off. Expired records are refused. */
export function sanitizePushSubscription(
  value: unknown,
  now: number,
): PushSubscriptionRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = v['id'];
  if (typeof id !== 'string' || !MEMBER_ID.test(id)) return null;
  const name = typeof v['name'] === 'string' ? sanitizeName(v['name']) : '';
  if (!name) return null;
  const updatedAt = v['updatedAt'];
  if (typeof updatedAt !== 'number' || !Number.isInteger(updatedAt)) return null;
  if (updatedAt > now + MAX_FUTURE_MS || now - updatedAt > PUSH_SUBSCRIPTION_EXPIRE_MS) return null;
  if (v['removed'] === true) return { id, name, updatedAt, removed: true };
  const endpoint = v['endpoint'];
  const p256dh = v['p256dh'];
  const auth = v['auth'];
  if (typeof endpoint !== 'string' || !isAcceptablePushEndpoint(endpoint)) return null;
  if (typeof p256dh !== 'string' || p256dh.length > 100) return null;
  if (typeof auth !== 'string' || auth.length > 30) return null;
  const key = fromBase64Url(p256dh);
  const secret = fromBase64Url(auth);
  if (!key || key.length !== 65 || key[0] !== 4 || !secret || secret.length !== 16) return null;
  return { id, name, updatedAt, endpoint, p256dh: toBase64Url(key), auth: toBase64Url(secret) };
}

/** Which of two records for the same phone wins: the newer; on a tie the removal, then the larger endpoint. */
function newer(a: PushSubscriptionRecord, b: PushSubscriptionRecord): boolean {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  if (!!a.removed !== !!b.removed) return !!a.removed;
  return (a.endpoint ?? '') > (b.endpoint ?? '');
}

export type PushMergeResult = 'added' | 'updated' | 'same' | 'older' | 'refused';

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The phones of one circle as a rider app keeps them: at most 50 live records and 100 removal
 * markers, newest record per phone wins, dropped 60 days after their last refresh. Bounds are
 * enforced by evicting the least recently refreshed record, so members holding the same records
 * keep the same ones.
 */
export class PushSubscriptions {
  #byId = new Map<string, PushSubscriptionRecord>();
  #revision = 0;

  constructor(records: Iterable<unknown> = [], now?: number) {
    const at = now ?? Date.now();
    for (const r of records) this.merge(r, at);
    this.#revision = 0;
  }

  /** Changes with every change of the set. */
  get revision(): number {
    return this.#revision;
  }

  get(id: string): PushSubscriptionRecord | undefined {
    return this.#byId.get(id);
  }

  /** Validates and merges one record. */
  merge(value: unknown, now: number): PushMergeResult {
    const rec = sanitizePushSubscription(value, now);
    if (!rec) return 'refused';
    const have = this.#byId.get(rec.id);
    if (have) {
      if (JSON.stringify(have) === JSON.stringify(rec)) return 'same';
      if (!newer(rec, have)) return 'older';
    }
    this.#byId.set(rec.id, rec);
    this.#enforce(now);
    if (this.#byId.get(rec.id) !== rec) return 'refused';
    this.#revision++;
    return have ? 'updated' : 'added';
  }

  /** Marks a phone's subscription as gone (the push service answered 404/410). */
  remove(id: string, now: number): boolean {
    const have = this.#byId.get(id);
    if (!have || have.removed) return false;
    return (
      this.merge(
        {
          id,
          name: have.name,
          updatedAt: Math.max(Math.round(now), have.updatedAt + 1),
          removed: true,
        },
        now,
      ) === 'updated'
    );
  }

  /** Drops what expired. */
  expire(now: number): boolean {
    let changed = false;
    for (const [id, r] of this.#byId) {
      if (now - r.updatedAt > PUSH_SUBSCRIPTION_EXPIRE_MS) {
        this.#byId.delete(id);
        changed = true;
      }
    }
    if (changed) this.#revision++;
    return changed;
  }

  /** Live subscriptions, most recently refreshed first. */
  live(now: number): LivePushSubscription[] {
    return [...this.#byId.values()]
      .filter(
        (r): r is LivePushSubscription =>
          isLivePush(r) && now - r.updatedAt <= PUSH_SUBSCRIPTION_EXPIRE_MS,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  }

  /** Everything (removals included) not expired, sorted by id: what is reconciled. */
  all(now: number): PushSubscriptionRecord[] {
    return [...this.#byId.values()]
      .filter((r) => now - r.updatedAt <= PUSH_SUBSCRIPTION_EXPIRE_MS)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** 8 hex characters over (id, updatedAt, removed) of every record: equal sets, equal digests. */
  digest(now: number): string {
    const line = this.all(now)
      .map((r) => `${r.id}:${r.updatedAt}:${r.removed ? 1 : 0}`)
      .join('\n');
    return fnv1a(line).toString(16).padStart(8, '0');
  }

  toJSON(): PushSubscriptionRecord[] {
    return [...this.#byId.values()];
  }

  #enforce(now: number): void {
    const evict = (live: boolean, max: number) => {
      const list = [...this.#byId.values()].filter((r) => !r.removed === live);
      if (list.length <= max) return;
      list.sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
      for (const r of list.slice(0, list.length - max)) this.#byId.delete(r.id);
    };
    for (const [id, r] of this.#byId) {
      if (now - r.updatedAt > PUSH_SUBSCRIPTION_EXPIRE_MS) this.#byId.delete(id);
    }
    evict(true, MAX_PUSH_SUBSCRIPTIONS);
    evict(false, MAX_PUSH_TOMBSTONES);
  }
}

// ─────────────────────────── the "riding" payload ───────────────────────────

export const PUSH_RIDE_MODES = ['free', 'route', 'workout', 'rumble', 'group'] as const;
export type PushRideMode = (typeof PUSH_RIDE_MODES)[number];

/** What a phone receives (decrypted by the browser) when a friend starts riding. */
export interface RidingPush {
  v: 1;
  type: 'riding';
  /** The rider's name. */
  name: string;
  mode: PushRideMode;
  /** The route's name, when riding one. */
  route?: string;
  /** When the ride started (rider's clock, ms since 1970). */
  since: number;
  /** The circle (circlePushTag). */
  c: string;
  /** The rider's member id in the circle (the notification's tag; "watch" target). */
  r: string;
  /** The rider lets friends watch. */
  watch?: true;
}

export type RidingPushInput = Omit<RidingPush, 'v' | 'type'>;

/** Validates a payload (received or about to be sent); null when anything is off. */
export function sanitizeRidingPush(value: unknown): RidingPush | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v['v'] !== undefined && v['v'] !== 1) return null;
  if (v['type'] !== undefined && v['type'] !== 'riding') return null;
  const name = typeof v['name'] === 'string' ? sanitizeName(v['name']) : '';
  const mode = v['mode'];
  const since = v['since'];
  const c = v['c'];
  const r = v['r'];
  if (!name || typeof mode !== 'string' || !(PUSH_RIDE_MODES as readonly string[]).includes(mode))
    return null;
  if (typeof since !== 'number' || !Number.isFinite(since) || since < 0) return null;
  if (typeof c !== 'string' || !/^[0-9a-f]{16}$/.test(c)) return null;
  if (typeof r !== 'string' || !MEMBER_ID.test(r)) return null;
  const route = typeof v['route'] === 'string' ? sanitizeName(v['route'], 48) : '';
  return {
    v: 1,
    type: 'riding',
    name,
    mode: mode as PushRideMode,
    ...(route ? { route } : {}),
    since: Math.round(since),
    c,
    r,
    ...(v['watch'] === true ? { watch: true as const } : {}),
  };
}

/** The payload as sent: JSON, validated, ≤ 3000 bytes (throws otherwise). */
export function encodeRidingPush(input: RidingPushInput): string {
  const clean = sanitizeRidingPush({ v: 1, type: 'riding', ...input });
  if (!clean) throw new Error('Invalid riding notification.');
  const raw = JSON.stringify(clean);
  if (utf8Length(raw) > PUSH_MAX_PAYLOAD_BYTES) throw new Error('Notification too large.');
  return raw;
}

/** Parses a received payload; null for anything else. Never throws. */
export function decodeRidingPush(text: unknown): RidingPush | null {
  if (typeof text !== 'string' || text.length > PUSH_MAX_PAYLOAD_BYTES) return null;
  try {
    return sanitizeRidingPush(JSON.parse(text));
  } catch {
    return null;
  }
}
