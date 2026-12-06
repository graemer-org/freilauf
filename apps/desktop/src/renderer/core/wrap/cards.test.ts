import { describe, expect, it } from 'vitest';
import type { WrapCard } from './cards';
import { MAX_CARDS, buildCards, fmtDuration, fmtKm, posterFacts, shareText } from './cards';
import { demoHistory } from './demo';
import { computeWrap } from './stats';
import { testDigest as d } from './testDigest';

const Y = { kind: 'year', year: 2026 } as const;
const ids = (cards: WrapCard[]) => cards.map((c) => c.id);

describe('the story', () => {
  const full = computeWrap(demoHistory(2025, Date.UTC(2026, 11, 6)), Y, '2026-12-06');
  const cards = buildCards(full);

  it('a full year: 10–16 cards, intro first, poster last, a rider type before it', () => {
    expect(cards.length).toBeGreaterThanOrEqual(10);
    expect(cards.length).toBeLessThanOrEqual(MAX_CARDS);
    expect(cards[0]!.id).toBe('intro');
    expect(cards.at(-1)!.id).toBe('poster');
    expect(cards.at(-2)!.id).toBe('persona');
    for (const id of ['totals', 'comparison', 'routes', 'streak', 'rumble', 'ghost', 'power']) {
      expect(ids(cards)).toContain(id);
    }
    expect(new Set(ids(cards)).size).toBe(cards.length);
  });

  it('never shows a big zero or NaN', () => {
    for (const c of cards) {
      if (c.big) {
        expect(Number.isFinite(c.big.value)).toBe(true);
        expect(c.big.value).toBeGreaterThan(0);
      }
      for (const l of c.lines) expect(l).not.toMatch(/NaN|undefined|null/);
    }
  });

  it('leaves out every card whose data is absent', () => {
    const plain = computeWrap(
      Array.from({ length: 6 }, (_, i) =>
        d(`2026-0${i + 1}-1${i}T18:00`, {
          climbM: 0,
          kcal: null,
          fatG: null,
          carbG: null,
          best: { p5s: null, p1m: null, p5m: null, p20m: null },
          avgPowerW: 0,
          npW: 0,
        }),
      ),
      Y,
      '2027-01-01',
    );
    const got = ids(buildCards(plain));
    for (const id of [
      'climb',
      'energy',
      'routes',
      'streak',
      'power',
      'zones',
      'heart',
      'ghost',
      'rumble',
      'social',
      'workouts',
    ]) {
      expect(got).not.toContain(id);
    }
    expect(got).toEqual([
      'intro',
      'totals',
      'longest',
      'comparison',
      'rhythm',
      'months',
      'persona',
      'poster',
    ]);
  });

  it('1–3 rides: a short and kind version', () => {
    const one = buildCards(computeWrap([d('2026-05-01')], Y, '2027-01-01'));
    expect(ids(one)).toEqual(['intro', 'totals', 'poster']);
    expect(one[0]!.lines[0]).toMatch(/every big year starts/);
    const three = buildCards(
      computeWrap([d('2026-05-01'), d('2026-05-02'), d('2026-06-01')], Y, '2027-01-01'),
    );
    expect(ids(three)).toEqual(['intro', 'totals', 'longest', 'poster']);
  });

  it('no rides: one friendly card', () => {
    const none = buildCards(computeWrap([], Y, '2027-01-01'));
    expect(ids(none)).toEqual(['empty']);
    expect(none[0]!.title).toBe('No rides in 2026 yet');
  });

  it('the name appears only when given', () => {
    expect(buildCards(full)[0]!.title).toBe('This was 2026 so far');
    expect(buildCards(full, { name: 'Kim' })[0]!.title).toBe('Kim, this was 2026 so far');
    expect(JSON.stringify(buildCards(full))).not.toContain('Kim');
  });

  it('the poster and the copied text carry the key numbers and the rider type, nothing more', () => {
    const facts = posterFacts(full);
    expect(facts.map((f) => f.label).slice(0, 3)).toEqual(['Rides', 'Distance', 'Time']);
    const text = shareText(full);
    expect(text.split('\n')[0]).toBe('My Freilauf Wrap — 2026 so far');
    expect(text).toContain(`Rider type: ${full.persona!.name}`);
    expect(text).not.toMatch(/demo-|Anna|Ben/);
    expect(shareText(full, 'Kim').split('\n')[0]).toBe('Kim’s Freilauf Wrap — 2026 so far');
  });

  it('formats', () => {
    expect(fmtKm(12_345)).toBe('12.3 km');
    expect(fmtKm(1_234_567)).toBe('1,235 km');
    expect(fmtDuration(3600 * 3 + 720)).toBe('3 h 12 min');
    expect(fmtDuration(45 * 60)).toBe('45 min');
  });
});
