/**
 * Where the cards and chips over the ride scene go (docs/rendering.md): one list by priority, and
 * for each a few spots per view, of which the first free one wins. Before anything is left out the
 * cards take their shorter forms. Pure geometry in CSS pixels of the scene; SceneCards.tsx measures
 * the cards and puts them there.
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

/** A smaller scene keeps its room for the ride: a reminder goes to the row above it. */
export const SCENE_MIN = { width: 520, height: 300 } as const;

export interface Spot {
  name: string;
  /** Where the card may be. */
  area: Rect;
  /** Where it goes in it if nothing is there, 0 … 1 each way. */
  at: { x: number; y: number };
  /** That much (px) further down if it can. */
  down?: number;
  /** Only at its side, not somewhere in between. */
  aside?: boolean;
}

/** How much a card says, from all of it to the least. */
export const FORMS = ['full', 'compact', 'short', 'icon'] as const;
export type Form = (typeof FORMS)[number];

/** What stays for a while, in the order in which it is placed. */
export const CARDS = [
  'switch',
  'attribution',
  'itemRight',
  'itemLeft',
  'ghost',
  'dock',
  'event',
  'group',
  'middle',
  'wind',
  'draft',
  'brake',
] as const;
export type Card = (typeof CARDS)[number];

/** What is there for a moment: it takes what the others leave, so that nothing moves for it. */
export const PASSING = ['notice', 'incoming', 'reminder'] as const;
export type PassingCard = (typeof PASSING)[number];

/** Left out in this order where the scene is too small for all; the item slots never are. */
const GIVE_WAY: readonly Card[] = [
  'wind',
  'brake',
  'draft',
  'middle',
  'ghost',
  'dock',
  'group',
  'switch',
  'attribution',
  'event',
];

const FORMS_OF: Record<Card | PassingCard, readonly Form[]> = {
  switch: ['full', 'compact'],
  attribution: ['full'],
  itemRight: ['full', 'compact', 'short', 'icon'],
  itemLeft: ['full', 'compact', 'short', 'icon'],
  ghost: ['full', 'short'],
  dock: ['full', 'compact', 'short'],
  event: ['full', 'compact', 'short'],
  group: ['full', 'compact', 'short'],
  middle: ['full', 'compact', 'short'],
  wind: ['full', 'short'],
  draft: ['full', 'short'],
  brake: ['full'],
  notice: ['full', 'compact'],
  incoming: ['full', 'compact'],
  reminder: ['full', 'compact', 'short'],
};

/** In a small scene these cards are small from the start. */
const SMALL_SCENE = 640;
const SMALL_THERE: readonly string[] = [
  'event',
  'group',
  'dock',
  'itemLeft',
  'itemRight',
  'reminder',
];

/** Who gets shorter first: the chips, then the cards, then everything as short as it can be, the slots last. */
const CHIPS: readonly Card[] = ['ghost', 'middle', 'wind', 'draft'];
const SLOTS: readonly string[] = ['itemLeft', 'itemRight'];
const LEVELS = 5;

function formsOf(card: Card | PassingCard, s: SceneShape, level: number): readonly Form[] {
  const all = FORMS_OF[card];
  const least =
    level === 4 || (level === 3 && !SLOTS.includes(card))
      ? all.length - 1
      : level >= 2 || (level === 1 && CHIPS.includes(card as Card))
        ? 1
        : 0;
  const small =
    (s.width <= SMALL_SCENE && SMALL_THERE.includes(card)) ||
    (s.width <= 500 && CHIPS.includes(card as Card))
      ? 1
      : 0;
  return all.slice(Math.min(all.length - 1, Math.max(least, small)));
}

/** The gradient of the road view, what comes next and the green wave (roadRender.ts `hud`). */
function gradientZone(s: SceneShape): Rect {
  const line = Math.max(10, Math.min(15, 0.032 * s.height));
  const pad = Math.max(8, 0.03 * s.height);
  return {
    x0: s.width - pad - 10 * line,
    x1: s.width,
    // Under what is there already.
    y0: s.topRight,
    y1: Math.max(pad, s.topRight) + 5 * line,
  };
}

/** Where the own rider can be, for every steering position and slope. */
function riderZone({ view, width: w, height: h }: SceneShape): Rect {
  return view === 'side'
    ? { x0: 0.25 * w, x1: 0.56 * w, y0: 0.21 * h, y1: 0.83 * h }
    : { x0: 0.43 * w, x1: 0.8 * w, y0: 0.44 * h, y1: 0.95 * h };
}

/**
 * What the scenes draw themselves and no card may cover: the own rider and the gradient
 * (rendering.spec.ts compares them with the pictures).
 */
export function drawnZones(s: SceneShape): Rect[] {
  const { width: w, height: h } = s;
  return [
    riderZone(s),
    s.view === 'side'
      ? { x0: 0.33 * w, x1: 0.47 * w, y0: 0.83 * h, y1: 0.92 * h }
      : gradientZone(s),
  ];
}

/** Below this (%) the riders ahead are lower than the own one: the bottom is theirs. */
const DOWNHILL = -3;

/** A reminder keeps out of the place of a quick event, which may come while it is there. */
const eventPlace = ({ width: w, rem }: SceneShape): Rect => ({
  x0: 0,
  x1: 0.43 * w,
  y0: 0,
  y1: (w > SMALL_SCENE ? 8.5 : 7.25) * rem,
});

export interface Around {
  /** Freilauf Rumble: the item slots have the bottom corners. */
  rumble: boolean;
  /** Side view: the road climbs to where the group ahead is (`climbsInView`). */
  climbs: boolean;
}

/** The spots of a card, the best first. */
export function spotsOf(card: Card | PassingCard, s: SceneShape, around: Around): Spot[] {
  const { width: w, height: h, rem } = s;
  const pad = (w <= 560 ? 0.5 : 0.75) * rem;
  const right = w - pad;
  const low = h - pad;
  const spot = (
    name: string,
    area: [number, number, number, number],
    x: number,
    y: number,
  ): Spot => ({
    name,
    area: { x0: area[0], y0: area[1], x1: area[2], y1: area[3] },
    at: { x, y },
  });
  const all: [number, number, number, number] = [pad, pad, right, low];
  /** Free from top to bottom: left of the rider. */
  const left: typeof all = [pad, pad, (s.view === 'road' ? 0.43 : 0.25) * w - 2, low];
  const topLeft = spot('top left', left, 0, 0);
  const bottomLeft = spot('bottom left', left, 0, 1);
  /** Over the rider, from the left edge to the right one. */
  const over: typeof all = [pad, pad, right, riderZone(s).y0];

  switch (card) {
    case 'switch':
      return around.rumble ? [topLeft, bottomLeft] : [bottomLeft, topLeft];
    case 'attribution':
      // Left of the middle, where the rider's wheel is not; else over what is at the left.
      return [
        spot('bottom', [pad, h - 2 * rem, 0.5 * w, h - 1], 1, 1),
        spot('left', [pad, pad, left[2], h - 1], 0, 1),
        spot('beside', [pad, h - 2 * rem, right, h - 1], 0, 1),
        spot('top', all, 0, 0),
      ];
    case 'itemLeft':
      return [bottomLeft];
    case 'itemRight':
      return [spot('right', [(s.view === 'road' ? 0.8 : 0.56) * w, pad, right, low], 1, 1)];
    case 'ghost':
      // The road view writes the gradient under it.
      return s.view === 'road'
        ? [spot('right', [pad, pad, right, 0.4 * h], 1, 0)]
        : [spot('right', [0.56 * w, pad, right, low], 1, 0), topLeft];
    case 'dock':
      return s.view === 'road'
        ? [bottomLeft, spot('right', [0.8 * w, 0.4 * h, right, low], 1, 1)]
        : [spot('right', [0.5 * w + pad, pad, right, low], 1, 1)];
    case 'event': {
      // The brake is over it, at the top left.
      const down = h < SCENE_MIN.height ? 0 : 2.5 * rem;
      return s.view === 'road'
        ? [
            { ...spot('left', left, 0, 0), down },
            { ...spot('wide', all, 0, 0), down, aside: true },
          ]
        : [spot('right', [0.56 * w, pad, right, low], 1, 0), spot('over', over, 1, 0)];
    }
    case 'group': {
      if (s.view === 'road') return spotsOf('event', s, around);
      // A low row over the heads; where the road climbs up to it, under the road.
      const top = spot('over', over, 1, 0);
      const under = spot('under', [0.5 * w + 0.5 * rem, 0.74 * h, right, low], 1, 1);
      return around.climbs ? [under, top] : [top, under];
    }
    case 'middle':
      return s.view === 'road'
        ? [topLeft]
        : [topLeft, spot('right', [0.56 * w, pad, right, low], 1, 0)];
    case 'wind':
    case 'draft':
    case 'brake':
      if (s.view === 'side') return [spot('left', over, 0, 0), topLeft];
      return card === 'brake' ? [topLeft] : [spot('centre', over, 0.5, 0), topLeft];
    case 'notice':
      return [spot('centre', over, 0.5, 0), topLeft];
    case 'incoming':
      return [spot('left', left, 0, 0.45)];
    case 'reminder': {
      if (s.view === 'road') return [topLeft, spot('right', [0.6 * w, pad, right, 0.44 * h], 1, 0)];
      const bottom = spot('bottom', [0.5 * w + pad, 0.77 * h, right, low], 1, 1);
      const top = spot('top', over, 0.35, 0);
      return s.grade < DOWNHILL ? [top, bottom] : [bottom, top];
    }
  }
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
  const wish = {
    x: area.x0 + roomX * at.x,
    y: area.y0 + Math.min(roomY, roomY * at.y + (spot.down ?? 0)),
  };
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
      if (spot.aside && x !== wish.x) continue;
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

export interface Size {
  width: number;
  height: number;
}

export interface Placed {
  form: Form;
  spot: Spot;
  rect: Rect;
}

/** The size of a card in a form at this width at most, or null if its words do not fit then. */
export type Measure<C> = (card: C, form: Form, maxWidth: number) => Size | null;

const widthOf = (s: Spot): number => Math.floor(s.area.x1 - s.area.x0) - 1;

function place<C extends Card | PassingCard>(
  card: C,
  s: SceneShape,
  around: Around,
  level: number,
  cards: readonly Rect[],
  zones: readonly Rect[],
  measure: Measure<C>,
): Placed | null {
  const spots = spotsOf(card, s, around);
  const tries: [Form, Spot][] = [];
  for (const form of formsOf(card, s, level)) for (const spot of spots) tries.push([form, spot]);
  // Rather short than on the heads of the riders ahead.
  if (card === 'middle' || (card === 'group' && s.view === 'side'))
    tries.sort((a, b) => spots.indexOf(a[1]) - spots.indexOf(b[1]));
  for (const [form, spot] of tries) {
    const size = widthOf(spot) > 0 ? measure(card, form, widthOf(spot)) : null;
    const rect = size && placeIn(spot, size, cards, zones, 0.5 * s.rem);
    if (rect) return { form, spot, rect };
  }
  return null;
}

type Plan = Map<Card, Placed | null>;

function plan(
  cards: readonly Card[],
  shape: SceneShape,
  around: Around,
  level: number,
  measure: Measure<Card>,
  out: readonly Card[],
): Plan {
  const found: Plan = new Map();
  let zones = drawnZones(shape);
  const put = (card: Card): void => {
    const rects = [...found.values()].flatMap((p) => (p ? [p.rect] : []));
    const free = card === 'ghost' ? [riderZone(shape)] : zones;
    let placed = place(card, shape, around, level, rects, free, measure);
    if (card === 'ghost' && placed) {
      // It moves the gradient down, which needs the room then.
      const moved = drawnZones({ ...shape, topRight: placed.rect.y1 + 6 });
      if (rects.every((r) => isFree(r, [], moved, 0))) zones = moved;
      else placed = null;
    }
    found.set(card, placed);
  };
  for (const card of CARDS) if (cards.includes(card) && !out.includes(card)) put(card);
  // There may be room for one of them after all.
  for (const card of [...out].reverse()) if (cards.includes(card)) put(card);
  return found;
}

/**
 * Everything that stays, by priority: with room for all, as long as it can be; else first the chips
 * and then the cards get shorter; and only then something is left out (null), the least first.
 */
export function placeCards(
  cards: readonly Card[],
  shape: SceneShape,
  around: Around,
  measuring: Measure<Card>,
): Plan {
  const sizes = new Map<string, Size | null>();
  const measure: Measure<Card> = (card, form, maxWidth) => {
    const key = `${card} ${form} ${maxWidth}`;
    let size = sizes.get(key);
    if (size === undefined) sizes.set(key, (size = measuring(card, form, maxWidth)));
    return size;
  };
  let last: Plan = new Map();
  for (let level = 0; level < LEVELS; level++) {
    last = plan(cards, shape, around, level, measure, []);
    if ([...last.values()].every((p) => p)) return last;
  }
  const out: Card[] = [];
  for (const card of GIVE_WAY) {
    if (!cards.includes(card)) continue;
    out.push(card);
    last = plan(cards, shape, around, LEVELS - 1, measure, out);
    if ([...last].every(([c, p]) => p || out.includes(c))) break;
  }
  return last;
}

/** One card that no longer has room where it is, among others that stay; not longer than it was. */
export function placeAgain(
  card: Card,
  was: Form,
  shape: SceneShape,
  around: Around,
  others: readonly Rect[],
  measure: Measure<Card>,
): Placed | null {
  const least = FORMS.indexOf(was);
  return place(card, shape, around, 0, others, drawnZones(shape), (c, form, maxWidth) =>
    FORMS.indexOf(form) < least ? null : measure(c, form, maxWidth),
  );
}

/** Something for a moment, in what the others leave. */
export function placePassing(
  card: PassingCard,
  shape: SceneShape,
  around: Around,
  others: readonly Rect[],
  measure: Measure<PassingCard>,
): Placed | null {
  const zones = drawnZones(shape);
  if (card === 'reminder') {
    if (shape.width < SCENE_MIN.width || shape.height < SCENE_MIN.height) return null;
    if (shape.view === 'road') zones.push(eventPlace(shape));
  }
  return place(card, shape, around, 0, others, zones, measure);
}
