import { describe, expect, it } from 'vitest';
import {
  WRAP_MEMORY_KEY,
  chalkWrittenIn,
  countChalkWritten,
  readWrapMemory,
  seasonYear,
  seasonalCard,
  writeWrapMemory,
} from './season';

const berlin = (ms: number) =>
  new Date(ms).getUTCMonth() >= 3 && new Date(ms).getUTCMonth() <= 9 ? 120 : 60;
const at = (y: number, m: number, d: number, h = 12) => Date.UTC(y, m - 1, d, h);
const rides2026 = [at(2026, 3, 1), at(2026, 7, 14)];

function memStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe('the Wrap season', () => {
  it('December offers the year ending, January the year just ended, never otherwise', () => {
    expect(seasonYear(at(2026, 12, 1, 0), 60)).toBe(2026);
    expect(seasonYear(at(2026, 12, 31, 22), 60)).toBe(2026);
    expect(seasonYear(at(2026, 12, 31, 23), 60)).toBe(2026); // 00:00 on 1 Jan local …
    expect(seasonYear(at(2027, 1, 1, 0), 60)).toBe(2026); // … is January: still 2026
    expect(seasonYear(at(2027, 1, 31, 12), 60)).toBe(2026);
    expect(seasonYear(at(2027, 2, 1, 0), 60)).toBeNull();
    expect(seasonYear(at(2026, 11, 30, 22), 60)).toBeNull();
    // 30 Nov 23:30 UTC is already 1 December in Berlin.
    expect(seasonYear(Date.UTC(2026, 10, 30, 23, 30), 60)).toBe(2026);
    expect(seasonYear(at(2026, 6, 15), 120)).toBeNull();
  });

  it('the start-screen card: in season, for a year with rides, unless dismissed', () => {
    expect(seasonalCard(at(2026, 12, 6), berlin, rides2026, [])).toEqual({
      year: 2026,
      title: 'Your 2026 Wrap is ready',
    });
    expect(seasonalCard(at(2027, 1, 20), berlin, rides2026, [])?.year).toBe(2026);
    expect(seasonalCard(at(2026, 12, 6), berlin, rides2026, [2026])).toBeNull();
    expect(seasonalCard(at(2027, 1, 20), berlin, rides2026, [2025])?.year).toBe(2026);
    expect(seasonalCard(at(2026, 10, 6), berlin, rides2026, [])).toBeNull();
    // A year without rides has nothing to show.
    expect(seasonalCard(at(2027, 12, 6), berlin, rides2026, [])).toBeNull();
    expect(seasonalCard(at(2026, 12, 6), berlin, [], [])).toBeNull();
  });
});

describe('the Wrap memory', () => {
  it('defaults when empty or damaged; storage errors are harmless', () => {
    expect(readWrapMemory(null)).toEqual({ dismissed: [], chalkWritten: {}, showName: false });
    const s = memStore();
    s.map.set(WRAP_MEMORY_KEY, '{oops');
    expect(readWrapMemory(s).showName).toBe(false);
    s.map.set(
      WRAP_MEMORY_KEY,
      JSON.stringify({
        dismissed: [2025, 'x'],
        chalkWritten: { bad: 3, '2026-03': 2 },
        showName: 'yes',
      }),
    );
    expect(readWrapMemory(s)).toEqual({
      dismissed: [2025],
      chalkWritten: { '2026-03': 2 },
      showName: false,
    });
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => writeWrapMemory(broken, { showName: true })).not.toThrow();
  });

  it('remembers dismissed years and "show my name"', () => {
    const s = memStore();
    writeWrapMemory(s, { dismissed: [2026] });
    writeWrapMemory(s, { showName: true });
    expect(readWrapMemory(s)).toMatchObject({ dismissed: [2026], showName: true });
  });

  it('counts chalk messages per local month', () => {
    const s = memStore();
    countChalkWritten(s, at(2026, 3, 10), 60);
    countChalkWritten(s, at(2026, 3, 31, 23), 60); // 1 April local
    countChalkWritten(s, at(2026, 3, 12), 60);
    const mem = readWrapMemory(s);
    expect(mem.chalkWritten).toEqual({ '2026-03': 2, '2026-04': 1 });
    expect(chalkWrittenIn(mem, '2026')).toBe(3);
    expect(chalkWrittenIn(mem, '2026-04')).toBe(1);
    expect(chalkWrittenIn(mem, '2025')).toBe(0);
  });
});
