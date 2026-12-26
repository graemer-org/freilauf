import { describe, expect, it } from 'vitest';
import type { Rect, SceneShape } from './reminderPlace';
import { drawnZones, isFree, placeIn, reminderSpots } from './reminderPlace';

const shape = (over: Partial<SceneShape> = {}): SceneShape => ({
  view: 'road',
  width: 655,
  height: 380,
  rem: 16,
  grade: 0,
  topRight: 0,
  ...over,
});
const size = { width: 240, height: 60 };

/** The first free spot, as the ride view picks it. */
function pick(s: SceneShape, cards: Rect[] = []): { name: string; card: Rect } | null {
  const zones = drawnZones(s);
  for (const spot of reminderSpots(s)) {
    const card = placeIn(spot, size, cards, zones, 8);
    if (!card) continue;
    expect(isFree(card, cards, zones, 8)).toBe(true);
    return { name: spot.name, card };
  }
  return null;
}

describe('the place of a reminder in the scene', () => {
  it('road view: on the left, under the place of the quick events', () => {
    expect(pick(shape())).toEqual({ name: 'left', card: { x0: 12, x1: 252, y0: 136, y1: 196 } });
  });

  it('road view: further down under what is there, then at the right above the rider', () => {
    const effects = { x0: 12, x1: 200, y0: 140, y1: 180 };
    expect(pick(shape(), [effects])).toMatchObject({ name: 'left', card: { y0: 188 } });
    const full = { x0: 12, x1: 200, y0: 130, y1: 370 };
    expect(pick(shape(), [full])).toMatchObject({ name: 'right', card: { x1: 643 } });
    expect(pick(shape({ topRight: 80 }), [full])).toBeNull();
  });

  it('side view: at the bottom right, or over the rider', () => {
    const s = shape({ view: 'side' });
    expect(pick(s)).toMatchObject({ name: 'bottom', card: { x1: 643, y1: 368 } });
    const group = { x0: 400, x1: 643, y0: 310, y1: 368 };
    expect(pick(s, [group])).toMatchObject({ name: 'top', card: { y0: 12 } });
    // Beside the chips that are up there.
    const chips = { x0: 12, x1: 170, y0: 12, y1: 40 };
    expect(pick(s, [group, chips])).toMatchObject({ name: 'top', card: { x0: 178 } });
    const ghost = { x0: 400, x1: 643, y0: 12, y1: 70 };
    expect(pick(s, [group, chips, ghost])).toBeNull();
  });

  it('side view downhill: over the rider first, as the riders ahead are lower', () => {
    expect(pick(shape({ view: 'side', grade: -6 }))).toMatchObject({ name: 'top' });
  });

  it('none when the card is larger than the spot', () => {
    expect(pick(shape({ width: 400, height: 200 }))).toBeNull();
  });
});
