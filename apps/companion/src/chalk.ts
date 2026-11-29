/**
 * Chalk messages on the companion page (docs/companion.md "Chalk messages on the road", ADR
 * 0014): the routes known in the circle (from the riders' apps, cached on the phone), the
 * phone's outbox, and what the screens show of them. Plain data, unit-tested in chalk.test.ts.
 */
import {
  ChalkOutbox,
  chalkRouteId,
  decodeCatalogueRoute,
  encodeCatalogueRoute,
  sanitizeName,
  type OutboxEntry,
  type RouteCatalogueEntry,
} from '@freilauf/p2p';

const KEY = 'freilauf.companion.chalk.v1';
/** Routes the phone remembers (newest seen first). */
export const MAX_KNOWN_ROUTES = 60;

export interface KnownRoute {
  route: RouteCatalogueEntry;
  /** Who of the circle has it (names, ≤ 6). */
  by: string[];
  seenAt: number;
}

/** The circle's routes as the phone learned them from riders' apps (merged by id). */
export class RouteCache {
  #routes = new Map<string, KnownRoute>();

  constructor(raw?: unknown) {
    if (!Array.isArray(raw)) return;
    for (const r of raw.slice(0, MAX_KNOWN_ROUTES)) {
      if (typeof r !== 'object' || r === null) continue;
      const v = r as Record<string, unknown>;
      const route = decodeCatalogueRoute(v['r']);
      if (!route) continue;
      const by = Array.isArray(v['by'])
        ? (v['by'] as unknown[])
            .filter((n): n is string => typeof n === 'string')
            .map((n) => sanitizeName(n))
            .filter(Boolean)
            .slice(0, 6)
        : [];
      this.#routes.set(route.id, {
        route,
        by,
        seenAt: typeof v['seenAt'] === 'number' ? v['seenAt'] : 0,
      });
    }
  }

  /** Merges a rider's catalogue. True when something visible changed. */
  merge(name: string, routes: readonly RouteCatalogueEntry[], now: number): boolean {
    let changed = false;
    const who = sanitizeName(name) || 'Friend';
    for (const route of routes) {
      const known = this.#routes.get(route.id);
      const by = known ? known.by : [];
      const sameRoute =
        known &&
        known.route.name === route.name &&
        known.route.lengthM === route.lengthM &&
        known.route.profile.length === route.profile.length;
      if (!sameRoute || !by.includes(who)) changed = true;
      this.#routes.set(route.id, {
        route,
        by: by.includes(who) ? by : [...by, who].slice(-6),
        seenAt: now,
      });
    }
    if (this.#routes.size > MAX_KNOWN_ROUTES) {
      const oldest = [...this.#routes.values()].sort((a, b) => a.seenAt - b.seenAt);
      for (const r of oldest.slice(0, this.#routes.size - MAX_KNOWN_ROUTES)) {
        this.#routes.delete(r.route.id);
      }
      changed = true;
    }
    return changed;
  }

  get(id: string): KnownRoute | null {
    return this.#routes.get(id) ?? null;
  }

  /** By name. */
  list(): KnownRoute[] {
    return [...this.#routes.values()].sort((a, b) => a.route.name.localeCompare(b.route.name));
  }

  toJSON(): unknown[] {
    return [...this.#routes.values()].map((r) => ({
      r: encodeCatalogueRoute(r.route),
      by: r.by,
      seenAt: r.seenAt,
    }));
  }
}

function storage(): Storage | null {
  try {
    const s = globalThis.localStorage;
    s.getItem(KEY);
    return s;
  } catch {
    return null;
  }
}

export function loadChalk(now: number): { outbox: ChalkOutbox; routes: RouteCache } {
  const raw = storage()?.getItem(KEY);
  if (!raw) return { outbox: new ChalkOutbox(null, now), routes: new RouteCache() };
  try {
    const v = JSON.parse(raw) as { outbox?: unknown; routes?: unknown };
    return { outbox: new ChalkOutbox(v.outbox, now), routes: new RouteCache(v.routes) };
  } catch {
    return { outbox: new ChalkOutbox(null, now), routes: new RouteCache() };
  }
}

export function saveChalk(data: { outbox: ChalkOutbox; routes: RouteCache }): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(KEY, JSON.stringify({ outbox: data.outbox, routes: data.routes }));
    return true;
  } catch {
    return false;
  }
}

export function forgetChalk(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // nothing to forget
  }
}

// ─────────────────────────── what the screens show ───────────────────────────

export function km(m: number): string {
  return `${(m / 1000).toFixed(1)} km`;
}

export interface RouteCardModel {
  id: string;
  name: string;
  /** "12.0 km · loop · Anna, Ben" */
  detail: string;
  /** Messages this phone wrote on it. */
  mine: number;
}

export function routeCards(routes: RouteCache, outbox: readonly OutboxEntry[]): RouteCardModel[] {
  return routes.list().map((k) => ({
    id: k.route.id,
    name: k.route.name,
    detail: [km(k.route.lengthM), k.route.loop ? 'loop' : '', k.by.join(', ')]
      .filter(Boolean)
      .join(' · '),
    mine: outbox.filter((e) => e.m.routeId === k.route.id).length,
  }));
}

/** "Waiting to be delivered" or "Delivered to Anna, Ben" — only what the apps confirmed. */
export function deliveryState(e: OutboxEntry): { delivered: boolean; text: string } {
  if (e.confirmed.length === 0) return { delivered: false, text: 'Waiting to be delivered' };
  const names = e.confirmed.map((c) => c.name);
  const shown = names.slice(0, 3).join(', ');
  return {
    delivered: true,
    text: `Delivered to ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`,
  };
}

export interface OutboxRowModel {
  id: string;
  text: string;
  /** "Rolling loop · km 3.2" */
  where: string;
  delivered: boolean;
  state: string;
}

export function outboxRows(
  entries: readonly OutboxEntry[],
  routes: RouteCache,
  routeId?: string,
): OutboxRowModel[] {
  return entries
    .filter((e) => routeId === undefined || e.m.routeId === routeId)
    .slice()
    .sort((a, b) => b.m.createdAt - a.m.createdAt)
    .map((e) => {
      const st = deliveryState(e);
      return {
        id: e.m.id,
        text: e.m.text,
        where: `${routes.get(e.m.routeId)?.route.name ?? 'A route'} · km ${(e.m.atM / 1000).toFixed(1)}`,
        delivered: st.delivered,
        state: st.text,
      };
    });
}

export interface ProfileGeometry {
  /** SVG path of the filled area and the line, in a width × height box. */
  area: string;
  line: string;
  /** y of the profile at 0…1 along the route. */
  yAt(t: number): number;
}

/** The elevation profile in a box (with a little headroom), for the tap-to-pick SVG. */
export function profileGeometry(
  profile: readonly number[],
  width: number,
  height: number,
): ProfileGeometry {
  const pts = profile.length >= 2 ? profile : [0, 0];
  let lo = Math.min(...pts);
  let hi = Math.max(...pts);
  if (hi - lo < 30) {
    const mid = (hi + lo) / 2;
    lo = mid - 15;
    hi = mid + 15;
  }
  const top = height * 0.18;
  const y = (e: number): number => top + (1 - (e - lo) / (hi - lo)) * (height - top - 2);
  const x = (i: number): number => (i / (pts.length - 1)) * width;
  const line = pts
    .map((e, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(e).toFixed(1)}`)
    .join(' ');
  return {
    line,
    area: `${line} L${width} ${height} L0 ${height} Z`,
    yAt(t: number): number {
      const f = Math.max(0, Math.min(1, t)) * (pts.length - 1);
      const i = Math.min(pts.length - 2, Math.floor(f));
      return y(pts[i]! + (pts[i + 1]! - pts[i]!) * (f - i));
    },
  };
}

/** "km 3.2 · 412 m" at 0…1 along the route. */
export function pointLabel(route: RouteCatalogueEntry, t: number): string {
  const f = Math.max(0, Math.min(1, t));
  const p = route.profile;
  const i = Math.min(p.length - 2, Math.floor(f * (p.length - 1)));
  const e = p.length >= 2 ? p[i]! + (p[i + 1]! - p[i]!) * (f * (p.length - 1) - i) : 0;
  return `km ${((f * route.lengthM) / 1000).toFixed(1)} · ${Math.round(e)} m`;
}

/** The base id used on the wire (checks the shareable identity). */
export function routeIdFor(id: string): string | null {
  return chalkRouteId(id);
}
