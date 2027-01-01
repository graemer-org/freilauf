import { describe, expect, it } from 'vitest';
import type { Around, Card, Form, Measure, Near, Rect, SceneShape } from './scenePlace';
import {
  CARDS,
  FORMS,
  drawnZones,
  isFree,
  placeCards,
  placeIn,
  placePassing,
  spotsOf,
} from './scenePlace';

const shape = (over: Partial<SceneShape> = {}): SceneShape => ({
  view: 'road',
  width: 655,
  height: 380,
  rem: 16,
  topRight: 0,
  ...over,
});
const plain: Around = { rumble: false };
const near = (over: Partial<Near> = {}): Near => ({
  slope: 0,
  ahead: false,
  behind: false,
  line: false,
  cape: false,
  ...over,
});

describe('the place of a reminder in the scene', () => {
  const pick = (s: SceneShape, cards: Rect[] = []): { name: string; card: Rect } | null => {
    const at = placePassing('reminder', s, plain, cards, () => ({ width: 240, height: 60 }));
    if (!at) return null;
    expect(isFree(at.rect, cards, drawnZones(s), 8)).toBe(true);
    return { name: at.spot.name, card: at.rect };
  };

  it('road view: on the left, under the place of the quick events', () => {
    expect(pick(shape())).toEqual({
      name: 'top left',
      card: { x0: 12, x1: 252, y0: 136, y1: 196 },
    });
  });

  it('road view: further down under what is there, then at the right above the rider', () => {
    const effects = { x0: 12, x1: 200, y0: 140, y1: 180 };
    expect(pick(shape(), [effects])).toMatchObject({ name: 'top left', card: { y0: 188 } });
    const full = { x0: 12, x1: 200, y0: 130, y1: 370 };
    expect(pick(shape(), [full])).toMatchObject({ name: 'right', card: { x1: 643 } });
    const ghost = { x0: 520, x1: 643, y0: 12, y1: 74 };
    expect(pick(shape({ topRight: 80 }), [full, ghost])).toBeNull();
  });

  it('side view: at the bottom right, or over the rider', () => {
    const s = shape({ view: 'side', near: near({ ahead: true, line: true }) });
    expect(pick(s)).toMatchObject({ name: 'bottom', card: { x1: 643, y1: 368 } });
    const group = { x0: 400, x1: 643, y0: 310, y1: 368 };
    expect(pick(s, [group])).toMatchObject({ name: 'top', card: { y0: 12 } });
    // Beside the chips that are up there.
    const chips = { x0: 12, x1: 170, y0: 12, y1: 40 };
    const tall = { ...group, y0: 190 };
    expect(pick(shape({ view: 'side' }), [tall, chips])).toMatchObject({
      name: 'top',
      card: { x0: 178 },
    });
    const ghost = { x0: 400, x1: 643, y0: 12, y1: 70 };
    expect(pick(s, [group, chips, ghost])).toBeNull();
  });

  it('side view downhill: over the rider first, as the riders ahead are lower', () => {
    expect(pick(shape({ view: 'side', near: near({ slope: -0.16 }) }))).toMatchObject({
      name: 'top',
    });
  });

  it('none in a small scene', () => {
    expect(pick(shape({ width: 500 }))).toBeNull();
    expect(pick(shape({ height: 290 }))).toBeNull();
  });
});

/** About the sizes the cards have, in rem: as long as possible, then shorter. */
const SIZES: Record<Card, [number, number][]> = {
  switch: [
    [6.5, 2],
    [5.2, 1.7],
  ],
  attribution: [[9.5, 1]],
  itemRight: [
    [13.5, 4.5],
    [10, 3.6],
    [6.25, 4.6],
    [2.7, 2.7],
  ],
  itemLeft: [
    [13.5, 4.5],
    [10, 3.6],
    [6.25, 4.6],
    [2.7, 2.7],
  ],
  ghost: [
    [8.5, 4],
    [5, 2],
  ],
  dock: [
    [17, 4],
    [12, 3],
    [9, 2.6],
    [9, 2.6],
  ],
  event: [
    [22, 5],
    [16, 3.6],
    [11, 2.6],
  ],
  group: [
    [21, 5],
    [16, 3.6],
    [11, 2.6],
    [8, 1.8],
  ],
  middle: [
    [14, 8],
    [10, 4],
    [5, 2.2],
  ],
  wind: [
    [18, 1.8],
    [10, 1.8],
  ],
  draft: [
    [13, 1.8],
    [7, 1.8],
  ],
  brake: [[7, 1.8]],
};

const measureAt =
  (rem: number): Measure<Card> =>
  (card, form, maxWidth) => {
    const forms = SIZES[card];
    const at = card === 'ghost' || card === 'wind' || card === 'draft' ? form !== 'full' : null;
    const [w, h] = forms[at === null ? FORMS.indexOf(form) : Number(at)]!;
    return w * rem <= maxWidth ? { width: w * rem, height: h * rem } : null;
  };

/** The scenes of windows from 1920×1080 down to 720×480. */
const SCENES = [
  [990, 487, 17.76],
  [769, 395, 16.5],
  [655, 380, 15.84],
  [562, 328, 15.3],
  [459, 234, 15],
  [407, 184, 15],
  [365, 115, 15],
] as const;

describe('the cards and chips over the scene', () => {
  const all = (s: SceneShape, cards: readonly Card[], around = plain) =>
    placeCards(cards, s, around, measureAt(s.rem));

  /** With nobody, a group ahead and friends all round, on the level, up and down. */
  const NEAR = [
    near(),
    ...[-0.2, 0, 0.24].map((slope) => near({ slope, ahead: true, line: true })),
    near({ ahead: true, behind: true }),
  ];

  it('never lie on each other or on what is drawn, whatever is there', () => {
    const optional: Card[] = CARDS.filter((c) => c !== 'switch' && c !== 'attribution');
    for (const [width, height, rem] of SCENES)
      for (const view of ['road', 'side'] as const)
        for (const beside of view === 'side' ? NEAR : [undefined])
          for (let bits = 0; bits < 1 << optional.length; bits++) {
            const cards = CARDS.filter(
              (c) => !optional.includes(c) || bits & (1 << optional.indexOf(c)),
            );
            const rumble = cards.includes('itemLeft');
            // The slots come in a pair, and never with the dock.
            if (rumble !== cards.includes('itemRight') || (rumble && cards.includes('dock')))
              continue;
            const s = shape({
              view,
              width,
              height,
              rem,
              ...(beside ? { near: { ...beside, cape: rumble } } : {}),
            });
            const plan = all(s, cards, { rumble });
            const placed = [...plan].flatMap(([card, p]) => (p ? [{ card, rect: p.rect }] : []));
            const ghost = plan.get('ghost');
            const zones = drawnZones({ ...s, topRight: ghost ? ghost.rect.y1 + 6 : 0 });
            const free = placed.every(
              ({ rect: r }, i) =>
                r.x0 >= 0 &&
                r.y0 >= 0 &&
                r.x1 <= width &&
                r.y1 <= height &&
                isFree(
                  r,
                  placed.slice(i + 1).map((p) => p.rect),
                  zones,
                  1,
                ),
            );
            if (!free) expect.fail(`${width} ${view} ${cards.join()}: ${JSON.stringify(placed)}`);
          }
  }, 60_000);

  it('get shorter before one is left out: the chips first', () => {
    const cards: Card[] = ['switch', 'attribution', 'ghost', 'group', 'wind', 'draft'];
    const forms = (s: SceneShape): (Form | undefined)[] => {
      const plan = all(s, cards);
      return (['group', 'wind', 'draft'] as const).map((c) => plan.get(c)?.form);
    };
    expect(forms(shape({ width: 990, height: 487, rem: 17.76 }))).toEqual(['full', 'full', 'full']);
    expect(forms(shape({ view: 'side', width: 990, height: 487, rem: 17.76 }))[0]).toBe('full');
    expect(forms(shape({ width: 459, height: 234, rem: 15 }))).toEqual(['short', 'short', 'short']);
  });

  it('are left out by priority in a tiny scene, the event never', () => {
    const cards: Card[] = [...CARDS].filter((c) => c !== 'itemLeft' && c !== 'itemRight');
    const plan = all(shape({ width: 365, height: 115, rem: 15 }), cards);
    expect(plan.get('event')).toBeTruthy();
    expect(plan.get('wind') ?? null).toBeNull();
  });

  it('stay where they are when the brake comes in the road view', () => {
    const s = shape({ width: 990, height: 487, rem: 17.76 });
    const cards: Card[] = ['switch', 'attribution', 'ghost', 'event', 'wind', 'draft'];
    const before = all(s, cards);
    const after = all(s, [...cards, 'brake']);
    for (const c of cards) expect(after.get(c), c).toEqual(before.get(c));
    expect(after.get('brake')).toBeTruthy();
  });

  it('put the group under the road where the side view climbs, and over the heads else', () => {
    const s = shape({ view: 'side' });
    const at = (slope: number) =>
      all({ ...s, near: near({ slope, ahead: true, line: true }) }, ['group']).get('group')!;
    expect(at(0).spot.name).toBe('right');
    expect(at(0).rect.y0).toBeLessThan(0.05 * s.height);
    expect(at(0.24).spot.name).toBe('under');
    expect(at(0.24).rect.y1).toBeGreaterThan(0.95 * s.height);
  });

  it('say how far the next gate is at the end of the road, never on a rider there', () => {
    const size = () => ({ width: 75, height: 29 });
    const pick = (s: SceneShape, cards: Rect[] = []) => placePassing('gate', s, plain, cards, size);
    for (const [width, height, rem] of SCENES)
      for (const slope of [-0.2, -0.05, 0, 0.05, 0.2])
        for (const ahead of [false, true])
          for (const line of [false, true]) {
            const s = shape({
              width,
              height,
              rem,
              view: 'side',
              near: near({ slope, ahead, line }),
            });
            const at = pick(s);
            if (at) expect(isFree(at.rect, [], drawnZones(s), 0)).toBe(true);
          }
    const s = shape({ view: 'side', near: near({ ahead: true }) });
    expect(pick(s)!.spot.name).toBe('lane');
    const slot = { x0: 430, x1: 643, y0: 290, y1: 368 };
    expect(pick(s, [slot])).toMatchObject({ spot: { name: 'ahead' }, rect: { x1: 643 } });
    expect(pick(shape())).toBeNull();
  });

  it('keep the road ahead free up to the horizon in the road view', () => {
    const cards: Card[] = CARDS.filter((c) => c !== 'itemLeft' && c !== 'itemRight');
    for (const [width, height, rem] of SCENES) {
      const s = shape({ width, height, rem });
      for (const p of all(s, cards).values())
        if (p && p.rect.x1 > 0.43 * width && p.rect.x0 < 0.6 * width)
          expect(p.rect.y1, `${width} ${p.spot.name}`).toBeLessThanOrEqual(
            Math.max(0.22 * height, 3.2 * rem),
          );
    }
  });

  it('go beside what is in the way, or nowhere', () => {
    const spot = spotsOf('brake', shape(), plain)[0]!;
    const size = { width: 100, height: 30 };
    expect(placeIn(spot, size, [{ x0: 12, x1: 200, y0: 12, y1: 40 }], [], 8)).toMatchObject({
      x0: 12,
      y0: 48,
    });
    expect(placeIn(spot, { width: 900, height: 30 }, [], [], 8)).toBeNull();
  });
});
