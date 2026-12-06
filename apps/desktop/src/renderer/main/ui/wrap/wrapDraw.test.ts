import { describe, expect, it } from 'vitest';
import { buildCards } from '../../../core/wrap/cards';
import { demoHistory } from '../../../core/wrap/demo';
import { computeWrap } from '../../../core/wrap/stats';
import { IMAGE_SIZES, buildWrapPalette, drawCardImage, imageFileName, wrapText } from './wrapDraw';

/** A 2D context that records every call and checks that each number given to it is finite. */
function fakeCtx() {
  const calls: string[] = [];
  const bad: string[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (s: string) => ({ width: s.length * 20 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop: () => {} });
      }
      return (...args: unknown[]) => {
        calls.push(prop);
        for (const a of args)
          if (typeof a === 'number' && !Number.isFinite(a)) bad.push(`${prop}(${args.join(',')})`);
      };
    },
    set(target, prop: string, value) {
      if (typeof value === 'number' && !Number.isFinite(value)) bad.push(`${prop}=${value}`);
      target[prop] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, bad, state };
}

describe('Wrap drawing', () => {
  const stats = computeWrap(
    demoHistory(2025, Date.UTC(2026, 11, 6)),
    { kind: 'year', year: 2026 },
    '2026-12-06',
  );
  const cards = buildCards(stats, { name: 'Kim' });

  it('the image sizes: 1080 × 1920 and 1080 × 1080', () => {
    expect(IMAGE_SIZES.portrait).toEqual({ width: 1080, height: 1920 });
    expect(IMAGE_SIZES.square).toEqual({ width: 1080, height: 1080 });
  });

  for (const dark of [false, true]) {
    it(`draws every card in both formats without a broken number (${dark ? 'dark' : 'light'})`, () => {
      const palette = buildWrapPalette(
        dark
          ? { bg: '#111114', surface: '#1c1c21', text: '#f2f2f5', accent: '#5aa0ff' }
          : { bg: '#f3f3f6', surface: '#ffffff', text: '#1b1b1f', accent: '#0b63d1' },
      );
      expect(palette.dark).toBe(dark);
      for (const card of cards) {
        for (const format of ['portrait', 'square'] as const) {
          const f = fakeCtx();
          drawCardImage(f.ctx, card, stats, { format, palette, label: '2026 so far', demo: true });
          expect(f.bad, `${card.id} ${format}`).toEqual([]);
          expect(f.calls).toContain('fillRect');
          expect(f.calls).toContain('fillText');
        }
      }
    });
  }

  it('the palette falls back on missing tokens', () => {
    const p = buildWrapPalette({});
    expect(p.dark).toBe(false);
    expect(p.zones).toHaveLength(7);
    expect(p.accent).toMatch(/^(#|rgb)/);
  });

  it('wraps text to fit, ellipsising the last line', () => {
    const measure = (s: string) => s.length;
    expect(wrapText(measure, 'one two three four', 9, 3)).toEqual(['one two', 'three', 'four']);
    expect(wrapText(measure, 'one two three four', 9, 2)).toEqual(['one two', 'three…']);
    // A single word longer than the line stays whole (names are capped where they are stored).
    expect(wrapText(measure, 'supercalifragilistic', 5, 1)).toEqual(['supercalifragilistic']);
    expect(wrapText(measure, '', 10, 2)).toEqual([]);
  });

  it('file names', () => {
    expect(imageFileName('2026', 'poster', 'portrait')).toBe(
      'freilauf-wrap-2026-poster-portrait.png',
    );
    expect(imageFileName('2026-03', 'totals', 'square')).toBe(
      'freilauf-wrap-2026-03-totals-square.png',
    );
  });
});
