/**
 * The recap block of a ride (RecordedRide.recap, docs/wrap.md): counters only, collected while
 * riding and written once with the finished ride. Pure: no DOM, no timers.
 *
 *  - RecapTally: the ride controller's counters (Rumble hits and items, power-ups).
 *  - buildRecap: assembles the block from what the controller and the app know at the finish.
 *  - readRecap: reads a stored block back defensively (old, newer or damaged files).
 *  - companyNames: which co-riders may be named (contacts only; the rest are counted).
 */
import type { RideRecap } from '@freilauf/session';
import { RIDE_RECAP_VERSION } from '@freilauf/session';

/** Names kept per list (cheers, co-riders). */
export const MAX_RECAP_NAMES = 12;
/** Characters kept per name and for the route name. */
export const MAX_RECAP_NAME_LENGTH = 40;
export const MAX_ROUTE_NAME_LENGTH = 80;
/** Item kinds kept in the per-kind counts. */
const MAX_ITEM_KINDS = 32;
const MAX_COUNT = 100_000;

/** Counts what happens in one ride's Rumble (and its power-ups). */
export class RecapTally {
  hitsGiven = 0;
  hitsTaken = 0;
  readonly items = new Map<string, number>();

  /** An item (or power-up) was used. */
  used(kind: string): void {
    this.items.set(kind, (this.items.get(kind) ?? 0) + 1);
  }

  /** An item that was counted as used came back (its attack could not land). */
  returned(kind: string): void {
    const n = (this.items.get(kind) ?? 0) - 1;
    if (n > 0) this.items.set(kind, n);
    else this.items.delete(kind);
  }

  gave(): void {
    this.hitsGiven++;
  }

  took(): void {
    this.hitsTaken++;
  }

  itemCounts(): Record<string, number> {
    return Object.fromEntries([...this.items].filter(([, n]) => n > 0));
  }
}

export interface RecapInput {
  utcOffsetMin: number | null;
  routeName: string | null;
  workout: { kind: 'workout' | 'episode' | 'ftpTest'; minutes: number } | null;
  ghost: { gapS: number | null; complete: boolean } | null;
  /** The power-up engine's counts at the finish; rumble = it was a Rumble. */
  powerUps: { picked: number; used: number; rumble: boolean } | null;
  /** Quick events (docs/events.md); `kinds`: how often each was made. */
  events?: {
    seen: number;
    made: number;
    bestStreak: number;
    kinds: Record<string, number>;
  } | null;
  /** Drafting (docs/drafting.md): RideRecap.drafting as counted, or null. */
  drafting?: RideRecap['drafting'] | null;
  tally: RecapTally | null;
  cheers: { named: number; anonymous: number; names: readonly string[] } | null;
  chalkPassed: number;
  company: { riders: number; names: readonly string[] } | null;
}

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(MAX_COUNT, Math.floor(v)) : 0;

function cleanName(v: unknown, max = MAX_RECAP_NAME_LENGTH): string | null {
  if (typeof v !== 'string') return null;
  const s = v
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > 0 ? s.slice(0, max) : null;
}

function cleanNames(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const n of v) {
    const s = cleanName(n);
    if (s !== null && !out.includes(s)) out.push(s);
    if (out.length >= MAX_RECAP_NAMES) break;
  }
  return out;
}

function cleanItems(v: unknown): Record<string, number> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, number> = {};
  let n = 0;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(k)) continue;
    const c = count(raw);
    if (c > 0) {
      out[k] = c;
      if (++n >= MAX_ITEM_KINDS) break;
    }
  }
  return n > 0 ? out : null;
}

/** Counters of quick events that fit together, or null when there were none. */
function cleanEvents(v: unknown): RideRecap['events'] | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  const seen = count(e.seen);
  if (seen === 0) return null;
  const made = Math.min(seen, count(e.made));
  const kinds = cleanItems(e.kinds);
  return {
    seen,
    made,
    bestStreak: Math.min(made, count(e.bestStreak)),
    ...(kinds ? { kinds } : {}),
  };
}

/** Drafting counters, or null when there was none. */
function cleanDrafting(v: unknown): RideRecap['drafting'] | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const d = v as Record<string, unknown>;
  const timeS = count(d.timeS);
  if (timeS === 0) return null;
  const groups = count(d.groups);
  const pulls = count(d.pulls);
  const longestS = count(d.longestS);
  return {
    timeS,
    distanceM: count(d.distanceM),
    ...(groups > 0 ? { groups } : {}),
    ...(pulls > 0 ? { pulls } : {}),
    ...(longestS > 0 ? { longestS } : {}),
  };
}

/** The recap block of a finished ride: only what happened (zero counters are left out). */
export function buildRecap(input: RecapInput): RideRecap {
  const recap: RideRecap = { v: RIDE_RECAP_VERSION };
  if (input.utcOffsetMin !== null && Number.isFinite(input.utcOffsetMin)) {
    recap.utcOffsetMin = Math.max(-840, Math.min(840, Math.round(input.utcOffsetMin)));
  }
  const routeName = cleanName(input.routeName, MAX_ROUTE_NAME_LENGTH);
  if (routeName) recap.routeName = routeName;
  if (input.workout && count(input.workout.minutes) > 0) {
    recap.workout = { kind: input.workout.kind, minutes: count(input.workout.minutes) };
  }
  if (input.ghost && input.ghost.gapS !== null && Number.isFinite(input.ghost.gapS)) {
    const gapS = Math.round(input.ghost.gapS * 10) / 10;
    recap.ghost = { won: gapS > 0, gapS, complete: input.ghost.complete === true };
  }
  const pu = input.powerUps;
  const tally = input.tally;
  if (pu?.rumble) {
    const items = tally ? cleanItems(tally.itemCounts()) : null;
    const rumble = {
      feedBags: count(pu.picked),
      used: count(pu.used),
      hitsGiven: count(tally?.hitsGiven),
      hitsTaken: count(tally?.hitsTaken),
      ...(items ? { items } : {}),
    };
    if (rumble.feedBags + rumble.used + rumble.hitsGiven + rumble.hitsTaken > 0) {
      recap.rumble = rumble;
    }
  } else if (pu && count(pu.picked) + count(pu.used) > 0) {
    recap.powerUps = { picked: count(pu.picked), used: count(pu.used) };
  }
  const events = cleanEvents(input.events);
  if (events) recap.events = events;
  const drafting = cleanDrafting(input.drafting);
  if (drafting) recap.drafting = drafting;
  const ch = input.cheers;
  if (ch && count(ch.named) + count(ch.anonymous) > 0) {
    const names = cleanNames(ch.names);
    recap.cheers = {
      named: count(ch.named),
      anonymous: count(ch.anonymous),
      ...(names.length > 0 ? { names } : {}),
    };
  }
  if (count(input.chalkPassed) > 0) recap.chalk = { passed: count(input.chalkPassed) };
  if (input.company && count(input.company.riders) > 0) {
    const names = cleanNames(input.company.names);
    recap.company = {
      riders: count(input.company.riders),
      ...(names.length > 0 ? { names } : {}),
    };
  }
  return recap;
}

/**
 * Reads a stored recap block. Unknown fields are ignored, damaged ones dropped; returns null when
 * there is none. Never throws.
 */
export function readRecap(raw: unknown): RideRecap | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const obj = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const out: RideRecap = { v: count(r.v) || RIDE_RECAP_VERSION };
  if (typeof r.utcOffsetMin === 'number' && Number.isFinite(r.utcOffsetMin)) {
    out.utcOffsetMin = Math.max(-840, Math.min(840, Math.round(r.utcOffsetMin)));
  }
  const routeName = cleanName(r.routeName, MAX_ROUTE_NAME_LENGTH);
  if (routeName) out.routeName = routeName;
  const w = obj(r.workout);
  if (w && (w.kind === 'workout' || w.kind === 'episode' || w.kind === 'ftpTest')) {
    const minutes = count(w.minutes);
    if (minutes > 0) out.workout = { kind: w.kind, minutes };
  }
  const g = obj(r.ghost);
  if (g && typeof g.gapS === 'number' && Number.isFinite(g.gapS)) {
    out.ghost = { won: g.gapS > 0, gapS: g.gapS, complete: g.complete === true };
  }
  const pu = obj(r.powerUps);
  if (pu) {
    const p = { picked: count(pu.picked), used: count(pu.used) };
    if (p.picked + p.used > 0) out.powerUps = p;
  }
  const ru = obj(r.rumble);
  if (ru) {
    const items = cleanItems(ru.items);
    const rumble = {
      feedBags: count(ru.feedBags),
      used: count(ru.used),
      hitsGiven: count(ru.hitsGiven),
      hitsTaken: count(ru.hitsTaken),
      ...(items ? { items } : {}),
    };
    if (rumble.feedBags + rumble.used + rumble.hitsGiven + rumble.hitsTaken > 0) {
      out.rumble = rumble;
    }
  }
  const events = cleanEvents(r.events);
  if (events) out.events = events;
  const drafting = cleanDrafting(r.drafting);
  if (drafting) out.drafting = drafting;
  const ch = obj(r.cheers);
  if (ch) {
    const names = cleanNames(ch.names);
    const c = { named: count(ch.named), anonymous: count(ch.anonymous) };
    if (c.named + c.anonymous > 0) out.cheers = { ...c, ...(names.length ? { names } : {}) };
  }
  const chalk = obj(r.chalk);
  if (chalk && count(chalk.passed) > 0) out.chalk = { passed: count(chalk.passed) };
  const co = obj(r.company);
  if (co && count(co.riders) > 0) {
    const names = cleanNames(co.names);
    out.company = { riders: count(co.riders), ...(names.length ? { names } : {}) };
  }
  return out;
}

/** A contact as the community's contacts book keeps it (only what is needed here). */
export interface RecapContact {
  name: string;
  alias: string | null;
  blocked: boolean;
}

/**
 * The co-riders that may be named in the recap: only riders the user keeps as contacts (met in
 * a session before, not removed), under the name the user gave them. Everyone else is counted
 * but never named — a stranger's name is not stored with the ride.
 */
export function companyNames(
  riders: readonly string[],
  contacts: readonly RecapContact[],
): string[] {
  const byName = new Map<string, RecapContact>();
  for (const c of contacts) {
    if (c.blocked) continue;
    const key = c.name.trim().toLowerCase();
    if (key) byName.set(key, c);
  }
  const out: string[] = [];
  for (const r of riders) {
    const c = byName.get(r.trim().toLowerCase());
    if (!c) continue;
    const shown = cleanName(c.alias ?? c.name);
    if (shown && !out.includes(shown)) out.push(shown);
    if (out.length >= MAX_RECAP_NAMES) break;
  }
  return out;
}
