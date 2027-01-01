/**
 * Chalk messages on the road in the app (docs/companion.md "Chalk messages on the road",
 * ADR 0014) — the parts that need no network and no DOM: the route catalogue offered to the
 * circle's phones, what is shown on the road and when, passing a message, the summary line, and
 * the rows of "Messages on this route". Unit-tested in chalk.test.ts; `main/companionService.ts`
 * wires it to the meeting point. Display only: nothing here reaches the ride.
 */
import {
  CHALK_MIN_SPACING_M,
  CHALK_TTL_MS,
  ROUTE_CATALOGUE_MAX,
  chalkRouteId,
  downsampleProfile,
  layoutChalk,
  sanitizeName,
  type ChalkBook,
  type ChalkEntry,
  type ChalkStyle,
  type RouteCatalogueEntry,
} from '@freilauf/p2p';

export const CHALK_STORAGE_KEY = 'freilauf.chalk.v1';

/** A text appears on the road this far ahead (fading in over the first 15 m). */
export const CHALK_VIEW_AHEAD_M = 70;
export const CHALK_FADE_M = 15;
/** …and stays drawn until the camera (4.6 m behind the rider) has passed it. */
export const CHALK_VIEW_BEHIND_M = 45;
/** The pill "✎ Anna: Auf geht’s!" stays this long after passing. */
export const CHALK_PILL_MS = 4_000;
/** More than this between two route positions (4 Hz) is a jump, not riding: nothing is passed. */
export const CHALK_MAX_STEP_M = 60;

// ─────────────────────────── the catalogue for phones ───────────────────────────

export interface CatalogueSource {
  id: string;
  name: string;
  totalDistanceM: number;
  loop: boolean;
  profile: readonly number[];
  /** Set on built-in routes on real roads. */
  region?: string;
}

/**
 * The routes a phone of the circle may write on: those with a shareable identity (built-in and
 * content-derived ids), the selected one first and the built-in real roads last (there are
 * many), ≤ 30, profiles ≤ 200 points.
 */
export function routeCatalogue(
  routes: readonly CatalogueSource[],
  selectedId: string | null,
): RouteCatalogueEntry[] {
  const out: RouteCatalogueEntry[] = [];
  const ordered = [
    ...routes.filter((r) => r.id === selectedId),
    ...routes
      .filter((r) => r.id !== selectedId)
      .sort((a, b) => Number(!!a.region) - Number(!!b.region)),
  ];
  for (const r of ordered) {
    const id = chalkRouteId(r.id);
    if (!id || out.some((x) => x.id === id) || !(r.totalDistanceM > 0)) continue;
    const profile = downsampleProfile(r.profile);
    if (profile.length < 2) continue;
    out.push({ id, name: r.name, lengthM: r.totalDistanceM, loop: r.loop, profile });
    if (out.length >= ROUTE_CATALOGUE_MAX) break;
  }
  return out;
}

// ─────────────────────────── on the road ───────────────────────────

/** One spot on the road with chalk on it (a message, and any merged into it). */
export interface RoadChalk {
  /** The first message's id. */
  key: string;
  /** Where it is drawn along the route (m). */
  atM: number;
  text: string;
  author: string;
  style: ChalkStyle;
  /** Further messages merged into this spot (crowded). */
  more: number;
  ids: string[];
  authors: string[];
}

/** What is shown on a route: visible messages, spaced so they do not overlap. */
export function roadChalk(
  entries: readonly ChalkEntry[],
  route: { lengthM: number; loop: boolean },
): RoadChalk[] {
  const placed = layoutChalk(
    entries.map((e) => ({ id: e.m.id, atM: e.m.atM, createdAt: e.m.createdAt, e })),
    { lengthM: route.lengthM, loop: route.loop, spacingM: CHALK_MIN_SPACING_M },
  );
  return placed.map((p) => {
    const first = p.items[0]!.e.m;
    const authors: string[] = [];
    for (const i of p.items) if (!authors.includes(i.e.m.author)) authors.push(i.e.m.author);
    return {
      key: first.id,
      atM: p.atM,
      text: first.text,
      author: first.author,
      style: first.style ?? 'white',
      more: p.items.length - 1,
      ids: p.items.map((i) => i.e.m.id),
      authors,
    };
  });
}

/** The next occurrence of `atM` at or after `fromM` on the unwrapped route (laps). */
export function nextOccurrence(atM: number, fromM: number, total: number, loop: boolean): number {
  if (!loop || !(total > 0)) return atM;
  const lap = Math.floor((fromM - atM) / total);
  let v = atM + lap * total;
  if (v < fromM) v += total;
  return v;
}

export interface ChalkInView {
  item: RoadChalk;
  /** Metres ahead of the rider (negative: just passed, still under the camera). */
  aheadM: number;
  /** 0…1: fades in from 70 m to 55 m ahead. */
  alpha: number;
}

/** The texts the road view draws at rider position `d` (unwrapped across laps). */
export function chalkInView(
  items: readonly RoadChalk[],
  d: number,
  route: { lengthM: number; loop: boolean },
): ChalkInView[] {
  const out: ChalkInView[] = [];
  for (const item of items) {
    const at = nextOccurrence(item.atM, d - CHALK_VIEW_BEHIND_M, route.lengthM, route.loop);
    const ahead = at - d;
    if (ahead < -CHALK_VIEW_BEHIND_M || ahead > CHALK_VIEW_AHEAD_M) continue;
    const alpha = Math.max(0, Math.min(1, (CHALK_VIEW_AHEAD_M - ahead) / CHALK_FADE_M));
    out.push({ item, aheadM: ahead, alpha });
  }
  return out.sort((a, b) => b.aheadM - a.aheadM);
}

/** Seconds a text is readable on the road at a speed (from ~35 m ahead until it is passed). */
export function chalkReadableSeconds(speedMps: number): number {
  return speedMps > 0.5 ? 35 / speedMps : Number.POSITIVE_INFINITY;
}

/**
 * Notices when the rider rides over a text. Jumps along the route (start somewhere else, jump on
 * the profile, the ghost race's jumps) pass nothing in between; a text further on is passed
 * normally later. On a loop a text is passed once per lap.
 */
export class ChalkPassTracker {
  #lastD: number | null = null;
  #routeKey = '';

  reset(): void {
    this.#lastD = null;
  }

  /** `d`: rider's route position, unwrapped across laps. Returns the spots passed since the last call. */
  update(
    routeKey: string,
    d: number,
    items: readonly RoadChalk[],
    route: { lengthM: number; loop: boolean },
  ): RoadChalk[] {
    if (!Number.isFinite(d)) return [];
    const prev = this.#lastD;
    const sameRoute = routeKey === this.#routeKey;
    this.#routeKey = routeKey;
    this.#lastD = d;
    if (prev === null || !sameRoute) return [];
    const step = d - prev;
    if (step <= 0 || step > CHALK_MAX_STEP_M) return [];
    const out: RoadChalk[] = [];
    for (const item of items) {
      const at = nextOccurrence(item.atM, prev, route.lengthM, route.loop);
      if (at > prev && at <= d) out.push(item);
    }
    return out;
  }
}

// ─────────────────────────── passing: the pill and the tally ───────────────────────────

export interface ChalkPill {
  id: number;
  from: string;
  text: string;
  more: number;
  shownAt: number;
}

export interface ChalkTally {
  /** Different messages passed this ride. */
  count: number;
  /** Their authors, in the order first passed (≤ 12). */
  names: string[];
}

/** Pills for passed messages (one at a time, the newest wins) and the ride's tally. */
export class ChalkFeed {
  #pill: ChalkPill | null = null;
  #nextId = 1;
  #seen = new Set<string>();
  #tally: ChalkTally = { count: 0, names: [] };

  passed(item: RoadChalk, now: number): void {
    this.#pill = {
      id: this.#nextId++,
      from: item.author,
      text: item.text,
      more: item.more,
      shownAt: now,
    };
    let { count, names } = this.#tally;
    for (const id of item.ids) {
      if (this.#seen.has(id)) continue;
      this.#seen.add(id);
      count++;
    }
    for (const a of item.authors)
      if (!names.includes(a) && names.length < 12) names = [...names, a];
    this.#tally = { count, names };
  }

  tick(now: number): ChalkPill | null {
    if (this.#pill && now - this.#pill.shownAt >= CHALK_PILL_MS) this.#pill = null;
    return this.#pill;
  }

  get pill(): ChalkPill | null {
    return this.#pill;
  }

  get tally(): ChalkTally {
    return this.#tally;
  }

  reset(): void {
    this.#pill = null;
    this.#seen.clear();
    this.#tally = { count: 0, names: [] };
  }
}

/** "3 messages on the road from Anna, Ben", "1 message on the road from Anna". */
export function chalkSummary(tally: ChalkTally | null | undefined): string | null {
  if (!tally || tally.count <= 0) return null;
  const shown = tally.names.slice(0, 3);
  const more = tally.names.length - shown.length;
  const who =
    shown.length === 0 ? '' : ` from ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `${tally.count} ${tally.count === 1 ? 'message' : 'messages'} on the road${who}`;
}

/** "✎ Anna: Auf geht’s!" (+ "+2 more" when several were merged into one spot). */
export function chalkPillText(pill: { from: string; text: string; more: number }): string {
  return `✎ ${pill.from}: ${pill.text}${pill.more > 0 ? ` (+${pill.more} more)` : ''}`;
}

// ─────────────────────────── "Messages on this route" ───────────────────────────

export interface ChalkRow {
  id: string;
  text: string;
  author: string;
  authorId: string;
  circle: string;
  style: ChalkStyle;
  atM: number;
  /** "km 1.2" */
  where: string;
  own: boolean;
  pinned: boolean;
  hidden: boolean;
  /** Own messages: "Waiting to be delivered" / "Delivered to Ben, Anna"; others: "". */
  delivery: string;
  /** "Expires in 89 days", "Pinned — kept". */
  expiry: string;
}

export function deliveryText(e: Pick<ChalkEntry, 'own' | 'deliveredTo'>): string {
  if (!e.own) return '';
  const to = e.deliveredTo ?? [];
  if (to.length === 0) return 'Waiting to be delivered';
  const shown = to.slice(0, 3).join(', ');
  return `Delivered to ${shown}${to.length > 3 ? ` and ${to.length - 3} more` : ''}`;
}

export function chalkRows(book: ChalkBook, routeId: string, now: number): ChalkRow[] {
  return book.forRoute(routeId, now, { includeHidden: true }).map((e) => {
    const days = Math.max(0, Math.ceil((e.m.createdAt + CHALK_TTL_MS - now) / 86_400_000));
    return {
      id: e.m.id,
      text: e.m.text,
      author: e.m.author,
      authorId: e.m.authorId,
      circle: e.circle,
      style: e.m.style ?? 'white',
      atM: e.m.atM,
      where: `km ${(e.m.atM / 1000).toFixed(1)}`,
      own: e.own === true,
      pinned: e.pinned === true,
      hidden: e.hidden === true,
      delivery: deliveryText(e),
      expiry: e.pinned ? 'Pinned — kept' : `Expires in ${days} ${days === 1 ? 'day' : 'days'}`,
    };
  });
}

/** A name as shown in "Hide everything from …". */
export function authorLabel(name: string): string {
  return sanitizeName(name) || 'this person';
}
