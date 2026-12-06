/**
 * The Wrap season on the start screen (docs/wrap.md): from 1 December to 31 January a card says
 * "Your <year> Wrap is ready" — in December for the year ending, in January for the year just
 * ended — when that year has rides. It can be dismissed for the season. Plus the small local
 * memory of Freilauf Wrap: dismissed seasons and chalk messages written per month. Pure apart
 * from the injected storage.
 */
import { dayKey } from '@freilauf/community';

/** The year whose Wrap the start screen offers at `nowMs`, or null outside the season. */
export function seasonYear(nowMs: number, utcOffsetMin: number): number | null {
  const day = dayKey(nowMs, utcOffsetMin);
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  if (month === 12) return year;
  if (month === 1) return year - 1;
  return null;
}

/** The start screen's Wrap card: shown in season, for a year with rides, unless dismissed. */
export function seasonalCard(
  nowMs: number,
  utcOffsetMin: (ms: number) => number,
  rideStartTimes: readonly number[],
  dismissed: readonly number[],
): { year: number; title: string } | null {
  const year = seasonYear(nowMs, utcOffsetMin(nowMs));
  if (year === null || dismissed.includes(year)) return null;
  const has = rideStartTimes.some(
    (t) => Number.isFinite(t) && dayKey(t, utcOffsetMin(t)).startsWith(`${year}-`),
  );
  return has ? { year, title: `Your ${year} Wrap is ready` } : null;
}

export interface WrapMemoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const WRAP_MEMORY_KEY = 'freilauf.wrap.v1';

export interface WrapMemory {
  /** Years whose start-screen card was dismissed. */
  dismissed: number[];
  /** Chalk messages written, per local month (`2026-03`). */
  chalkWritten: Record<string, number>;
  /** "Show my name" on the cards and images (off by default). */
  showName: boolean;
}

const EMPTY: WrapMemory = { dismissed: [], chalkWritten: {}, showName: false };

export function readWrapMemory(store: WrapMemoryStorage | null): WrapMemory {
  try {
    const raw = store?.getItem(WRAP_MEMORY_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<WrapMemory> | null) : null;
    if (!v || typeof v !== 'object') return { ...EMPTY, dismissed: [], chalkWritten: {} };
    const dismissed = Array.isArray(v.dismissed)
      ? v.dismissed.filter((y): y is number => Number.isInteger(y)).slice(-10)
      : [];
    const chalkWritten: Record<string, number> = {};
    if (v.chalkWritten && typeof v.chalkWritten === 'object') {
      for (const [k, n] of Object.entries(v.chalkWritten)) {
        if (/^\d{4}-\d{2}$/.test(k) && Number.isInteger(n) && n > 0) chalkWritten[k] = n;
      }
    }
    return { dismissed, chalkWritten, showName: v.showName === true };
  } catch {
    return { ...EMPTY, dismissed: [], chalkWritten: {} };
  }
}

export function writeWrapMemory(
  store: WrapMemoryStorage | null,
  patch: Partial<WrapMemory>,
): WrapMemory {
  const next = { ...readWrapMemory(store), ...patch };
  // At most the last 36 months of counters.
  const months = Object.keys(next.chalkWritten).sort().slice(-36);
  next.chalkWritten = Object.fromEntries(months.map((m) => [m, next.chalkWritten[m]!]));
  try {
    store?.setItem(WRAP_MEMORY_KEY, JSON.stringify(next));
  } catch {
    // full or blocked: forgotten, which is harmless
  }
  return next;
}

/** Counts one chalk message written now. */
export function countChalkWritten(
  store: WrapMemoryStorage | null,
  nowMs: number,
  utcOffsetMin: number,
): void {
  const month = dayKey(nowMs, utcOffsetMin).slice(0, 7);
  const mem = readWrapMemory(store);
  writeWrapMemory(store, {
    chalkWritten: { ...mem.chalkWritten, [month]: (mem.chalkWritten[month] ?? 0) + 1 },
  });
}

/** Chalk messages written in a period (`2026` or `2026-03`). */
export function chalkWrittenIn(mem: WrapMemory, periodKey: string): number {
  let n = 0;
  for (const [m, c] of Object.entries(mem.chalkWritten)) if (m.startsWith(periodKey)) n += c;
  return n;
}
