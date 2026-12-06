/**
 * The periods Freilauf Wrap looks back on: a calendar year (or the year so far) or a month, in
 * the ride's local time. Pure.
 */
import { dayKey } from '@freilauf/community';

export type WrapPeriod =
  { kind: 'year'; year: number } | { kind: 'month'; year: number; month: number };

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const MONTH_SHORT = MONTHS.map((m) => m.slice(0, 3));
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export const WEEKDAY_LONG = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

export function monthName(month: number): string {
  return MONTHS[(month - 1 + 12) % 12]!;
}

/** `2026` or `2026-03`: also the period's id. */
export function periodKey(p: WrapPeriod): string {
  return p.kind === 'year' ? String(p.year) : `${p.year}-${String(p.month).padStart(2, '0')}`;
}

export function parsePeriodKey(key: string): WrapPeriod | null {
  const y = /^(\d{4})$/.exec(key);
  if (y) return { kind: 'year', year: Number(y[1]) };
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    return { kind: 'month', year: Number(m[1]), month: Number(m[2]) };
  }
  return null;
}

/** Does a local day (`2026-03-14`) fall into the period? */
export function inPeriod(day: string, p: WrapPeriod): boolean {
  return day.startsWith(periodKey(p) + '-');
}

/** Still running at `today` (a local day): "so far". */
export function isRunning(p: WrapPeriod, today: string): boolean {
  return inPeriod(today, p);
}

/** "2026", "2026 so far", "March 2026", "March 2026 so far". */
export function periodLabel(p: WrapPeriod, today: string | null = null): string {
  const base = p.kind === 'year' ? String(p.year) : `${monthName(p.month)} ${p.year}`;
  return today !== null && isRunning(p, today) ? `${base} so far` : base;
}

/** "this year", "this month", "in March". */
export function periodNoun(p: WrapPeriod): string {
  return p.kind === 'year' ? 'this year' : `in ${monthName(p.month)}`;
}

export interface PeriodOption {
  period: WrapPeriod;
  key: string;
  label: string;
  rides: number;
}

/**
 * What the period picker offers, from the ride list's start times: the year so far (when it has
 * rides), last year, every other year with rides, then every month with rides (newest first).
 */
export function periodOptions(
  startTimes: readonly number[],
  nowMs: number,
  utcOffsetMin: (ms: number) => number,
): { years: PeriodOption[]; months: PeriodOption[] } {
  const today = dayKey(nowMs, utcOffsetMin(nowMs));
  const years = new Map<number, number>();
  const months = new Map<string, number>();
  for (const t of startTimes) {
    if (!Number.isFinite(t)) continue;
    const d = dayKey(t, utcOffsetMin(t));
    const y = Number(d.slice(0, 4));
    years.set(y, (years.get(y) ?? 0) + 1);
    const m = d.slice(0, 7);
    months.set(m, (months.get(m) ?? 0) + 1);
  }
  const thisYear = Number(today.slice(0, 4));
  for (const y of [thisYear, thisYear - 1]) if (!years.has(y)) years.set(y, 0);
  const yearList = [...years.entries()]
    .filter(([y, n]) => n > 0 || y === thisYear || y === thisYear - 1)
    .sort((a, b) => b[0] - a[0])
    .map(([year, rides]) => {
      const period: WrapPeriod = { kind: 'year', year };
      return { period, key: periodKey(period), label: periodLabel(period, today), rides };
    });
  const monthList = [...months.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([key, rides]) => {
      const period = parsePeriodKey(key)!;
      return { period, key, label: periodLabel(period, today), rides };
    });
  return { years: yearList, months: monthList };
}
