/**
 * Friends' circles, the meeting point and cheers — the app-side logic that needs no network
 * (docs/companion.md, ADR 0013). Pure and clock-free where it can be (unit-tested in
 * companion.test.ts); `main/companionService.ts` wires it to @freilauf/p2p.
 */
import {
  CHEER_LABELS,
  generateCircleSecret,
  generateMemberId,
  isCheerKind,
  normaliseCircle,
  sanitizeName,
  type CheerKind,
  type Circle,
  type LocalPresence,
  type MeetingPointMember,
  type PresenceRideMode,
} from '@freilauf/p2p';
import type { KeyValueStorage } from './workoutLibrary';

// ─────────────────────────── stored circles and switches ───────────────────────────

export const COMPANION_STORAGE_KEY = 'freilauf.companion.v1';
/** More would only clutter the UI; one default circle is the normal case. */
export const MAX_CIRCLES = 8;

export interface CompanionPrefs {
  /** "Show friends when I'm riding": join the meeting point while the app is open. */
  presence: boolean;
  /** "Let friends join or watch my rides": announce a group ride's invite, open watch rooms. */
  allowWatch: boolean;
  /** Cheers are not shown (still counted for the summary). */
  muteCheers: boolean;
  /** Chalk messages are drawn on the road (ADR 0014). They are still received and passed on. */
  showChalk: boolean;
}

export const DEFAULT_COMPANION_PREFS: CompanionPrefs = {
  presence: false,
  allowWatch: false,
  muteCheers: false,
  showChalk: true,
};

export interface StoredCircle extends Circle {
  /** Local id (the first symbols of the secret are not used: ids may show up in logs). */
  id: string;
  createdAt: number;
}

export interface CompanionData {
  v: 1;
  /** This installation's member id in every meeting point (random, never leaves the circles). */
  memberId: string;
  circles: StoredCircle[];
  activeId: string | null;
  prefs: CompanionPrefs;
}

function emptyData(): CompanionData {
  return {
    v: 1,
    memberId: generateMemberId(),
    circles: [],
    activeId: null,
    prefs: { ...DEFAULT_COMPANION_PREFS },
  };
}

/** Reads what `saveCompanionData` wrote; anything malformed is dropped, never trusted. */
export function parseCompanionData(raw: string | null): CompanionData {
  const data = emptyData();
  if (!raw) return data;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return data;
  }
  if (typeof value !== 'object' || value === null) return data;
  const v = value as Record<string, unknown>;
  if (typeof v['memberId'] === 'string' && /^[a-z0-9]{8,24}$/.test(v['memberId'])) {
    data.memberId = v['memberId'];
  }
  if (Array.isArray(v['circles'])) {
    for (const c of v['circles'].slice(0, MAX_CIRCLES)) {
      if (typeof c !== 'object' || c === null) continue;
      const r = c as Record<string, unknown>;
      if (typeof r['id'] !== 'string' || !/^[a-z0-9]{4,24}$/.test(r['id'])) continue;
      if (typeof r['secret'] !== 'string' || typeof r['name'] !== 'string') continue;
      try {
        const circle = normaliseCircle({
          name: r['name'],
          secret: r['secret'],
          ...(Array.isArray(r['relayUrls'])
            ? { relayUrls: r['relayUrls'].filter((u): u is string => typeof u === 'string') }
            : {}),
          ...(typeof r['signallingUrl'] === 'string' ? { signallingUrl: r['signallingUrl'] } : {}),
        });
        if (data.circles.some((x) => x.secret === circle.secret || x.id === r['id'])) continue;
        data.circles.push({
          ...circle,
          id: r['id'],
          createdAt: typeof r['createdAt'] === 'number' ? r['createdAt'] : 0,
        });
      } catch {
        // an invalid secret: skip the circle
      }
    }
  }
  const active = v['activeId'];
  data.activeId =
    typeof active === 'string' && data.circles.some((c) => c.id === active)
      ? active
      : (data.circles[0]?.id ?? null);
  const prefs = v['prefs'];
  if (typeof prefs === 'object' && prefs !== null) {
    const p = prefs as Record<string, unknown>;
    for (const key of ['presence', 'allowWatch', 'muteCheers', 'showChalk'] as const) {
      if (typeof p[key] === 'boolean') data.prefs[key] = p[key];
    }
  }
  return data;
}

export class CompanionStore {
  readonly #storage: KeyValueStorage | null;
  #data: CompanionData;

  constructor(storage: KeyValueStorage | null) {
    this.#storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(COMPANION_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    this.#data = parseCompanionData(raw);
    if (!raw) this.#save(); // keeps the member id stable from the first start
  }

  get data(): CompanionData {
    return this.#data;
  }

  get active(): StoredCircle | null {
    return this.#data.circles.find((c) => c.id === this.#data.activeId) ?? null;
  }

  /** Adds a circle (or returns the one with that secret) and makes it the active one. */
  add(circle: Circle, now: number): StoredCircle | 'too-many' {
    const clean = normaliseCircle(circle);
    const existing = this.#data.circles.find((c) => c.secret === clean.secret);
    if (existing) {
      this.#data = { ...this.#data, activeId: existing.id };
      this.#save();
      return existing;
    }
    if (this.#data.circles.length >= MAX_CIRCLES) return 'too-many';
    const stored: StoredCircle = { ...clean, id: generateMemberId().slice(0, 10), createdAt: now };
    this.#data = { ...this.#data, circles: [...this.#data.circles, stored], activeId: stored.id };
    this.#save();
    return stored;
  }

  remove(id: string): void {
    const circles = this.#data.circles.filter((c) => c.id !== id);
    const activeId = this.#data.activeId === id ? (circles[0]?.id ?? null) : this.#data.activeId;
    // Leaving the last circle switches the meeting point off: nothing to show it to.
    const prefs =
      circles.length === 0 ? { ...this.#data.prefs, presence: false } : this.#data.prefs;
    this.#data = { ...this.#data, circles, activeId, prefs };
    this.#save();
  }

  setActive(id: string): void {
    if (!this.#data.circles.some((c) => c.id === id)) return;
    this.#data = { ...this.#data, activeId: id };
    this.#save();
  }

  setPrefs(patch: Partial<CompanionPrefs>): void {
    this.#data = { ...this.#data, prefs: { ...this.#data.prefs, ...patch } };
    this.#save();
  }

  #save(): void {
    try {
      this.#storage?.setItem(COMPANION_STORAGE_KEY, JSON.stringify(this.#data));
    } catch {
      // storage full or denied: kept in memory for this session
    }
  }
}

/** A new circle with a fresh secret; the own server / relays from Settings → Group if set. */
export function newCircle(
  name: string,
  group: { useOwnServer: boolean; signallingUrl: string; relayUrls: readonly string[] },
  defaultRelays: readonly string[],
): Circle {
  const custom =
    group.relayUrls.length > 0 &&
    (group.relayUrls.length !== defaultRelays.length ||
      group.relayUrls.some((u, i) => u !== defaultRelays[i]));
  return normaliseCircle({
    name: sanitizeName(name, 40) || 'Friends',
    secret: generateCircleSecret(),
    ...(custom ? { relayUrls: [...group.relayUrls] } : {}),
    ...(group.useOwnServer && group.signallingUrl.trim()
      ? { signallingUrl: group.signallingUrl.trim() }
      : {}),
  });
}

// ─────────────────────────── what the local member announces ───────────────────────────

export interface PresenceContext {
  /** riding or paused (a ride is under way). */
  riding: boolean;
  /** Local clock: when the ride (or the idle phase) began. */
  since: number;
  mode: PresenceRideMode;
  route: { name: string; lengthM: number } | null;
  /** The group ride's invite, when in one. */
  groupInvite: string | null;
  /** The room opened for friends to watch a solo ride, when open. */
  watchInvite: string | null;
  allowWatch: boolean;
}

export function presenceFor(ctx: PresenceContext): LocalPresence {
  const invite = ctx.allowWatch ? (ctx.groupInvite ?? ctx.watchInvite) : null;
  return {
    state: ctx.riding ? 'riding' : 'idle',
    since: ctx.since,
    ...(ctx.riding ? { mode: ctx.mode } : {}),
    ...(ctx.riding && ctx.route ? { route: ctx.route } : {}),
    ...(invite ? { invite, ...(ctx.groupInvite ? { join: true } : {}) } : {}),
    ...(ctx.allowWatch && (ctx.riding || ctx.groupInvite) ? { watch: true } : {}),
  };
}

// ─────────────────────────── the meeting point list ───────────────────────────

const MODE_LABEL: Record<PresenceRideMode, string> = {
  free: 'Free ride',
  route: 'Route',
  workout: 'Workout',
  rumble: 'Freilauf Rumble',
  group: 'Group ride',
};

/** "3 min", "1 h 05 min". */
export function formatSince(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

export interface MeetingPointRow {
  id: string;
  name: string;
  phone: boolean;
  riding: boolean;
  /** "Riding · 23 min", "Online", "Watching on a phone". */
  status: string;
  /** "Route · Alpe 13.8 km", "Group ride", '' */
  detail: string;
  /** Ride along: a group ride's invite is announced and this app could join it now. */
  canJoin: boolean;
  /** Watch: the member rides and lets friends watch. */
  canWatch: boolean;
}

export function meetingPointRows(
  members: readonly MeetingPointMember[],
  now: number,
  local: { riding: boolean; inGroup: boolean },
): MeetingPointRow[] {
  return members.map((m) => {
    const riding = m.state === 'riding';
    const mode = m.mode ? MODE_LABEL[m.mode] : riding ? 'Riding' : '';
    const route = m.route ? `${m.route.name} ${(m.route.lengthM / 1000).toFixed(1)} km` : '';
    return {
      id: m.id,
      name: m.name,
      phone: m.phone === true,
      riding,
      status: riding
        ? `Riding · ${formatSince(now - m.since)}`
        : m.phone
          ? 'Online on a phone'
          : `Online · ${formatSince(now - m.since)}`,
      detail: riding ? [mode, route].filter(Boolean).join(' · ') : '',
      canJoin: m.join === true && m.invite !== undefined && !local.riding && !local.inGroup,
      canWatch: riding && (m.watch === true || m.invite !== undefined) && !m.phone && !local.riding,
    };
  });
}

// ─────────────────────────── cheers: display throttle and tally ───────────────────────────

/** A bubble stays this long. */
export const CHEER_BUBBLE_MS = 3_200;
/** At most one new bubble this often; the rest wait (or are merged). */
export const CHEER_DISPLAY_GAP_MS = 1_500;
/** Bubbles waiting at most; further cheers add to the last one ("×3"). */
export const CHEER_QUEUE_MAX = 3;

export interface CheerBubble {
  id: number;
  kind: CheerKind;
  emoji: string;
  text: string;
  from: string;
  /** More than one cheer merged into this bubble. */
  count: number;
  shownAt: number;
  /** From the public board: nobody's name ("Someone cheers you on"). */
  anonymous?: true;
}

/** Anonymous cheers (public board, ADR 0016): at most one new bubble this often, merged. */
export const PUBLIC_CHEER_GAP_MS = 5_000;
export const PUBLIC_CHEER_FROM = 'Someone';
export const PUBLIC_CHEER_TEXT = 'cheers you on';

export interface CheerTally {
  count: number;
  /** Senders in order of their first cheer (at most 12 kept). */
  names: string[];
}

/**
 * Receives cheers, shows them one at a time (throttled), and counts them for the ride summary.
 * Muted: nothing is shown, the count goes on.
 */
export class CheerFeed {
  #queue: Omit<CheerBubble, 'shownAt'>[] = [];
  #current: CheerBubble | null = null;
  #lastShownAt = -Infinity;
  #nextId = 1;
  #tally: CheerTally = { count: 0, names: [] };
  #publicCount = 0;
  #lastPublicAt = -Infinity;
  muted = false;

  /**
   * An anonymous cheer from the public board: counted on its own; shown as "Someone cheers you
   * on", at most one new bubble per 5 s — more merge into the one waiting or on screen (×3).
   */
  pushAnonymous(kind: string, now: number): void {
    if (!isCheerKind(kind)) return;
    this.#publicCount += 1;
    if (this.muted) return;
    const cur = this.#current;
    if (cur?.anonymous && now - cur.shownAt < CHEER_BUBBLE_MS) {
      this.#current = { ...cur, count: cur.count + 1 };
      return;
    }
    const waiting = this.#queue.find((q) => q.anonymous);
    if (waiting) {
      waiting.count += 1;
      return;
    }
    const label = CHEER_LABELS[kind];
    if (this.#queue.length >= CHEER_QUEUE_MAX) {
      const last = this.#queue.at(-1);
      if (last) last.count += 1;
      return;
    }
    this.#queue.push({
      id: this.#nextId++,
      kind,
      emoji: label.emoji,
      text: PUBLIC_CHEER_TEXT,
      from: PUBLIC_CHEER_FROM,
      count: 1,
      anonymous: true,
    });
    this.tick(now);
  }

  /** Anonymous cheers of the ride so far (the summary counts them apart from friends'). */
  get publicCount(): number {
    return this.#publicCount;
  }

  push(cheer: { kind: string; fromName: string }, now: number): void {
    if (!isCheerKind(cheer.kind)) return;
    const from = sanitizeName(cheer.fromName) || 'Friend';
    this.#tally = {
      count: this.#tally.count + 1,
      names:
        this.#tally.names.includes(from) || this.#tally.names.length >= 12
          ? this.#tally.names
          : [...this.#tally.names, from],
    };
    if (this.muted) return;
    const label = CHEER_LABELS[cheer.kind];
    const last = this.#queue.at(-1);
    if (this.#queue.length >= CHEER_QUEUE_MAX && last) {
      last.count += 1;
      return;
    }
    this.#queue.push({ id: this.#nextId++, kind: cheer.kind, ...label, from, count: 1 });
    this.tick(now);
  }

  /** Advances the display; returns the bubble to show now (null: none). */
  tick(now: number): CheerBubble | null {
    if (this.#current && now - this.#current.shownAt >= CHEER_BUBBLE_MS) this.#current = null;
    const head = this.#queue[0];
    if (
      head &&
      now - this.#lastShownAt >= CHEER_DISPLAY_GAP_MS &&
      (!head.anonymous || now - this.#lastPublicAt >= PUBLIC_CHEER_GAP_MS)
    ) {
      this.#queue.shift();
      this.#current = { ...head, shownAt: now };
      this.#lastShownAt = now;
      if (head.anonymous) this.#lastPublicAt = now;
    }
    if (this.muted) {
      this.#current = null;
      this.#queue = [];
    }
    return this.#current;
  }

  get current(): CheerBubble | null {
    return this.#current;
  }

  get tally(): CheerTally {
    return this.#tally;
  }

  /** A new ride: the count starts over. */
  reset(): void {
    this.#tally = { count: 0, names: [] };
    this.#publicCount = 0;
    this.#queue = [];
    this.#current = null;
  }
}

/** "7 cheers from Anna, Ben", "1 cheer from Anna", "12 cheers from Anna, Ben, Cleo and 2 more". */
export function cheerSummary(tally: CheerTally | null | undefined): string | null {
  if (!tally || tally.count <= 0) return null;
  const shown = tally.names.slice(0, 3);
  const more = tally.names.length - shown.length;
  const who =
    shown.length === 0 ? '' : ` from ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `${tally.count} ${tally.count === 1 ? 'cheer' : 'cheers'}${who}`;
}

/** "3 anonymous cheers from the public board" (ADR 0016). */
export function publicCheerSummary(count: number | null | undefined): string | null {
  if (!count || count <= 0) return null;
  return `${count} anonymous ${count === 1 ? 'cheer' : 'cheers'} from the public board`;
}

/** "2 watching" / "Anna is watching" for the ride view. */
export function watchingLabel(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is watching`;
  return `${names.length} watching`;
}
