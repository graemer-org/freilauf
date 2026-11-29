/**
 * Friends' circles ("Freundeskreis", docs/companion.md, ADR 0013): a long-lived shared secret for
 * a group of friends. Whoever holds the circle link is in the circle: their apps (and the phone
 * companion page) meet in the circle's **meeting point**, a presence room derived from the
 * secret (`presence.ts`), separate from ride rooms.
 *
 * A circle link carries everything in the URL **fragment**, which browsers never send to a
 * server:
 *
 *   https://graemer-org.github.io/freilauf/companion/#c=<SECRET>&n=<name>[&r=<relay>…][&s=<server>]
 *   freilauf://circle#c=<SECRET>&n=<name>…
 *
 * The secret is 23 random symbols of the room-code alphabet (≈ 114 bits) plus a check symbol, so
 * a damaged link is reported as a typo instead of opening an empty circle.
 */
import { ROOM_CODE_ALPHABET } from './roomCode';
import { randomBytes } from './runtime';
import { sanitizeName } from './transport';

export const CIRCLE_SECRET_LENGTH = 24;
const CIRCLE_RANDOM_LENGTH = CIRCLE_SECRET_LENGTH - 1;
/** Longest circle name kept (code points). */
export const MAX_CIRCLE_NAME_LENGTH = 40;
/** At most this many custom relay URLs in a circle. */
export const MAX_CIRCLE_RELAYS = 8;
const MAX_URL_LENGTH = 200;
/** The app's own link scheme for circles (the desktop app parses it from pasted text). */
export const CIRCLE_APP_LINK_PREFIX = 'freilauf://circle';
/**
 * Where the companion page is published (GitHub Pages serves `docs/` of `main`). The Docker web
 * build serves its own copy at `/companion/`; links can point at either.
 */
export const DEFAULT_COMPANION_URL = 'https://graemer-org.github.io/freilauf/companion/';

export interface Circle {
  /** Shown to the members; sanitised, ≤ 40 code points. */
  name: string;
  /** 24 symbols, check symbol included (normalised: upper case, no separators). */
  secret: string;
  /** Custom relays for this circle (default: the built-in list). wss:// only. */
  relayUrls?: string[];
  /** An own signalling server (ws:// or wss://): the meeting point and watch rooms use it. */
  signallingUrl?: string;
}

export type CircleParseResult =
  { ok: true; circle: Circle } | { ok: false; reason: 'not-a-circle' | 'typo' };

function value(ch: string): number {
  return ROOM_CODE_ALPHABET.indexOf(ch);
}

function checkSymbol(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += (i + 1) * value(body[i]!);
  return ROOM_CODE_ALPHABET[sum % ROOM_CODE_ALPHABET.length]!;
}

/** A new circle secret (crypto random by default). */
export function generateCircleSecret(random: (n: number) => Uint8Array = randomBytes): string {
  const limit = 256 - (256 % ROOM_CODE_ALPHABET.length);
  let body = '';
  while (body.length < CIRCLE_RANDOM_LENGTH) {
    for (const b of random(CIRCLE_RANDOM_LENGTH * 2)) {
      if (b >= limit) continue;
      body += ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length];
      if (body.length === CIRCLE_RANDOM_LENGTH) break;
    }
  }
  return body + checkSymbol(body);
}

export function normaliseCircleSecret(input: string): string {
  return input.toUpperCase().replace(/[\s\-_.]/g, '');
}

/** True for a well-formed secret (alphabet, length, check symbol). */
export function isValidCircleSecret(secret: string): boolean {
  const s = normaliseCircleSecret(secret);
  if (s.length !== CIRCLE_SECRET_LENGTH) return false;
  for (const ch of s) if (value(ch) < 0) return false;
  return checkSymbol(s.slice(0, CIRCLE_RANDOM_LENGTH)) === s[CIRCLE_RANDOM_LENGTH];
}

export function sanitizeCircleName(name: string): string {
  return sanitizeName(name, MAX_CIRCLE_NAME_LENGTH);
}

function isRelayUrl(url: string): boolean {
  return url.length <= MAX_URL_LENGTH && /^wss:\/\/[^\s/?#]+[^\s#]*$/i.test(url);
}

function isSignallingUrl(url: string): boolean {
  return url.length <= MAX_URL_LENGTH && /^wss?:\/\/[^\s/?#]+[^\s#]*$/i.test(url);
}

/** Validates and normalises a circle (throws on an invalid secret). */
export function normaliseCircle(circle: Circle): Circle {
  const secret = normaliseCircleSecret(circle.secret);
  if (!isValidCircleSecret(secret)) throw new Error('Invalid circle secret.');
  const relays = [...new Set((circle.relayUrls ?? []).map((u) => u.trim()).filter(isRelayUrl))];
  const signallingUrl = circle.signallingUrl?.trim();
  return {
    name: sanitizeCircleName(circle.name) || 'Friends',
    secret,
    ...(relays.length > 0 ? { relayUrls: relays.slice(0, MAX_CIRCLE_RELAYS) } : {}),
    ...(signallingUrl && isSignallingUrl(signallingUrl) ? { signallingUrl } : {}),
  };
}

/** The fragment (without `#`): `c=<SECRET>&n=<name>[&r=…][&s=…]`. */
export function formatCircleFragment(circle: Circle): string {
  const c = normaliseCircle(circle);
  const parts = [`c=${c.secret}`, `n=${encodeURIComponent(c.name)}`];
  for (const r of c.relayUrls ?? []) parts.push(`r=${encodeURIComponent(r)}`);
  if (c.signallingUrl) parts.push(`s=${encodeURIComponent(c.signallingUrl)}`);
  return parts.join('&');
}

/**
 * The link to send friends: the companion page with the circle in the fragment. `base` is the
 * companion page's address (default: GitHub Pages); any fragment it has is replaced.
 */
export function buildCircleLink(circle: Circle, base: string = DEFAULT_COMPANION_URL): string {
  const hash = base.indexOf('#');
  return `${hash >= 0 ? base.slice(0, hash) : base}#${formatCircleFragment(circle)}`;
}

/** `freilauf://circle#c=…`: the same circle for the app's own link scheme. */
export function buildCircleAppLink(circle: Circle): string {
  return `${CIRCLE_APP_LINK_PREFIX}#${formatCircleFragment(circle)}`;
}

function parseFragment(fragment: string): CircleParseResult {
  let secret: string | null = null;
  let name = '';
  const relays: string[] = [];
  let signallingUrl: string | undefined;
  for (const pair of fragment.split('&')) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    let raw: string;
    try {
      raw = decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
    } catch {
      if (key === 'c') return { ok: false, reason: 'typo' };
      continue; // a malformed optional parameter is ignored
    }
    if (key === 'c' && secret === null) secret = raw;
    else if (key === 'n' && name === '') name = raw.slice(0, 200);
    else if (key === 'r' && relays.length < MAX_CIRCLE_RELAYS && isRelayUrl(raw)) relays.push(raw);
    else if (key === 's' && signallingUrl === undefined && isSignallingUrl(raw)) {
      signallingUrl = raw;
    }
  }
  if (secret === null) return { ok: false, reason: 'not-a-circle' };
  if (!isValidCircleSecret(secret)) return { ok: false, reason: 'typo' };
  return {
    ok: true,
    circle: normaliseCircle({
      name,
      secret,
      ...(relays.length > 0 ? { relayUrls: relays } : {}),
      ...(signallingUrl ? { signallingUrl } : {}),
    }),
  };
}

/** A circle link anywhere in `text`: the companion URL, `freilauf://circle…`, or a bare fragment. */
const LINK_IN_TEXT =
  /(?:https?:\/\/[^\s#]*|freilauf:\/\/circle[^\s#]*)?#(c=[^\s]*|[^\s]*&c=[^\s]*)/i;

/**
 * Parses what a friend pasted or opened: a circle link (https or `freilauf://circle`), the whole
 * message it came in, or just the fragment (`c=…&n=…`, with or without `#`). Never throws.
 */
export function parseCircleLink(input: string): CircleParseResult {
  const text = input.trim();
  if (text.length > 4096) return { ok: false, reason: 'not-a-circle' };
  if (/^c=/i.test(text)) return parseFragment(text);
  const m = LINK_IN_TEXT.exec(text);
  if (!m) return { ok: false, reason: 'not-a-circle' };
  return parseFragment(m[1]!);
}

// ─────────────────────────── derived room ids and member proofs ───────────────────────────

interface SubtleLike {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    key: Uint8Array,
    algorithm: { name: 'HMAC'; hash: 'SHA-256' },
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  sign(algorithm: 'HMAC', key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

function subtle(): SubtleLike {
  const s = (globalThis as unknown as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!s) throw new Error('Web Crypto is not available (a secure context is needed).');
  return s;
}

function utf8(text: string): Uint8Array {
  // TextEncoder is in every target (browsers, Node); reached via globalThis (no DOM lib here).
  const Enc = (
    globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }
  ).TextEncoder;
  return new Enc().encode(text);
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function base64url(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const len = Math.min(3, bytes.length - i);
    out += chars[(n >> 18) & 63]! + chars[(n >> 12) & 63]!;
    if (len > 1) out += chars[(n >> 6) & 63]!;
    if (len > 2) out += chars[n & 63]!;
  }
  return out;
}

export interface CircleRooms {
  /** Room id on the relays (Trystero hashes it once more for the topic). 32 hex chars. */
  relayRoom: string;
  /** Room on an own signalling server: 16 symbols (≈ 79 bits), so it cannot be guessed. */
  signallingRoom: string;
}

/**
 * The meeting point's room names, derived from the secret with SHA-256 so neither reveals it.
 * The relays only ever see SHA-256 of the app id and `relayRoom`; the handshake key is derived
 * from the secret itself (Trystero password).
 */
export async function circleRooms(secret: string): Promise<CircleRooms> {
  const s = normaliseCircleSecret(secret);
  const digest = new Uint8Array(
    await subtle().digest('SHA-256', utf8(`freilauf/circle-room/v1:${s}`)),
  );
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789A'; // 32 symbols: 5 bits each
  let code = '';
  for (let i = 0; i < 16; i++) code += alphabet[digest[16 + i]! & 31];
  return { relayRoom: hex(digest.slice(0, 16)), signallingRoom: code };
}

/**
 * Proof that a peer holds the circle secret: HMAC-SHA-256(secret, `from>to`), 128 bits in
 * base64url. Needed on an own signalling server, which has no handshake encryption; on the relays
 * it is a second check on top of Trystero's.
 */
export async function circleProof(secret: string, from: string, to: string): Promise<string> {
  const s = subtle();
  const key = await s.importKey(
    'raw',
    utf8(`freilauf/circle-auth/v1:${normaliseCircleSecret(secret)}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await s.sign('HMAC', key, utf8(`${from}>${to}`)));
  return base64url(mac.slice(0, 16));
}
