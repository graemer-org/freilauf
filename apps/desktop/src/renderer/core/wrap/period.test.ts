import { describe, expect, it } from 'vitest';
import { demoHistory, isDemoId } from './demo';
import { inPeriod, parsePeriodKey, periodKey, periodLabel, periodOptions } from './period';

describe('periods', () => {
  it('keys, labels and membership', () => {
    const y = { kind: 'year', year: 2026 } as const;
    const m = { kind: 'month', year: 2026, month: 3 } as const;
    expect(periodKey(y)).toBe('2026');
    expect(periodKey(m)).toBe('2026-03');
    expect(parsePeriodKey('2026-03')).toEqual(m);
    expect(parsePeriodKey('2026-13')).toBeNull();
    expect(parsePeriodKey('x')).toBeNull();
    expect(periodLabel(y, '2026-12-06')).toBe('2026 so far');
    expect(periodLabel(y, '2027-01-02')).toBe('2026');
    expect(periodLabel(m, '2026-12-06')).toBe('March 2026');
    expect(inPeriod('2026-03-31', m)).toBe(true);
    expect(inPeriod('2026-04-01', m)).toBe(false);
    expect(inPeriod('2025-12-31', y)).toBe(false);
  });

  it('the picker: this year and last always, other years and months with rides, newest first', () => {
    const now = Date.UTC(2026, 11, 6, 12);
    const times = [
      Date.UTC(2024, 4, 3),
      Date.UTC(2026, 2, 1),
      Date.UTC(2026, 2, 9),
      Date.UTC(2025, 11, 31, 23, 30),
    ];
    const { years, months } = periodOptions(times, now, () => 60);
    expect(years.map((o) => [o.key, o.rides, o.label])).toEqual([
      ['2026', 3, '2026 so far'], // 31 Dec 23:30 UTC is 1 January in Berlin
      ['2025', 0, '2025'],
      ['2024', 1, '2024'],
    ]);
    expect(months.map((o) => o.key)).toEqual(['2026-03', '2026-01', '2024-05']);
  });
});

describe('the demo history', () => {
  const now = Date.UTC(2026, 11, 6, 12);
  it('is deterministic, marked and never in the future', () => {
    const a = demoHistory(2025, now);
    expect(demoHistory(2025, now)).toEqual(a);
    expect(a.length).toBeGreaterThan(100);
    expect(a.every((d) => isDemoId(d.id))).toBe(true);
    expect(a.every((d) => d.startedAt <= now)).toBe(true);
    expect(new Set(a.map((d) => d.id)).size).toBe(a.length);
    expect(isDemoId('2026-03-01-abc')).toBe(false);
  });
});
