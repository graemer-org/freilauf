/**
 * The "Riding now" board on the phone (ADR 0016, docs/companion.md "Riding now"): what is shown,
 * computed from plain data (no DOM, no network; unit-tested in boardModel.test.ts), and the
 * little the page keeps for it in the browser's storage.
 */
// Types only from the board module: its code (the Nostr client, the curve library) stays in the
// chunk loaded when the tab opens.
import { DEFAULT_RELAY_URLS, type PresenceRideMode } from '@freilauf/p2p';
import type { BoardEntry } from '@freilauf/p2p/board';
import { minutes } from './model';

/**
 * The map's projection, as scripts/world-map.mjs draws the outline (worldMap.ts, which is loaded
 * with the board's chunk; a test checks both agree): x = (lon + 180) × 2, y = (84 − lat) × 2.
 */
export const MAP_SCALE = 2;
export const MAP_NORTH = 84;
export const MAP_SOUTH = -60;
export const MAP_WIDTH = 720;
export const MAP_HEIGHT = 288;

const MODE: Record<PresenceRideMode, string> = {
  free: 'Free ride',
  route: 'Route',
  workout: 'Workout',
  rumble: 'Freilauf Rumble',
  group: 'Group ride',
};

export const BOARD_PREFS_KEY = 'freilauf.companion.board.v1';
/**
 * Relays for the board instead of the built-in ones (a JSON list of ws(s):// URLs). Not in the
 * UI: for an own relay setup and for tests (the e2e points it at a local fake relay).
 */
export const BOARD_RELAYS_KEY = 'freilauf.companion.board.relays';

export interface BoardPrefs {
  /** Show every entry as "A rider" (pseudonyms hidden on this phone). */
  hideNames: boolean;
}

function storage(): Storage | null {
  try {
    const s = globalThis.localStorage;
    s.getItem(BOARD_PREFS_KEY);
    return s;
  } catch {
    return null;
  }
}

export function loadBoardPrefs(): BoardPrefs {
  try {
    const v = JSON.parse(storage()?.getItem(BOARD_PREFS_KEY) ?? '{}') as Record<string, unknown>;
    return { hideNames: v['hideNames'] === true };
  } catch {
    return { hideNames: false };
  }
}

export function saveBoardPrefs(prefs: BoardPrefs): void {
  try {
    storage()?.setItem(BOARD_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // not kept
  }
}

/** The relays the board reads: the stored override when it is a valid list, else the defaults. */
export function boardRelays(
  raw: string | null | undefined = storage()?.getItem(BOARD_RELAYS_KEY),
): string[] {
  if (raw) {
    try {
      const v: unknown = JSON.parse(raw);
      if (Array.isArray(v)) {
        const urls = v.filter(
          (u): u is string =>
            typeof u === 'string' && u.length <= 300 && /^wss?:\/\/[^\s/?#]+/i.test(u),
        );
        if (urls.length > 0) return urls.slice(0, 16);
      }
    } catch {
      // ignore
    }
  }
  return [...DEFAULT_RELAY_URLS];
}

export interface BoardCard {
  id: string;
  name: string;
  /** "Route · 32 min" */
  status: string;
  /** "12.4 km · 340 m up" */
  detail: string;
  located: boolean;
  cheers: boolean;
}

export function boardCards(entries: readonly BoardEntry[], hideNames: boolean): BoardCard[] {
  return entries.map((e) => ({
    id: e.id,
    name: !hideNames && e.name ? e.name : 'A rider',
    status: `${MODE[e.mode]} · ${minutes(e.elapsedS * 1000)}`,
    detail: `${e.km.toFixed(1)} km · ${Math.round(e.up)} m up`,
    located: e.loc !== null,
    cheers: e.cheers,
  }));
}

export function countText(n: number): string {
  return `${n} riding now`;
}

export interface MapDot {
  /** Grid cell key ("47.5,11"). */
  key: string;
  x: number;
  y: number;
  /** Rides in this cell. */
  count: number;
  ids: string[];
}

/** One dot per 0.5° cell with riders (positions in the map's coordinates). */
export function mapDots(entries: readonly BoardEntry[]): MapDot[] {
  const cells = new Map<string, MapDot>();
  for (const e of entries) {
    if (!e.loc) continue;
    const lat = Math.max(MAP_SOUTH, Math.min(MAP_NORTH, e.loc.lat));
    const key = `${e.loc.lat},${e.loc.lon}`;
    const cell = cells.get(key) ?? {
      key,
      x: Math.round((e.loc.lon + 180) * MAP_SCALE * 10) / 10,
      y: Math.round((MAP_NORTH - lat) * MAP_SCALE * 10) / 10,
      count: 0,
      ids: [],
    };
    cell.count += 1;
    cell.ids.push(e.id);
    cells.set(key, cell);
  }
  return [...cells.values()].filter(
    (d) => d.x >= 0 && d.x <= MAP_WIDTH && d.y >= 0 && d.y <= MAP_HEIGHT,
  );
}
