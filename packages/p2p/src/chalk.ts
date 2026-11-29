/**
 * Chalk messages on the road ("Kreidebotschaften", ADR 0014, docs/companion.md): short texts
 * friends write at a point of a route, shown painted on the road to everyone in the circle who
 * rides that route. This file is the pure part — the record, its validation and bounds, the
 * store with expiry, pins, hiding and blocking, the digests used for set reconciliation, the
 * display spacing, and the compact route catalogue the companion page picks routes from.
 * `chalkSync.ts` moves records between members over the meeting point.
 *
 * Everything from peers is validated field by field; nothing here throws on bad input.
 */
import { randomBytes } from './runtime';
import { sanitizeName } from './transport';

/** Record version (`v` of a message). Records of another version are refused. */
export const CHALK_RECORD_VERSION = 1;
/** Longest text, in code points (after sanitising). */
export const CHALK_TEXT_MAX = 40;
/** Messages one author may have on one route (the writer is told; receivers keep the newest). */
export const CHALK_MAX_PER_AUTHOR_ROUTE = 30;
/** Messages per route, from everyone. */
export const CHALK_MAX_PER_ROUTE = 200;
/** Messages one author may have in total (keeps one member from crowding out the rest). */
export const CHALK_MAX_PER_AUTHOR = 300;
/** Messages stored at most (all circles together). */
export const CHALK_MAX_STORED = 2000;
/** Pinned messages at most. */
export const CHALK_MAX_PINNED = 200;
/** Ids remembered as refused (deleted here, or from a hidden author), so relays do not bring them back. */
export const CHALK_MAX_GONE = 2000;
/** A message expires this long after it was written, unless the recipient pinned it. */
export const CHALK_TTL_MS = 90 * 24 * 3600 * 1000;
/** Written "in the future" by more than this (a wrong clock): refused. */
export const CHALK_FUTURE_SKEW_MS = 24 * 3600 * 1000;
/** Texts closer than this along the road are moved apart (or merged) for display. */
export const CHALK_MIN_SPACING_M = 15;
/** A text is moved at most this far to make room; beyond, it is merged into the one before. */
export const CHALK_MAX_SHIFT_M = 45;
/** Longest route a message can point into. */
export const CHALK_MAX_ROUTE_M = 1_000_000;

/** A tiny fixed set of chalk colours (drawn with theme-dependent tones). */
export const CHALK_STYLES = ['white', 'yellow', 'pink', 'blue', 'green'] as const;
export type ChalkStyle = (typeof CHALK_STYLES)[number];

export function isChalkStyle(v: unknown): v is ChalkStyle {
  return typeof v === 'string' && (CHALK_STYLES as readonly string[]).includes(v);
}

const MESSAGE_ID = /^[a-z0-9]{10,20}$/;
const MEMBER_ID = /^[a-z0-9]{8,24}$/;
/**
 * Routes with a shareable identity: the built-in ones and routes whose id is derived from their
 * content (imported GPX files, `routeId` in @freilauf/routes). A resampled copy (`…-20m`, shared
 * in a group ride) is the same road: its base id is used.
 */
const SHAREABLE_ROUTE_ID = /^(builtin-[a-z0-9-]{1,48}|route-[0-9a-z]{4,24})$/;

/** The route id messages and catalogues use (resampled copies map to their original). */
export function chalkRouteId(id: string): string | null {
  if (typeof id !== 'string') return null;
  const base = id.replace(/-\d+m$/, '');
  return SHAREABLE_ROUTE_ID.test(base) ? base : null;
}

export interface ChalkMessage {
  v: 1;
  /** Random, `[a-z0-9]{10,20}`: the identity used to reconcile. */
  id: string;
  /** Base id of the route (see `chalkRouteId`). */
  routeId: string;
  /** Distance along the route, metres (0.1 m). */
  atM: number;
  /** ≤ 40 code points, one line, no control characters, trimmed. */
  text: string;
  /** Author's name as they gave it (≤ 24 code points). */
  author: string;
  /** Author's member id in the circle (random per installation). */
  authorId: string;
  /** Author's clock, epoch ms. */
  createdAt: number;
  style?: ChalkStyle;
}

// Format characters (bidi overrides, invisible marks) and line/paragraph separators go, the
// zero-width joiner of emoji sequences stays.
const STRIP = /[\p{Cc}\p{Zl}\p{Zp}]|(?!‍)\p{Cf}/gu;

/** The text as stored and shown: one line, no control or format characters, ≤ 40 code points. */
export function sanitizeChalkText(text: unknown): string {
  if (typeof text !== 'string') return '';
  const flat = text
    .slice(0, 4 * CHALK_TEXT_MAX + 64)
    .replace(STRIP, ' ')
    .replace(/\s+/g, ' ');
  return [...flat.trim()].slice(0, CHALK_TEXT_MAX).join('').replace(/‍+$/, '').trim();
}

function finite(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

/**
 * Validates an untrusted record. Null when anything required is missing or out of bounds, when
 * it is expired (`now − createdAt > 90 days`) or written more than a day in the future.
 * An unknown style is dropped (shown in the default colour).
 */
export function sanitizeChalk(value: unknown, now: number): ChalkMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v['v'] !== CHALK_RECORD_VERSION) return null;
  const id = v['id'];
  const authorId = v['authorId'];
  if (typeof id !== 'string' || !MESSAGE_ID.test(id)) return null;
  if (typeof authorId !== 'string' || !MEMBER_ID.test(authorId)) return null;
  const routeId = typeof v['routeId'] === 'string' ? chalkRouteId(v['routeId']) : null;
  if (!routeId || v['routeId'] !== routeId) return null;
  if (!finite(v['atM'], 0, CHALK_MAX_ROUTE_M)) return null;
  const text = sanitizeChalkText(v['text']);
  if (text === '' || text !== v['text']) return null;
  const author = typeof v['author'] === 'string' ? sanitizeName(v['author']) : '';
  if (author === '') return null;
  const createdAt = v['createdAt'];
  if (!finite(createdAt, 0, 8.64e15) || !Number.isInteger(createdAt)) return null;
  if (createdAt > now + CHALK_FUTURE_SKEW_MS || now - createdAt > CHALK_TTL_MS) return null;
  const out: ChalkMessage = {
    v: 1,
    id,
    routeId,
    atM: Math.round(v['atM'] * 10) / 10,
    text,
    author,
    authorId,
    createdAt,
  };
  if (isChalkStyle(v['style']) && v['style'] !== 'white') out.style = v['style'];
  return out;
}

/** A random message id (14 chars of [a-z0-9]). */
export function chalkId(random: (n: number) => Uint8Array = randomBytes): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (const b of random(14)) out += alphabet[b % alphabet.length];
  return out;
}

export interface ChalkDraft {
  routeId: string;
  atM: number;
  text: string;
  style?: ChalkStyle;
}

export type ChalkDraftResult =
  | { ok: true; message: ChalkMessage }
  | { ok: false; reason: 'empty' | 'route' | 'position' | 'author' };

/** Builds the record for a message written here (the text is sanitised, the rest checked). */
export function draftChalk(
  draft: ChalkDraft,
  author: { name: string; memberId: string },
  now: number,
  random: (n: number) => Uint8Array = randomBytes,
): ChalkDraftResult {
  const text = sanitizeChalkText(draft.text);
  if (text === '') return { ok: false, reason: 'empty' };
  const routeId = chalkRouteId(draft.routeId);
  if (!routeId) return { ok: false, reason: 'route' };
  if (!finite(draft.atM, 0, CHALK_MAX_ROUTE_M)) return { ok: false, reason: 'position' };
  const name = sanitizeName(author.name) || 'Friend';
  if (!MEMBER_ID.test(author.memberId)) return { ok: false, reason: 'author' };
  const message: ChalkMessage = {
    v: 1,
    id: chalkId(random),
    routeId,
    atM: Math.round(draft.atM * 10) / 10,
    text,
    author: name,
    authorId: author.memberId,
    createdAt: Math.round(now),
  };
  if (draft.style && isChalkStyle(draft.style) && draft.style !== 'white') {
    message.style = draft.style;
  }
  return { ok: true, message };
}

// ─────────────────────────── digests (set reconciliation) ───────────────────────────

/** Ids are spread over this many buckets; a summary carries one hash per bucket. */
export const CHALK_BUCKETS = 16;

/** FNV-1a, 32 bit. */
export function fnv32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function chalkBucket(id: string): number {
  return fnv32(`b:${id}`) % CHALK_BUCKETS;
}

/** One 8-hex hash per bucket over the sorted ids in it ('00000000' for an empty bucket). */
export function chalkDigest(ids: Iterable<string>): string {
  const buckets: string[][] = Array.from({ length: CHALK_BUCKETS }, () => []);
  for (const id of ids) buckets[chalkBucket(id)]!.push(id);
  return buckets
    .map((b) => (b.length === 0 ? 0 : fnv32(b.sort().join('\n')) || 1))
    .map((h) => h.toString(16).padStart(8, '0'))
    .join('');
}

/** Buckets whose hashes differ between two digests (all of them if one is malformed). */
export function differingBuckets(a: string, b: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < CHALK_BUCKETS; i++) {
    if (a.slice(i * 8, i * 8 + 8) !== b.slice(i * 8, i * 8 + 8)) out.push(i);
  }
  return out;
}

// ─────────────────────────── the store ───────────────────────────

export interface ChalkEntry {
  m: ChalkMessage;
  /** The circle it belongs to (local circle id); messages never cross circles. */
  circle: string;
  /** Local clock: when it arrived (or was written). */
  receivedAt: number;
  /** Written on this installation. */
  own?: true;
  pinned?: true;
  hidden?: true;
  /** Names of the members whose apps confirmed having it (own messages; ≤ 12). */
  deliveredTo?: string[];
}

interface GoneId {
  id: string;
  circle: string;
  /** After this, the id would be refused as expired anyway. */
  until: number;
}

export interface BlockedAuthor {
  circle: string;
  authorId: string;
  name: string;
}

export interface ChalkBookData {
  v: 1;
  entries: ChalkEntry[];
  gone: GoneId[];
  blocked: BlockedAuthor[];
}

export type ChalkAcceptResult = 'added' | 'known' | 'refused';

/** Most authors hidden ("hide everything from this person") per installation. */
export const CHALK_MAX_BLOCKED = 200;

/**
 * All chalk messages this installation holds — its own and those of friends, also for routes it
 * does not have (it relays them: store and forward within the bounds). Every bound is enforced
 * on every insert by evicting the oldest unpinned message in the overfull scope (per author and
 * route, per route, per author, in total), so the newest win deterministically everywhere.
 */
export class ChalkBook {
  #entries = new Map<string, ChalkEntry>();
  #gone = new Map<string, GoneId>();
  #blocked: BlockedAuthor[] = [];
  #revision = 0;

  constructor(data?: ChalkBookData | null, now = Date.now()) {
    if (data) this.#load(data, now);
  }

  /** Increases on every change (for "save" and "send a new summary"). */
  get revision(): number {
    return this.#revision;
  }

  get size(): number {
    return this.#entries.size;
  }

  get blocked(): readonly BlockedAuthor[] {
    return this.#blocked;
  }

  get(id: string): ChalkEntry | null {
    return this.#entries.get(id) ?? null;
  }

  entries(): ChalkEntry[] {
    return [...this.#entries.values()];
  }

  isBlocked(circle: string, authorId: string): boolean {
    return this.#blocked.some((b) => b.circle === circle && b.authorId === authorId);
  }

  /** True when the id is refused here (deleted, or from a hidden author). */
  isGone(id: string): boolean {
    return this.#gone.has(id);
  }

  /**
   * Takes a message that arrived from the circle. Refused when invalid, expired, deleted here,
   * from a hidden author, or when the bounds keep newer messages instead.
   */
  accept(circle: string, raw: unknown, now: number): ChalkAcceptResult {
    const m = sanitizeChalk(raw, now);
    if (!m) return 'refused';
    const known = this.#entries.get(m.id);
    if (known) return known.circle === circle ? 'known' : 'refused';
    if (this.#gone.has(m.id)) return 'refused';
    if (this.isBlocked(circle, m.authorId)) {
      this.#markGone(m, circle);
      return 'refused';
    }
    return this.#insert({ m, circle, receivedAt: now }, now) ? 'added' : 'refused';
  }

  /** Adds a message written here. Refused when this author's limit on the route is reached. */
  addOwn(
    circle: string,
    message: ChalkMessage,
    now: number,
  ): { ok: true } | { ok: false; reason: 'limit' | 'invalid' } {
    const m = sanitizeChalk(message, now);
    if (!m) return { ok: false, reason: 'invalid' };
    const mine = this.#scope(
      (e) => e.circle === circle && e.m.authorId === m.authorId && e.m.routeId === m.routeId,
    );
    if (mine.length >= CHALK_MAX_PER_AUTHOR_ROUTE) return { ok: false, reason: 'limit' };
    const ok = this.#insert({ m, circle, receivedAt: now, own: true }, now);
    return ok ? { ok: true } : { ok: false, reason: 'limit' };
  }

  /** How many messages this author has on this route (for the "30 at most" note). */
  countBy(circle: string, authorId: string, routeId: string): number {
    return this.#scope(
      (e) => e.circle === circle && e.m.authorId === authorId && e.m.routeId === routeId,
    ).length;
  }

  /** What is offered to other members of `circle`: held, not expired. */
  relayable(circle: string, now: number): ChalkMessage[] {
    const out: ChalkMessage[] = [];
    for (const e of this.#entries.values()) {
      if (e.circle === circle && now - e.m.createdAt <= CHALK_TTL_MS) out.push(e.m);
    }
    return out;
  }

  /** Ids the circle should not send here: held, or refused (deleted / hidden author). */
  knownIds(circle: string, now: number): string[] {
    const ids = this.relayable(circle, now).map((m) => m.id);
    for (const g of this.#gone.values()) if (g.circle === circle) ids.push(g.id);
    return ids;
  }

  /**
   * Messages to show on a route (any circle): not hidden, not from a hidden author, not expired
   * unless pinned. Sorted along the route.
   */
  forRoute(routeId: string, now: number, opts: { includeHidden?: boolean } = {}): ChalkEntry[] {
    const base = chalkRouteId(routeId);
    if (!base) return [];
    const out: ChalkEntry[] = [];
    for (const e of this.#entries.values()) {
      if (e.m.routeId !== base) continue;
      if (!opts.includeHidden && e.hidden) continue;
      if (!e.pinned && now - e.m.createdAt > CHALK_TTL_MS) continue;
      out.push(e);
    }
    return out.sort((a, b) => a.m.atM - b.m.atM || a.m.createdAt - b.m.createdAt);
  }

  setPinned(id: string, pinned: boolean): boolean {
    const e = this.#entries.get(id);
    if (!e) return false;
    if (pinned && !e.pinned) {
      if (this.#scope((x) => x.pinned === true).length >= CHALK_MAX_PINNED) return false;
      e.pinned = true;
    } else if (!pinned && e.pinned) delete e.pinned;
    else return true;
    this.#revision++;
    return true;
  }

  setHidden(id: string, hidden: boolean): boolean {
    const e = this.#entries.get(id);
    if (!e) return false;
    if (hidden === (e.hidden === true)) return true;
    if (hidden) e.hidden = true;
    else delete e.hidden;
    this.#revision++;
    return true;
  }

  /** Deletes it here; the id is remembered so other members do not bring it back. */
  remove(id: string): boolean {
    const e = this.#entries.get(id);
    if (!e) return false;
    this.#entries.delete(id);
    this.#markGone(e.m, e.circle);
    this.#revision++;
    return true;
  }

  /** "Hide everything from this person" (in that circle): their messages go, and stay away. */
  blockAuthor(circle: string, authorId: string, name: string): void {
    if (!MEMBER_ID.test(authorId)) return;
    if (!this.isBlocked(circle, authorId)) {
      this.#blocked.push({ circle, authorId, name: sanitizeName(name) || 'Friend' });
      if (this.#blocked.length > CHALK_MAX_BLOCKED) this.#blocked.shift();
    }
    for (const e of [...this.#entries.values()]) {
      if (e.circle === circle && e.m.authorId === authorId && !e.own) {
        this.#entries.delete(e.m.id);
        this.#markGone(e.m, circle);
      }
    }
    this.#revision++;
  }

  /** Lets an author's new messages in again (deleted ones stay deleted). */
  unblockAuthor(circle: string, authorId: string): void {
    const before = this.#blocked.length;
    this.#blocked = this.#blocked.filter((b) => !(b.circle === circle && b.authorId === authorId));
    if (this.#blocked.length !== before) this.#revision++;
  }

  /** A member's app confirmed having these (own messages only). */
  markDelivered(ids: readonly string[], name: string): boolean {
    let changed = false;
    const who = sanitizeName(name) || 'Friend';
    for (const id of ids) {
      const e = this.#entries.get(id);
      if (!e?.own) continue;
      const list = e.deliveredTo ?? [];
      if (list.includes(who) || list.length >= 12) continue;
      e.deliveredTo = [...list, who];
      changed = true;
    }
    if (changed) this.#revision++;
    return changed;
  }

  /** Forgets everything of a circle that was left. */
  forgetCircle(circle: string): void {
    for (const e of [...this.#entries.values()])
      if (e.circle === circle) this.#entries.delete(e.m.id);
    for (const g of [...this.#gone.values()]) if (g.circle === circle) this.#gone.delete(g.id);
    this.#blocked = this.#blocked.filter((b) => b.circle !== circle);
    this.#revision++;
  }

  /** Drops expired messages (pinned ones stay) and refused ids past their expiry. */
  prune(now: number): void {
    let changed = false;
    for (const e of [...this.#entries.values()]) {
      if (!e.pinned && now - e.m.createdAt > CHALK_TTL_MS) {
        this.#entries.delete(e.m.id);
        changed = true;
      }
    }
    for (const g of [...this.#gone.values()]) {
      if (g.until < now) {
        this.#gone.delete(g.id);
        changed = true;
      }
    }
    if (changed) this.#revision++;
  }

  toJSON(): ChalkBookData {
    return {
      v: 1,
      entries: [...this.#entries.values()],
      gone: [...this.#gone.values()],
      blocked: this.#blocked,
    };
  }

  // ── internals ──

  #scope(pred: (e: ChalkEntry) => boolean): ChalkEntry[] {
    const out: ChalkEntry[] = [];
    for (const e of this.#entries.values()) if (pred(e)) out.push(e);
    return out;
  }

  #markGone(m: ChalkMessage, circle: string): void {
    this.#gone.delete(m.id);
    this.#gone.set(m.id, { id: m.id, circle, until: m.createdAt + CHALK_TTL_MS });
    while (this.#gone.size > CHALK_MAX_GONE) {
      const first = this.#gone.keys().next().value;
      if (first === undefined) break;
      this.#gone.delete(first);
    }
  }

  /** Inserts, then evicts to satisfy the bounds. False when the new entry itself had to go. */
  #insert(entry: ChalkEntry, now: number): boolean {
    this.prune(now);
    this.#entries.set(entry.m.id, entry);
    const { m, circle } = entry;
    const scopes: [(e: ChalkEntry) => boolean, number][] = [
      [
        (e) => e.circle === circle && e.m.authorId === m.authorId && e.m.routeId === m.routeId,
        CHALK_MAX_PER_AUTHOR_ROUTE,
      ],
      [(e) => e.m.routeId === m.routeId, CHALK_MAX_PER_ROUTE],
      [(e) => e.circle === circle && e.m.authorId === m.authorId, CHALK_MAX_PER_AUTHOR],
      [() => true, CHALK_MAX_STORED],
    ];
    for (const [pred, max] of scopes) {
      const inScope = this.#scope(pred);
      if (inScope.length <= max) continue;
      // Oldest first; pinned ones never go (if only pinned are left, the new one goes).
      const removable = inScope
        .filter((e) => !e.pinned || e === entry)
        .sort((a, b) => a.m.createdAt - b.m.createdAt || (a.m.id < b.m.id ? -1 : 1));
      for (const e of removable.slice(0, inScope.length - max)) this.#entries.delete(e.m.id);
    }
    this.#revision++;
    return this.#entries.get(m.id) === entry;
  }

  #load(data: ChalkBookData, now: number): void {
    if (typeof data !== 'object' || data === null || data.v !== 1) return;
    const entries = Array.isArray(data.entries) ? data.entries : [];
    for (const raw of entries.slice(0, CHALK_MAX_STORED)) {
      if (typeof raw !== 'object' || raw === null) continue;
      const r = raw as unknown as Record<string, unknown>;
      const circle = r['circle'];
      if (typeof circle !== 'string' || !/^[a-z0-9]{1,24}$/.test(circle)) continue;
      const pinned = r['pinned'] === true;
      // A pinned message is kept past its expiry: validate it as of its own time.
      const mRaw = r['m'] as Record<string, unknown> | undefined;
      const at = pinned && typeof mRaw?.['createdAt'] === 'number' ? mRaw['createdAt'] : now;
      const m = sanitizeChalk(mRaw, at);
      if (!m || this.#entries.has(m.id)) continue;
      const e: ChalkEntry = {
        m,
        circle,
        receivedAt: typeof r['receivedAt'] === 'number' ? r['receivedAt'] : now,
      };
      if (r['own'] === true) e.own = true;
      if (pinned) e.pinned = true;
      if (r['hidden'] === true) e.hidden = true;
      if (Array.isArray(r['deliveredTo'])) {
        const names = r['deliveredTo']
          .filter((n): n is string => typeof n === 'string')
          .map((n) => sanitizeName(n))
          .filter(Boolean)
          .slice(0, 12);
        if (names.length > 0) e.deliveredTo = names;
      }
      this.#entries.set(m.id, e);
    }
    for (const g of Array.isArray(data.gone) ? data.gone.slice(-CHALK_MAX_GONE) : []) {
      if (
        g &&
        typeof g.id === 'string' &&
        MESSAGE_ID.test(g.id) &&
        typeof g.circle === 'string' &&
        typeof g.until === 'number' &&
        g.until >= now
      ) {
        this.#gone.set(g.id, { id: g.id, circle: g.circle, until: g.until });
      }
    }
    for (const b of Array.isArray(data.blocked) ? data.blocked.slice(-CHALK_MAX_BLOCKED) : []) {
      if (
        b &&
        typeof b.circle === 'string' &&
        typeof b.authorId === 'string' &&
        MEMBER_ID.test(b.authorId)
      ) {
        this.#blocked.push({
          circle: b.circle,
          authorId: b.authorId,
          name: sanitizeName(typeof b.name === 'string' ? b.name : '') || 'Friend',
        });
      }
    }
  }
}

/** Reads what `JSON.stringify(book)` wrote; anything malformed is dropped. */
export function parseChalkBook(raw: string | null, now: number): ChalkBook {
  if (!raw) return new ChalkBook(null, now);
  try {
    return new ChalkBook(JSON.parse(raw) as ChalkBookData, now);
  } catch {
    return new ChalkBook(null, now);
  }
}

// ─────────────────────────── display spacing ───────────────────────────

export interface ChalkPlacement<T> {
  /** Where it is drawn along the route (m): its own place, or moved forward to make room. */
  atM: number;
  /** The first message at this place, and any merged into it (crowded spots). */
  items: T[];
}

/**
 * Spaces messages along a route so their texts never overlap: one closer than `spacingM` to the
 * previous one is moved forward to `spacingM` after it, unless that is more than `maxShiftM`
 * away from its own place (or past the end of a point-to-point route) — then it is merged into
 * the previous one ("+2 more"). Deterministic: sorted by place, then time written, then id.
 */
export function layoutChalk<T extends { id: string; atM: number; createdAt: number }>(
  items: readonly T[],
  opts: { lengthM: number; loop: boolean; spacingM?: number; maxShiftM?: number },
): ChalkPlacement<T>[] {
  const spacing = opts.spacingM ?? CHALK_MIN_SPACING_M;
  const maxShift = opts.maxShiftM ?? CHALK_MAX_SHIFT_M;
  const length = Math.max(0, opts.lengthM);
  const sorted = items
    .filter((m) => Number.isFinite(m.atM) && m.atM >= 0 && m.atM <= length + 0.5)
    .sort((a, b) => a.atM - b.atM || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  const out: ChalkPlacement<T>[] = [];
  for (const m of sorted) {
    const at = Math.min(m.atM, length);
    const last = out.at(-1);
    if (!last || at >= last.atM + spacing) {
      out.push({ atM: at, items: [m] });
      continue;
    }
    const moved = last.atM + spacing;
    if (moved - at <= maxShift && moved <= length) out.push({ atM: moved, items: [m] });
    else last.items.push(m);
  }
  // On a loop the last text may run into the first one across the start line.
  if (opts.loop && out.length > 1 && length > 0) {
    const first = out[0]!;
    const last = out.at(-1)!;
    if (first.atM + length - last.atM < spacing) {
      out.pop();
      first.items.push(...last.items);
    }
  }
  return out;
}

// ─────────────────────────── the route catalogue ───────────────────────────

/** Routes one member offers to the companion pages of the circle. */
export const ROUTE_CATALOGUE_MAX = 30;
/** Points of a catalogue profile. */
export const ROUTE_PROFILE_POINTS = 200;
const PROFILE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const PROFILE_LEVELS = 64 * 64;
const MAX_ROUTE_NAME = 48;

export interface RouteCatalogueEntry {
  id: string;
  name: string;
  lengthM: number;
  loop: boolean;
  /** Elevations (m) at evenly spaced points from start to finish, 2…200 of them. */
  profile: number[];
}

/** Evenly resamples elevations to at most `points` (linear interpolation). */
export function downsampleProfile(
  values: readonly number[],
  points = ROUTE_PROFILE_POINTS,
): number[] {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length <= points) return clean.map((v) => Math.round(v * 10) / 10);
  const out: number[] = [];
  for (let i = 0; i < points; i++) {
    const f = (i / (points - 1)) * (clean.length - 1);
    const j = Math.min(clean.length - 2, Math.floor(f));
    const v = clean[j]! + (clean[j + 1]! - clean[j]!) * (f - j);
    out.push(Math.round(v * 10) / 10);
  }
  return out;
}

interface WireRoute {
  id: string;
  n: string;
  l: number;
  o?: 1;
  e0: number;
  es: number;
  p: string;
}

/** A route as it goes on the wire: the profile as 2 symbols (12 bits) per point. */
export function encodeCatalogueRoute(r: RouteCatalogueEntry): WireRoute | null {
  const id = chalkRouteId(r.id);
  const name = sanitizeName(r.name, MAX_ROUTE_NAME);
  if (!id || !name || !finite(r.lengthM, 1, CHALK_MAX_ROUTE_M)) return null;
  const prof = downsampleProfile(r.profile);
  if (prof.length < 2) return null;
  const lo = Math.floor(Math.min(...prof));
  const hi = Math.max(...prof);
  const es = Math.max(0.1, Math.ceil(((hi - lo) / (PROFILE_LEVELS - 1)) * 10) / 10);
  let p = '';
  for (const e of prof) {
    const q = Math.max(0, Math.min(PROFILE_LEVELS - 1, Math.round((e - lo) / es)));
    p += PROFILE_ALPHABET[q >> 6]! + PROFILE_ALPHABET[q & 63]!;
  }
  return {
    id,
    n: name,
    l: Math.round(r.lengthM),
    ...(r.loop ? { o: 1 as const } : {}),
    e0: lo,
    es,
    p,
  };
}

export function decodeCatalogueRoute(value: unknown): RouteCatalogueEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = typeof v['id'] === 'string' ? chalkRouteId(v['id']) : null;
  const name = typeof v['n'] === 'string' ? sanitizeName(v['n'], MAX_ROUTE_NAME) : '';
  if (!id || id !== v['id'] || !name) return null;
  if (!finite(v['l'], 1, CHALK_MAX_ROUTE_M)) return null;
  if (!finite(v['e0'], -1000, 10_000) || !finite(v['es'], 0.1, 10)) return null;
  const p = v['p'];
  if (
    typeof p !== 'string' ||
    p.length < 4 ||
    p.length > 2 * ROUTE_PROFILE_POINTS ||
    p.length % 2
  ) {
    return null;
  }
  const profile: number[] = [];
  for (let i = 0; i < p.length; i += 2) {
    const hi = PROFILE_ALPHABET.indexOf(p[i]!);
    const lo = PROFILE_ALPHABET.indexOf(p[i + 1]!);
    if (hi < 0 || lo < 0) return null;
    profile.push(Math.round((v['e0'] + ((hi << 6) | lo) * v['es']) * 10) / 10);
  }
  return { id, name, lengthM: Math.round(v['l']), loop: v['o'] === 1, profile };
}

/** The sync engine's view of one circle in a ChalkBook (an app). */
export function bookSyncStore(book: ChalkBook, circle: string) {
  return {
    get revision(): number {
      return book.revision;
    },
    relayable: (now: number) => book.relayable(circle, now),
    knownIds: (now: number) => book.knownIds(circle, now),
    accept: (raw: unknown, now: number) => book.accept(circle, raw, now),
  };
}

// ─────────────────────────── a companion page's outbox ───────────────────────────

/** Messages a phone keeps at most (its own; others' messages are never stored on a phone). */
export const CHALK_OUTBOX_MAX = 300;

export interface OutboxEntry {
  m: ChalkMessage;
  /** Apps that confirmed having it: member id and name (≤ 12). */
  confirmed: { memberId: string; name: string }[];
}

/**
 * What a companion page wrote, kept on the phone until it expires: offered to every rider app the
 * page meets until that app confirmed it. "Waiting to be delivered" = confirmed by nobody yet.
 */
export class ChalkOutbox {
  #entries: OutboxEntry[] = [];
  #revision = 0;

  constructor(raw?: unknown, now = Date.now()) {
    if (!Array.isArray(raw)) return;
    for (const r of raw.slice(-CHALK_OUTBOX_MAX)) {
      if (typeof r !== 'object' || r === null) continue;
      const e = r as Record<string, unknown>;
      const m = sanitizeChalk(e['m'], now);
      if (!m || this.#entries.some((x) => x.m.id === m.id)) continue;
      const confirmed = Array.isArray(e['confirmed'])
        ? (e['confirmed'] as unknown[])
            .filter(
              (c): c is { memberId: string; name: string } =>
                typeof c === 'object' &&
                c !== null &&
                typeof (c as { memberId?: unknown }).memberId === 'string' &&
                MEMBER_ID.test((c as { memberId: string }).memberId) &&
                typeof (c as { name?: unknown }).name === 'string',
            )
            .slice(0, 12)
            .map((c) => ({ memberId: c.memberId, name: sanitizeName(c.name) || 'Friend' }))
        : [];
      this.#entries.push({ m, confirmed });
    }
  }

  get revision(): number {
    return this.#revision;
  }

  list(now: number): OutboxEntry[] {
    return this.#entries.filter((e) => now - e.m.createdAt <= CHALK_TTL_MS);
  }

  add(
    message: ChalkMessage,
    now: number,
  ): { ok: true } | { ok: false; reason: 'limit' | 'invalid' } {
    const m = sanitizeChalk(message, now);
    if (!m) return { ok: false, reason: 'invalid' };
    this.prune(now);
    const sameRoute = this.#entries.filter(
      (e) => e.m.routeId === m.routeId && e.m.authorId === m.authorId,
    );
    if (sameRoute.length >= CHALK_MAX_PER_AUTHOR_ROUTE) return { ok: false, reason: 'limit' };
    this.#entries.push({ m, confirmed: [] });
    if (this.#entries.length > CHALK_OUTBOX_MAX) this.#entries.shift();
    this.#revision++;
    return { ok: true };
  }

  remove(id: string): void {
    const before = this.#entries.length;
    this.#entries = this.#entries.filter((e) => e.m.id !== id);
    if (this.#entries.length !== before) this.#revision++;
  }

  /** An app confirmed these. True when something changed. */
  confirm(ids: readonly string[], memberId: string, name: string): boolean {
    let changed = false;
    for (const e of this.#entries) {
      if (!ids.includes(e.m.id) || e.confirmed.some((c) => c.memberId === memberId)) continue;
      if (e.confirmed.length >= 12) continue;
      e.confirmed.push({ memberId, name: sanitizeName(name) || 'Friend' });
      changed = true;
    }
    if (changed) this.#revision++;
    return changed;
  }

  prune(now: number): void {
    const before = this.#entries.length;
    this.#entries = this.#entries.filter((e) => now - e.m.createdAt <= CHALK_TTL_MS);
    if (this.#entries.length !== before) this.#revision++;
  }

  /** The engine's view: offer everything not expired; never accept others' messages. */
  syncStore() {
    return {
      get revision(): number {
        return 0;
      },
      relayable: (now: number) => this.list(now).map((e) => e.m),
      knownIds: () => [] as string[],
      accept: (): ChalkAcceptResult => 'refused',
      confirmedBy: (id: string) =>
        this.#entries.find((e) => e.m.id === id)?.confirmed.map((c) => c.memberId) ?? [],
    };
  }

  toJSON(): OutboxEntry[] {
    return this.#entries;
  }
}
