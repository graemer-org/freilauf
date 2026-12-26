/**
 * Where a drink or eat reminder goes in the ride scene (docs/reminders.md): a short list of spots
 * per view, the first free one wins. Pure geometry in CSS pixels of the scene; the reminder makes
 * way for everything else, never the other way round.
 */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface SceneShape {
  view: 'road' | 'side';
  width: number;
  height: number;
  /** One rem (px). */
  rem: number;
  /** Side view: the slope shown (%). */
  grade: number;
  /** Road view: the bottom of what is at the top right, above the gradient (px); 0 without. */
  topRight: number;
}

/** A smaller scene keeps its room for the ride: the reminder goes to the row above it. */
export const SCENE_MIN = { width: 520, height: 300 } as const;

export type SpotName = 'left' | 'right' | 'bottom' | 'top';

export interface Spot {
  name: SpotName;
  /** Where the card may be. */
  area: Rect;
  /** Where it goes in it if nothing is there, 0 … 1 each way. */
  at: { x: number; y: number };
}

/** Below this (%) the riders ahead are lower than the own one: the bottom is theirs. */
const DOWNHILL = -3;

/**
 * What the scenes draw themselves and no card may cover, for every steering position and slope:
 * the own rider and the gradient (rendering.spec.ts compares them with the pictures).
 */
export function drawnZones(s: SceneShape): Rect[] {
  const { width: w, height: h, rem } = s;
  if (s.view === 'side')
    return [
      { x0: 0.25 * w, x1: 0.56 * w, y0: 0.21 * h, y1: 0.83 * h },
      { x0: 0.33 * w, x1: 0.47 * w, y0: 0.83 * h, y1: h },
    ];
  const line = Math.max(10, Math.min(15, 0.032 * h));
  return [
    { x0: 0.43 * w, x1: 0.8 * w, y0: 0.44 * h, y1: h },
    // The gradient, what comes next and the green wave.
    { x0: w - 12 * rem, x1: w, y0: 0, y1: Math.max(0.75 * rem, s.topRight) + 5 * line },
    // The place of a quick event: it may come while the reminder is there.
    { x0: 0, x1: 0.43 * w, y0: 0, y1: (w > 640 ? 8.5 : 7.25) * rem },
  ];
}

export function reminderSpots(s: SceneShape): Spot[] {
  const { width: w, height: h } = s;
  const pad = 0.75 * s.rem;
  if (s.view === 'road')
    return [
      { name: 'left', area: { x0: pad, x1: 0.43 * w, y0: pad, y1: h - pad }, at: { x: 0, y: 0 } },
      {
        name: 'right',
        area: { x0: 0.6 * w, x1: w - pad, y0: pad, y1: 0.44 * h },
        at: { x: 1, y: 0 },
      },
    ];
  const bottom: Spot = {
    name: 'bottom',
    // Beside the notice of the map, which ends in the middle.
    area: { x0: 0.5 * w + pad, x1: w - pad, y0: 0.77 * h, y1: h - pad },
    at: { x: 1, y: 1 },
  };
  const top: Spot = {
    name: 'top',
    area: { x0: pad, x1: w - pad, y0: pad, y1: 0.21 * h },
    at: { x: 0.35, y: 0 },
  };
  return s.grade < DOWNHILL ? [top, bottom] : [bottom, top];
}

const hits = (a: Rect, b: Rect, gap: number): boolean =>
  a.x0 < b.x1 + gap && a.x1 > b.x0 - gap && a.y0 < b.y1 + gap && a.y1 > b.y0 - gap;

/** Free of all cards by a gap, and of what is drawn. */
export function isFree(card: Rect, cards: readonly Rect[], zones: readonly Rect[], gap: number) {
  return !cards.some((c) => hits(card, c, gap)) && !zones.some((z) => hits(card, z, 0));
}

/**
 * The place in a spot for a card of this size: the wished one, else the nearest beside or under
 * what is in the way; null if there is none.
 */
export function placeIn(
  spot: Spot,
  size: { width: number; height: number },
  cards: readonly Rect[],
  zones: readonly Rect[],
  gap: number,
): Rect | null {
  const { area, at } = spot;
  const roomX = area.x1 - area.x0 - size.width;
  const roomY = area.y1 - area.y0 - size.height;
  if (roomX < 0 || roomY < 0) return null;
  const wish = { x: area.x0 + roomX * at.x, y: area.y0 + roomY * at.y };
  const xs = [wish.x];
  const ys = [wish.y];
  for (const [list, g] of [
    [cards, gap],
    [zones, 0],
  ] as const)
    for (const r of list) {
      xs.push(r.x1 + g, r.x0 - g - size.width);
      ys.push(r.y1 + g, r.y0 - g - size.height);
    }
  let best: Rect | null = null;
  let bestAway = Infinity;
  for (const x of xs)
    for (const y of ys) {
      if (x < area.x0 || x > area.x0 + roomX || y < area.y0 || y > area.y0 + roomY) continue;
      const away = Math.abs(x - wish.x) + Math.abs(y - wish.y);
      if (away >= bestAway) continue;
      const card = { x0: x, x1: x + size.width, y0: y, y1: y + size.height };
      if (!isFree(card, cards, zones, gap)) continue;
      best = card;
      bestAway = away;
    }
  return best;
}
