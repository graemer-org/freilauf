/**
 * Spectators and cheers in ride rooms (ADR 0013, docs/p2p.md "Spectators and cheers").
 *
 * - `{"v":1,"type":"role","role":"spectator"}` — sent by a peer that only watches: it never sends
 *   rider state, so it is never a rider (rankings, Rumble targets, the group start all work on
 *   riders). Re-sent every 2 s and to every peer whose channel opens (the mesh may lose it).
 *   Clients without spectators ignore the message, and the peer simply never shows up as a rider.
 * - `{"v":1,"type":"cheer","kind":"clap","id":"k3x9…"}` — sent directly to one rider. Fire and
 *   forget (a lost cheer is lost); `id` lets the receiver drop duplicates.
 *
 * Cheers are display only: nothing in the ride, its recording or the trainer reads them.
 */
import { randomBytes } from './runtime';

export const CHEER_KINDS = ['clap', 'bell', 'flame', 'allez', 'thumbs'] as const;
export type CheerKind = (typeof CHEER_KINDS)[number];

/** How each cheer is shown (app, overlay, companion page). Plain words and emoji only. */
export const CHEER_LABELS: Readonly<Record<CheerKind, { emoji: string; text: string }>> = {
  clap: { emoji: '👏', text: 'Clap' },
  bell: { emoji: '🔔', text: 'Ring ring' },
  flame: { emoji: '🔥', text: 'On fire' },
  allez: { emoji: '📣', text: 'Allez!' },
  thumbs: { emoji: '👍', text: 'Thumbs up' },
};

export function isCheerKind(value: unknown): value is CheerKind {
  return typeof value === 'string' && (CHEER_KINDS as readonly string[]).includes(value);
}

/** Sender limit (and the same per sender at the receiver): one per 5 s, bursts of 3. */
export const CHEER_BURST = 3;
export const CHEER_REFILL_MS = 5_000;
/** A spectator repeats its role this often. */
export const ROLE_RESEND_MS = 2_000;
const MAX_MESSAGE_LENGTH = 200;
const CHEER_ID = /^[a-z0-9]{6,16}$/;

export type PeerRole = 'rider' | 'spectator';

export interface RoleMessage {
  v: 1;
  type: 'role';
  role: 'spectator';
}

export interface CheerMessage {
  v: 1;
  type: 'cheer';
  kind: CheerKind;
  id: string;
}

export function encodeRole(): string {
  return JSON.stringify({ v: 1, type: 'role', role: 'spectator' } satisfies RoleMessage);
}

export function encodeCheer(kind: CheerKind, id: string): string {
  return JSON.stringify({ v: 1, type: 'cheer', kind, id } satisfies CheerMessage);
}

/** A random cheer id (12 chars of [a-z0-9]). */
export function cheerId(random: (n: number) => Uint8Array = randomBytes): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (const b of random(12)) out += alphabet[b % alphabet.length];
  return out;
}

/**
 * Parses a role or cheer message; null for anything else (other messages, unknown versions,
 * unknown roles or cheer kinds, malformed ids). Never throws.
 */
export function decodeSocialMessage(raw: unknown): RoleMessage | CheerMessage | null {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_LENGTH) return null;
  // Cheap pre-check: most messages are rider states and documents.
  if (!raw.includes('"role"') && !raw.includes('"cheer"')) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  if (m['v'] !== 1) return null;
  if (m['type'] === 'role') {
    return m['role'] === 'spectator' ? { v: 1, type: 'role', role: 'spectator' } : null;
  }
  if (m['type'] === 'cheer') {
    const { kind, id } = m;
    if (!isCheerKind(kind) || typeof id !== 'string' || !CHEER_ID.test(id)) return null;
    return { v: 1, type: 'cheer', kind, id };
  }
  return null;
}

/** Token bucket: `burst` tokens, one more every `refillMs`. Clock-free (pass `now`). */
export class TokenBucket {
  #tokens: number;
  #at: number | null = null;
  readonly #burst: number;
  readonly #refillMs: number;

  constructor(burst = CHEER_BURST, refillMs = CHEER_REFILL_MS) {
    this.#burst = burst;
    this.#refillMs = refillMs;
    this.#tokens = burst;
  }

  #refill(now: number): void {
    if (this.#at === null) {
      this.#at = now;
      return;
    }
    const dt = Math.max(0, now - this.#at);
    this.#tokens = Math.min(this.#burst, this.#tokens + dt / this.#refillMs);
    this.#at = now;
  }

  /** Takes a token if one is there. */
  take(now: number): boolean {
    this.#refill(now);
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }

  /** Milliseconds until the next token (0 when one is there now). */
  waitMs(now: number): number {
    this.#refill(now);
    return this.#tokens >= 1 ? 0 : Math.ceil((1 - this.#tokens) * this.#refillMs);
  }
}

/** A cheer that arrived for the local rider (checked: from a peer of the room, within limits). */
export interface IncomingCheer {
  from: string;
  fromName: string;
  kind: CheerKind;
  /** True when the sender watches (spectator), false for a co-rider. */
  fromSpectator: boolean;
  /** Local clock, epoch ms. */
  at: number;
}

export type CheerSendResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'rate-limited' | 'not-connected' | 'not-a-rider' | 'invalid-kind' | 'closed';
      /** rate-limited: when the next cheer may go out. */
      retryInMs?: number;
    };

/**
 * Receiving side: drops duplicates (by id, the last 32 per sender) and more than the sender
 * limit per sender.
 */
export class CheerInbox {
  readonly #buckets = new Map<string, TokenBucket>();
  readonly #seen = new Map<string, string[]>();

  accept(peerId: string, id: string, now: number): boolean {
    const seen = this.#seen.get(peerId) ?? [];
    if (seen.includes(id)) return false;
    let bucket = this.#buckets.get(peerId);
    if (!bucket) {
      bucket = new TokenBucket();
      this.#buckets.set(peerId, bucket);
    }
    if (!bucket.take(now)) return false;
    seen.push(id);
    if (seen.length > 32) seen.shift();
    this.#seen.set(peerId, seen);
    return true;
  }

  removePeer(peerId: string): void {
    this.#buckets.delete(peerId);
    this.#seen.delete(peerId);
  }
}
