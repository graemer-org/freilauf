import { describe, expect, it } from 'vitest';
import {
  CARD_MS,
  COUNT_UP_MS,
  countUpValue,
  formatBig,
  initialNav,
  keyAction,
  navReducer,
  segmentFill,
  tapAction,
} from './wrapNav';
import type { NavAction, NavState } from './wrapNav';

const run = (s: NavState, ...actions: NavAction[]): NavState => actions.reduce(navReducer, s);

describe('Wrap story navigation', () => {
  it('steps forward and back within the story', () => {
    let s = initialNav(4);
    expect(s).toEqual({ index: 0, count: 4, paused: false, elapsedMs: 0 });
    s = run(s, { type: 'prev' });
    expect(s.index).toBe(0);
    s = run(s, { type: 'next' }, { type: 'next' });
    expect(s.index).toBe(2);
    s = run(s, { type: 'prev' });
    expect(s.index).toBe(1);
    s = run(s, { type: 'goto', index: 99 });
    expect(s.index).toBe(3);
    s = run(s, { type: 'goto', index: -5 });
    expect(s.index).toBe(0);
  });

  it('autoplay moves on after a card’s time and stops on the last card', () => {
    let s = initialNav(3);
    s = run(s, { type: 'tick', ms: CARD_MS / 2 });
    expect(s.index).toBe(0);
    expect(segmentFill(s, 0)).toBeCloseTo(0.5);
    s = run(s, { type: 'tick', ms: CARD_MS / 2 });
    expect(s.index).toBe(1);
    expect(segmentFill(s, 0)).toBe(1);
    expect(segmentFill(s, 1)).toBe(0);
    expect(segmentFill(s, 2)).toBe(0);
    s = run(s, { type: 'tick', ms: CARD_MS }, { type: 'tick', ms: CARD_MS });
    expect(s).toMatchObject({ index: 2, paused: true, elapsedMs: CARD_MS });
    // Next on the last card does not wrap around; play then starts over.
    s = run(s, { type: 'next' });
    expect(s.index).toBe(2);
    s = run(s, { type: 'togglePause' });
    expect(s).toMatchObject({ index: 0, paused: false });
  });

  it('pause holds the card; ticks change nothing while paused', () => {
    let s = run(initialNav(3), { type: 'tick', ms: 1000 }, { type: 'togglePause' });
    const held = run(s, { type: 'tick', ms: CARD_MS * 3 });
    expect(held).toEqual(s);
    s = run(s, { type: 'togglePause' }, { type: 'tick', ms: CARD_MS });
    expect(s.index).toBe(1);
    expect(run(s, { type: 'pause' }, { type: 'pause' }).paused).toBe(true);
  });

  it('without autoplay (reduced motion), or with one card, it starts paused', () => {
    expect(initialNav(10, false).paused).toBe(true);
    expect(initialNav(1).paused).toBe(true);
    expect(run(initialNav(10, false), { type: 'tick', ms: CARD_MS * 2 }).index).toBe(0);
  });

  it('keys and taps', () => {
    expect(keyAction('ArrowRight')).toEqual({ type: 'next' });
    expect(keyAction('ArrowLeft')).toEqual({ type: 'prev' });
    expect(keyAction(' ')).toEqual({ type: 'togglePause' });
    expect(keyAction('Escape')).toBe('close');
    expect(keyAction('a')).toBeNull();
    expect(tapAction(0.1)).toEqual({ type: 'prev' });
    expect(tapAction(0.5)).toEqual({ type: 'next' });
    expect(tapAction(0.95)).toEqual({ type: 'next' });
  });

  it('numbers count up, or stand still with reduced motion', () => {
    expect(countUpValue(1000, 0, false)).toBe(0);
    const mid = countUpValue(1000, COUNT_UP_MS / 2, false);
    expect(mid).toBeGreaterThan(500);
    expect(mid).toBeLessThan(1000);
    expect(countUpValue(1000, COUNT_UP_MS, false)).toBe(1000);
    expect(countUpValue(1000, 0, true)).toBe(1000);
    expect(formatBig(12345.678, 1)).toBe('12,345.7');
    expect(formatBig(42, 0)).toBe('42');
  });
});
