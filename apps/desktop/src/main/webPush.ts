/**
 * The desktop app as a Web Push application server (ADR 0015, docs/companion.md): when the rider
 * starts a ride, the renderer asks for one "riding" notification per circle, and this module
 * encrypts it for each friend's phone and POSTs it to the phone's push service — no backend of
 * ours involved. Everything is standard and implemented with Node's built-in crypto:
 *
 * - RFC 8291 message encryption (`aes128gcm`, RFC 8188): a fresh ECDH P-256 key and salt per
 *   message, HKDF via HMAC-SHA-256, AES-128-GCM, one record;
 * - RFC 8292 VAPID: an ES256 JWT (aud = the push service's origin, exp ≤ 24 h, sub = the
 *   project's public URL) signed with the circle's VAPID key (derived from the circle secret,
 *   `@freilauf/p2p/push`), sent as `Authorization: vapid t=…, k=…`;
 * - RFC 8030 delivery: `TTL` 20 min, `Urgency: normal`, a `Topic` per rider (a newer
 *   notification replaces a pending one).
 *
 * Only https endpoints on the known push services are ever contacted (`isPushServiceHost`), one
 * request at a time with a timeout, so a circle member cannot use friends' apps as a request
 * cannon. 404/410 mean the subscription is gone (the renderer forgets it); 429 and 5xx back off
 * that push service (Retry-After, else 10 min) — nothing is retried later. The payload is a fixed
 * schema (`encodeRidingPush`), not arbitrary bytes from the renderer.
 */
import crypto from 'node:crypto';
import {
  circlePushTag,
  circleVapidKeys,
  encodeRidingPush,
  fromBase64Url,
  isPushServiceHost,
  isValidCircleSecret,
  MAX_PUSH_SUBSCRIPTIONS,
  PUSH_TTL_S,
  PUSH_VAPID_SUBJECT,
  sanitizePushSubscription,
  toBase64Url,
  type RidingPushInput,
  type VapidKeys,
} from '@freilauf/p2p/push';
import type { PushSendOutcome, PushSendRequest, PushSendResult } from '../shared/contract';

export const PUSH_REQUEST_TIMEOUT_MS = 10_000;
/** A push service that answered 429/5xx is left alone this long (unless Retry-After says). */
export const PUSH_BACKOFF_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
/** The record size announced in the header (one record is ever sent). */
const RECORD_SIZE = 4096;

// ─────────────────────────── RFC 8291: message encryption ───────────────────────────

const hmac = (key: Uint8Array, data: Uint8Array): Buffer =>
  crypto.createHmac('sha256', key).update(data).digest();

export interface EncryptOptions {
  /** Test vectors only: a fixed salt (16 bytes) … */
  salt?: Uint8Array;
  /** … and a fixed application-server key pair. Otherwise both are fresh per message. */
  serverKeys?: VapidKeys;
}

/**
 * Encrypts `plaintext` for one subscription (RFC 8291 §3.4, RFC 8188): returns the request
 * body — salt ‖ rs ‖ idlen ‖ keyid (the server's public key) ‖ ciphertext.
 */
export function encryptPushPayload(
  plaintext: Uint8Array,
  subscription: { p256dh: string; auth: string },
  options: EncryptOptions = {},
): Buffer {
  const uaPublic = fromBase64Url(subscription.p256dh);
  const authSecret = fromBase64Url(subscription.auth);
  if (!uaPublic || uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh');
  if (!authSecret || authSecret.length !== 16) throw new Error('bad auth secret');
  if (plaintext.length > RECORD_SIZE - 16 - 1 - 86) throw new Error('payload too large');
  const ecdh = crypto.createECDH('prime256v1');
  if (options.serverKeys) ecdh.setPrivateKey(options.serverKeys.privateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = options.salt ?? crypto.randomBytes(16);
  // PRK_key = HMAC(auth_secret, ecdh_secret); IKM = HMAC(PRK_key, key_info ‖ 0x01)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hmac(hmac(authSecret, ecdhSecret), Buffer.concat([keyInfo, Buffer.from([1])]));
  // RFC 8188: PRK = HMAC(salt, IKM); CEK and NONCE from their info strings.
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // The last (and only) record: the plaintext, then the delimiter 0x02, no further padding.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

// ─────────────────────────── ES256 signatures: DER ↔ raw ───────────────────────────

/** An ECDSA signature from DER (SEQUENCE { INTEGER r, INTEGER s }) to raw r ‖ s (JOSE, 64 bytes). */
export function derToRawSignature(der: Uint8Array, size = 32): Buffer {
  const fail = () => new Error('Malformed DER signature.');
  let i = 0;
  if (der[i++] !== 0x30) throw fail();
  let len = der[i++]!;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n !== 1) throw fail();
    len = der[i++]!;
  }
  if (len !== der.length - i) throw fail();
  const out = Buffer.alloc(size * 2);
  for (let k = 0; k < 2; k++) {
    if (der[i++] !== 0x02) throw fail();
    const n = der[i++]!;
    let int = der.subarray(i, i + n);
    i += n;
    if (int.length !== n || n === 0) throw fail();
    while (int.length > 1 && int[0] === 0) int = int.subarray(1);
    if (int.length > size) throw fail();
    Buffer.from(int).copy(out, k * size + (size - int.length));
  }
  if (i !== der.length) throw fail();
  return out;
}

/** Raw r ‖ s to DER (for verifiers that want DER). */
export function rawToDerSignature(raw: Uint8Array): Buffer {
  if (raw.length % 2 !== 0 || raw.length === 0) throw new Error('Malformed raw signature.');
  const half = raw.length / 2;
  const int = (bytes: Uint8Array): Buffer => {
    let b = Buffer.from(bytes);
    let start = 0;
    while (start < b.length - 1 && b[start] === 0) start++;
    b = b.subarray(start);
    if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return Buffer.concat([Buffer.from([0x02, b.length]), b]);
  };
  const body = Buffer.concat([int(raw.subarray(0, half)), int(raw.subarray(half))]);
  const len = body.length < 0x80 ? Buffer.from([body.length]) : Buffer.from([0x81, body.length]);
  return Buffer.concat([Buffer.from([0x30]), len, body]);
}

// ─────────────────────────── RFC 8292: VAPID ───────────────────────────

/** The VAPID key as a Node key object (JWK import: d, x, y). */
export function vapidKeyObject(keys: VapidKeys): crypto.KeyObject {
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: toBase64Url(keys.privateKey),
      x: toBase64Url(keys.publicKey.subarray(1, 33)),
      y: toBase64Url(keys.publicKey.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

/** A VAPID JWT for one push service: `{typ:'JWT',alg:'ES256'}.{aud,exp,sub}.<raw ES256>`. */
export function vapidJwt(audience: string, keys: VapidKeys, nowMs: number): string {
  const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const signingInput = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({
    aud: audience,
    // RFC 8292 §2: no more than 24 hours.
    exp: Math.floor(nowMs / 1000) + 12 * 3600,
    sub: PUSH_VAPID_SUBJECT,
  })}`;
  const der = crypto.sign('sha256', Buffer.from(signingInput), vapidKeyObject(keys));
  return `${signingInput}.${derToRawSignature(der).toString('base64url')}`;
}

/** `Authorization: vapid t=<jwt>, k=<public key>` (RFC 8292 §3). */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, nowMs: number): string {
  const audience = new URL(endpoint).origin;
  return `vapid t=${vapidJwt(audience, keys, nowMs)}, k=${toBase64Url(keys.publicKey)}`;
}

// ─────────────────────────── sending ───────────────────────────

/** The subset of fetch used here (Electron's net.fetch in the app). */
export type PostLike = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: Uint8Array<ArrayBuffer>;
    signal: AbortSignal;
  },
) => Promise<{ status: number; headers: { get(name: string): string | null } }>;

export interface PushSenderOptions {
  fetch: PostLike;
  log?: (m: string) => void;
  now?: () => number;
  timeoutMs?: number;
  /**
   * Test-only: one extra origin (e.g. `http://127.0.0.1:4567`) that may be sent to, for a local
   * fake push service. Set from FREILAUF_PUSH_TEST_ORIGIN by an unpackaged app only.
   */
  testOrigin?: string | null;
}

/** May this endpoint be contacted: https on a known push service, default port, or the test origin. */
export function isAllowedPushTarget(endpoint: string, testOrigin: string | null = null): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (testOrigin && u.origin === testOrigin) return true;
  return u.protocol === 'https:' && u.port === '' && isPushServiceHost(u.hostname);
}

function retryAfterMs(header: string | null, now: number): number {
  if (!header) return PUSH_BACKOFF_MS;
  const s = Number(header);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(MAX_BACKOFF_MS, ms) : PUSH_BACKOFF_MS;
}

/** Checks a request from the renderer; throws on anything malformed. */
export function checkPushRequest(value: unknown): PushSendRequest {
  if (typeof value !== 'object' || value === null) throw new Error('invalid push request');
  const v = value as Record<string, unknown>;
  if (typeof v['circleSecret'] !== 'string' || !isValidCircleSecret(v['circleSecret']))
    throw new Error('invalid circle');
  const subs = v['subscriptions'];
  if (!Array.isArray(subs) || subs.length > MAX_PUSH_SUBSCRIPTIONS)
    throw new Error('invalid subscriptions');
  const p = v['payload'];
  if (typeof p !== 'object' || p === null) throw new Error('invalid payload');
  // Validated (and cleaned) again when encoded; here only its shape.
  encodeRidingPush({ ...(p as RidingPushInput), c: '0000000000000000' });
  return {
    circleSecret: v['circleSecret'],
    subscriptions: subs,
    payload: p as PushSendRequest['payload'],
  };
}

export class PushSender {
  readonly #fetch: PostLike;
  readonly #log: (m: string) => void;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #testOrigin: string | null;
  readonly #backoff = new Map<string, number>();
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;
  #inFlight: AbortController | null = null;

  constructor(options: PushSenderOptions) {
    this.#fetch = options.fetch;
    this.#log = options.log ?? (() => undefined);
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? PUSH_REQUEST_TIMEOUT_MS;
    this.#testOrigin = options.testOrigin ?? null;
  }

  /** Sends one notification to each subscription, one after the other. Requests are queued. */
  send(request: unknown): Promise<PushSendResult[]> {
    const run = this.#queue.then(() => this.#send(checkPushRequest(request)));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Aborts what is in flight; later requests are refused. */
  close(): void {
    this.#closed = true;
    this.#inFlight?.abort(new Error('closed'));
  }

  async #send(req: PushSendRequest): Promise<PushSendResult[]> {
    const keys = await circleVapidKeys(req.circleSecret);
    const payload = encodeRidingPush({ ...req.payload, c: await circlePushTag(req.circleSecret) });
    const plaintext = Buffer.from(payload, 'utf8');
    const results: PushSendResult[] = [];
    const seen = new Set<string>();
    for (const raw of req.subscriptions) {
      const now = this.#now();
      const sub = sanitizePushSubscription(raw, now);
      const id = sub?.id ?? '';
      if (
        !sub ||
        sub.removed ||
        !sub.endpoint ||
        !sub.p256dh ||
        !sub.auth ||
        seen.has(sub.endpoint)
      ) {
        results.push({ id, outcome: 'refused' });
        continue;
      }
      seen.add(sub.endpoint);
      if (this.#closed || !isAllowedPushTarget(sub.endpoint, this.#testOrigin)) {
        results.push({ id, outcome: 'refused' });
        continue;
      }
      const host = new URL(sub.endpoint).host;
      if ((this.#backoff.get(host) ?? 0) > now) {
        results.push({ id, outcome: 'backoff' });
        continue;
      }
      results.push(await this.#post(sub as Required<typeof sub>, plaintext, keys, payload, host));
    }
    const count = (o: PushSendOutcome) => results.filter((r) => r.outcome === o).length;
    this.#log(
      `push: ${count('sent')} sent, ${count('gone')} gone, ${count('backoff')} backing off, ${count('failed')} failed, ${count('refused')} refused`,
    );
    return results;
  }

  async #post(
    sub: { id: string; endpoint: string; p256dh: string; auth: string },
    plaintext: Buffer,
    keys: VapidKeys,
    payload: string,
    host: string,
  ): Promise<PushSendResult> {
    const ctl = new AbortController();
    this.#inFlight = ctl;
    const timer = setTimeout(() => ctl.abort(new Error('timed out')), this.#timeoutMs);
    const started = this.#now();
    try {
      const body = encryptPushPayload(plaintext, sub);
      const topic = (JSON.parse(payload) as { r: string }).r;
      const res = await this.#fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: vapidAuthorization(sub.endpoint, keys, this.#now()),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(PUSH_TTL_S),
          Urgency: 'normal',
          Topic: topic,
        },
        body: new Uint8Array(body),
        signal: ctl.signal,
      });
      const ms = this.#now() - started;
      // Push services name nothing personal in logs: only the host and the status.
      this.#log(`push to ${host}: ${res.status} in ${ms} ms`);
      if (res.status >= 200 && res.status < 300)
        return { id: sub.id, outcome: 'sent', status: res.status };
      if (res.status === 404 || res.status === 410)
        return { id: sub.id, outcome: 'gone', status: res.status };
      if (res.status === 429 || res.status >= 500) {
        this.#backoff.set(
          host,
          this.#now() + retryAfterMs(res.headers.get('retry-after'), this.#now()),
        );
        return { id: sub.id, outcome: 'backoff', status: res.status };
      }
      return { id: sub.id, outcome: 'failed', status: res.status };
    } catch (e) {
      const reason = ctl.signal.aborted
        ? ctl.signal.reason instanceof Error
          ? ctl.signal.reason.message
          : 'aborted'
        : e instanceof Error
          ? e.message
          : String(e);
      this.#log(`push to ${host} failed: ${reason}`);
      return { id: sub.id, outcome: 'failed' };
    } finally {
      clearTimeout(timer);
      if (this.#inFlight === ctl) this.#inFlight = null;
    }
  }
}
