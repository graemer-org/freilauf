/**
 * The public "Riding now" board in the app — the parts that need no network (ADR 0016,
 * docs/companion.md "Riding now"): the stored switches, the climbing counter, the preview of
 * what is sent, and the rows the start screen lists. `main/boardService.ts` wires them to the
 * relays (@freilauf/p2p `RideBroadcaster`, `RidingBoard`).
 */
import type { PresenceRideMode } from '@freilauf/p2p';
import {
  boardContent,
  boardName,
  BOARD_PSEUDONYM_MAX,
  sanitizePseudonym,
  type BoardContent,
  type BoardEntry,
  type BoardStats,
} from '@freilauf/p2p/board';
import type { LiveState } from '../../shared/contract';
import type { KeyValueStorage } from './workoutLibrary';

export const BOARD_STORAGE_KEY = 'freilauf.board.v1';

export interface BoardPrefs {
  /** "Show my rides anonymously on the public board" (default off). */
  share: boolean;
  /** "Show my area" — the route's start, rounded to 0.5° (default off; imported routes only). */
  location: boolean;
  /** Shown instead of "A rider" (≤ 20 characters; empty: none). */
  pseudonym: string;
  /** Accept anonymous cheers from the board (default on, used only while sharing). */
  publicCheers: boolean;
  /** The "N riding now" line on the start screen reads the board (default off: no connection). */
  view: boolean;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  share: false,
  location: false,
  pseudonym: '',
  publicCheers: true,
  view: false,
};

export function parseBoardPrefs(raw: string | null): BoardPrefs {
  const prefs = { ...DEFAULT_BOARD_PREFS };
  if (!raw) return prefs;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v !== 'object' || v === null) return prefs;
    for (const k of ['share', 'location', 'publicCheers', 'view'] as const) {
      if (typeof v[k] === 'boolean') prefs[k] = v[k];
    }
    if (typeof v['pseudonym'] === 'string') prefs.pseudonym = cleanPseudonymInput(v['pseudonym']);
  } catch {
    // keep the defaults
  }
  return prefs;
}

/** What the pseudonym field keeps: at most 20 characters, one line (checked again when sent). */
export function cleanPseudonymInput(text: string): string {
  return [...text.replace(/[\u0000-\u001f\u007f]/g, ' ')].slice(0, BOARD_PSEUDONYM_MAX).join('');
}

/** Why a pseudonym will not be shown (null: fine or empty). */
export function pseudonymProblem(text: string): string | null {
  if (text.trim() === '') return null;
  return sanitizePseudonym(text) === null
    ? 'Not shown: no web or e-mail addresses (and nothing that looks like one).'
    : null;
}

export class BoardStore {
  readonly #storage: KeyValueStorage | null;
  #prefs: BoardPrefs;

  constructor(storage: KeyValueStorage | null) {
    this.#storage = storage;
    let raw: string | null = null;
    try {
      raw = storage?.getItem(BOARD_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    this.#prefs = parseBoardPrefs(raw);
  }

  get prefs(): BoardPrefs {
    return this.#prefs;
  }

  set(patch: Partial<BoardPrefs>): void {
    const next = { ...this.#prefs, ...patch };
    next.pseudonym = cleanPseudonymInput(next.pseudonym);
    this.#prefs = next;
    try {
      this.#storage?.setItem(BOARD_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage full or denied: kept for this session
    }
  }
}

// ─────────────────────────── climbing ───────────────────────────

/**
 * Metres climbed so far in the ride, from what the ride view already shows: the route's
 * elevation under the rider on a route, else the gradient times the distance ridden. Reads the
 * live state only; nothing in the ride depends on it.
 */
export class GainTracker {
  #gainM = 0;
  #lastElevation: number | null = null;
  #lastDistance: number | null = null;

  get gainM(): number {
    return this.#gainM;
  }

  reset(): void {
    this.#gainM = 0;
    this.#lastElevation = null;
    this.#lastDistance = null;
  }

  update(live: LiveState | null): void {
    const ride = live?.ride;
    if (!ride || ride.state === 'idle') return;
    const d = ride.distanceM;
    const route = live.route;
    if (route && Number.isFinite(route.elevationM)) {
      const e = route.elevationM;
      if (this.#lastElevation !== null) {
        const up = e - this.#lastElevation;
        // A jump along the route (or a new lap) is not climbing.
        if (up > 0 && up < 20) this.#gainM += up;
      }
      this.#lastElevation = e;
    } else if (this.#lastDistance !== null && Number.isFinite(ride.gradePercent)) {
      const dd = d - this.#lastDistance;
      if (dd > 0 && dd < 200 && ride.gradePercent > 0)
        this.#gainM += (dd * ride.gradePercent) / 100;
      this.#lastElevation = null;
    }
    this.#lastDistance = d;
  }
}

// ─────────────────────────── what is shown ───────────────────────────

export const BOARD_MODE_LABEL: Readonly<Record<PresenceRideMode, string>> = {
  free: 'Free ride',
  route: 'Route',
  workout: 'Workout',
  group: 'Group ride',
  rumble: 'Freilauf Rumble',
};

/** The content exactly as it would be sent now (for the settings preview). */
export function boardPreview(
  prefs: BoardPrefs,
  stats: BoardStats | null,
  startAvailable: { lat: number; lon: number } | null,
): BoardContent {
  const base: BoardStats = stats ?? {
    elapsedS: 1834,
    distanceM: 12_400,
    gainM: 340,
    mode: 'route',
  };
  return boardContent(
    {
      ...base,
      name: prefs.pseudonym,
      start: prefs.location ? (startAvailable ?? null) : null,
    },
    prefs.publicCheers,
  );
}

export interface BoardRow {
  id: string;
  name: string;
  mode: string;
  /** "32 min", "1 h 05 min". */
  elapsed: string;
  /** "12.4 km · 340 m up" */
  detail: string;
  hasLocation: boolean;
  cheers: boolean;
}

export function elapsedText(s: number): string {
  const m = Math.max(0, Math.floor(s / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function boardRows(entries: readonly BoardEntry[], hideNames = false): BoardRow[] {
  return entries.map((e) => ({
    id: e.id,
    name: boardName(e, hideNames),
    mode: BOARD_MODE_LABEL[e.mode],
    elapsed: elapsedText(e.elapsedS),
    detail: `${e.km.toFixed(1)} km · ${Math.round(e.up)} m up`,
    hasLocation: e.loc !== null,
    cheers: e.cheers,
  }));
}

/** "1 riding now", "12 riding now". */
export function ridingNowText(count: number): string {
  return `${count} riding now`;
}
