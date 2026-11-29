import { DEFAULT_RELAY_URLS } from '@freilauf/p2p';
import type { BoardEntry } from '@freilauf/p2p/board';
import { describe, expect, it } from 'vitest';
import { boardCards, boardRelays, countText, MAP_HEIGHT, MAP_WIDTH, mapDots } from './boardModel';
import * as boardModel from './boardModel';
import * as worldMap from './worldMap';
import { LAND_PATH } from './worldMap';

const entry = (over: Partial<BoardEntry> = {}): BoardEntry => ({
  id: 'a'.repeat(64),
  rideId: '0123456789abcdef',
  name: 'Kai',
  mode: 'route',
  elapsedS: 1930,
  km: 12.4,
  up: 340,
  loc: { lat: 47.5, lon: 11.5 },
  cheers: true,
  ...over,
});

describe('the board on the phone', () => {
  it('lists pseudonyms or "A rider", and hides pseudonyms on request', () => {
    const cards = boardCards(
      [entry(), entry({ id: 'b'.repeat(64), name: null, mode: 'free' })],
      false,
    );
    expect(cards.map((c) => c.name)).toEqual(['Kai', 'A rider']);
    expect(cards[0]).toMatchObject({ status: 'Route · 32 min', detail: '12.4 km · 340 m up' });
    expect(boardCards([entry()], true)[0]!.name).toBe('A rider');
    expect(countText(1)).toBe('1 riding now');
  });

  it('puts one dot per grid cell on the map', () => {
    const dots = mapDots([
      entry(),
      entry({ id: 'b'.repeat(64) }),
      entry({ id: 'c'.repeat(64), loc: { lat: -34, lon: 151 } }),
      entry({ id: 'd'.repeat(64), loc: null }),
    ]);
    expect(dots).toHaveLength(2);
    expect(dots[0]).toMatchObject({ count: 2, x: (11.5 + 180) * 2, y: (84 - 47.5) * 2 });
    for (const d of dots) {
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.x).toBeLessThanOrEqual(MAP_WIDTH);
      expect(d.y).toBeLessThanOrEqual(MAP_HEIGHT);
    }
  });

  it('projects like the generated outline', () => {
    for (const k of ['MAP_SCALE', 'MAP_NORTH', 'MAP_SOUTH', 'MAP_WIDTH', 'MAP_HEIGHT'] as const) {
      expect(boardModel[k], k).toBe(worldMap[k]);
    }
  });

  it('keeps the embedded land outline small', () => {
    expect(LAND_PATH.length).toBeLessThan(10_000);
    expect(LAND_PATH).toMatch(/^M\d/);
  });

  it('reads the relays from the override when valid', () => {
    expect(boardRelays(null)).toEqual([...DEFAULT_RELAY_URLS]);
    expect(boardRelays('["ws://127.0.0.1:7000"]')).toEqual(['ws://127.0.0.1:7000']);
    expect(boardRelays('["http://x"]')).toEqual([...DEFAULT_RELAY_URLS]);
    expect(boardRelays('nope')).toEqual([...DEFAULT_RELAY_URLS]);
  });
});
