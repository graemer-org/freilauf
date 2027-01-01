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
  /** Side view: what is there beside the own rider; nothing if absent. */
  near?: Near;
  /** Road view: the bottom of what is at the top right, above the gradient (px); 0 without. */
  topRight: number;
}

/** The side view's picture as far as cards must know it (groupScene.ts `NearState`). */
export interface Near {
  /** The slope of the road as drawn, up to the right; within SLOPE_PLAY. */
  slope: number;
  /** Others ride ahead (to the right) or behind; not the ghost, which one can see through. */
  ahead: boolean;
  behind: boolean;
  /** Some of them are in line with the rider: lower in the picture than those on the far side. */
  line: boolean;
  /** The own rider may wear the rain cape: a Freilauf Rumble. */
  cape: boolean;
}
const NOBODY: Near = { slope: 0, ahead: false, behind: false, line: false, cape: false };

/** The real slope is that near to the one the cards are placed for. */
export const SLOPE_PLAY = 0.027;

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
export const PASSING = ['notice', 'incoming', 'reminder', 'gate'] as const;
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
  dock: ['full', 'compact', 'short', 'icon'],
  event: ['full', 'compact', 'short'],
  group: ['full', 'compact', 'short', 'icon'],
  middle: ['full', 'compact', 'short'],
  wind: ['full', 'short'],
  draft: ['full', 'short'],
  brake: ['full'],
  notice: ['full', 'compact'],
  incoming: ['full', 'compact'],
  reminder: ['full', 'compact', 'short'],
  gate: ['full'],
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
      ? all.length - (level === 3 && (card === 'group' || card === 'dock') ? 2 : 1)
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

/** The measures of the side view (sceneRender.ts `resize`). */
function sideMeasures({ width: w, height: h }: SceneShape) {
  const px = Math.max(8, Math.min(h * 0.32, w * 0.17));
  return { px, x: 0.4 * w, y: 0.77 * h, half: Math.max(4, Math.min(0.085 * h, 0.5 * px)) };
}

/**
 * Side view: where other riders can be, from their names down to their wheels. All the way to the
 * edge ahead or behind and not where they are right now, so that no card moves with a gap; in
 * columns, as the road tilts.
 */
function othersZone(s: SceneShape, n: Near): Rect[] {
  const { px, x: own, y, half } = sideMeasures(s);
  const far = 0.682 * half;
  const name = 1.2 * Math.max(10, Math.min(16, 0.035 * s.height)) + 4;
  // Too small for them: a card may be on a name there, never on a head.
  const names = s.height >= SCENE_MIN.height ? name : 0;
  const columns = 15;
  const column = s.width / columns;
  const zones: Rect[] = [];
  for (let i = 0; i < columns; i++) {
    const [x0, x1] = [i * column, (i + 1) * column];
    if (!(x0 >= own - 1 ? n.ahead : n.behind)) continue;
    let top = Infinity;
    let bottom = -Infinity;
    for (const slope of [n.slope - SLOPE_PLAY, n.slope + SLOPE_PLAY])
      for (const x of [x0, x1]) {
        bottom = Math.max(bottom, y - slope * (x - own));
        // The head leans back with the bike on a climb, and forward downhill.
        for (const r of [-0.2, 0.2]) {
          const wheels = x - (HEAD.x - HEAD.y * slope + r) * px;
          top = Math.min(top, y - slope * (wheels - own));
        }
      }
    zones.push({
      x0,
      x1,
      y0: top - far - HEAD.top * 0.924 * px - names,
      y1: bottom + 1 - (n.line ? 0 : far),
    });
  }
  return zones;
}
/** The head over the contact point of a rider's bike (m, riderPose.ts), and its highest point. */
const HEAD = { x: 0.26, y: 1.5, top: 1.7 } as const;

/** Side view: the rain cape round the own rider in every steering position, in slices. */
function capeZone(s: SceneShape): Rect[] {
  const { px, x, y, half } = sideMeasures(s);
  const cx = x + 0.05 * px;
  const cy = y - 0.85 * px;
  const [rx, ry] = [1.25 * px + 2, 1.12 * px + 2];
  const steer = 0.62 * half;
  const wide = (dy: number): number => {
    const t = Math.max(0, Math.abs(dy) - steer) / ry;
    return t < 1 ? rx * Math.sqrt(1 - t * t) : 0;
  };
  const slices = 10;
  const tall = (2 * (ry + steer)) / slices;
  return Array.from({ length: slices }, (_, i) => {
    const a = -ry - steer + i * tall;
    const half = Math.max(wide(a), wide(a + tall), a < 0 && a + tall > 0 ? rx : 0);
    return { x0: cx - half, x1: cx + half, y0: cy + a, y1: cy + a + tall };
  });
}

/** Road view: the road ahead up to the horizon. Only at the very top is there room over it. */
const overRoad = ({ height, rem }: SceneShape): number => Math.max(0.22 * height, 3.2 * rem);
const roadZone = (s: SceneShape): Rect => ({
  x0: 0.43 * s.width,
  x1: 0.6 * s.width,
  y0: overRoad(s),
  y1: s.height,
});

/**
 * What the scenes draw themselves and no card may cover: the own rider and the gradient, the road
 * ahead, and in the side view the other riders and the rain cape
 * (rendering.spec.ts compares them with the pictures).
 */
export function drawnZones(s: SceneShape): Rect[] {
  const { width: w, height: h } = s;
  if (s.view === 'road') return [riderZone(s), gradientZone(s), roadZone(s)];
  const near = s.near ?? NOBODY;
  return [
    riderZone(s),
    { x0: 0.33 * w, x1: 0.47 * w, y0: 0.83 * h, y1: 0.92 * h },
    ...(near.ahead || near.behind ? othersZone(s, near) : []),
    ...(near.cape ? capeZone(s) : []),
  ];
}

/** Steeper than this (as drawn), the riders ahead are up where the cards are, or down there. */
const STEEP = 0.05;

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
  const road = s.view === 'road';
  /** Free from top to bottom: left of the rider. */
  const left: typeof all = [pad, pad, (road ? 0.43 : 0.25) * w - 2, low];
  const topLeft = spot('top left', left, 0, 0);
  const bottomLeft = spot('bottom left', left, 0, 1);
  /** Along the top edge, over the road and the riders. */
  const over: typeof all = [pad, pad, right, road ? overRoad(s) : riderZone(s).y0];
  /** Side view, right of the rider: over the riders ahead, or under the road. */
  const slope = s.near?.slope ?? 0;
  const high = spot('right', [0.47 * w + 0.5 * rem, pad, right, 0.5 * h], 1, 0);
  const under = spot('under', [0.47 * w + 0.5 * rem, 0.5 * h, right, low], 1, 1);
  const upOrDown = slope > STEEP ? [under, high] : [high, under];

  switch (card) {
    case 'switch':
      return around.rumble ? [topLeft, bottomLeft] : [bottomLeft, topLeft];
    case 'attribution':
      // Left of the middle, where the rider's wheel is not; else over what is at the left.
      return [
        spot('bottom', [pad, h - 2 * rem, (road ? 0.43 : 0.5) * w, h - 1], 1, 1),
        spot('left', [pad, pad, left[2], h - 1], 0, 1),
        spot('beside', [pad, h - 2 * rem, right, h - 1], 0, 1),
        spot('top', all, 0, 0),
      ];
    case 'itemLeft':
      return road ? [bottomLeft] : [bottomLeft, topLeft];
    case 'itemRight':
      return road ? [spot('right', [0.8 * w, pad, right, low], 1, 1)] : [under];
    case 'ghost':
      // The road view writes the gradient under it.
      return road
        ? [spot('right', [0.6 * w, pad, right, 0.4 * h], 1, 0)]
        : [high, spot('over', over, 1, 0), topLeft];
    case 'dock':
      return road
        ? [bottomLeft, spot('right', [0.8 * w, 0.4 * h, right, low], 1, 1)]
        : slope < -STEEP
          ? [high, under]
          : [under, high];
    case 'event': {
      // The brake is over it, at the top left.
      const down = h < SCENE_MIN.height ? 0 : 2.5 * rem;
      return road
        ? [
            { ...spot('left', left, 0, 0), down },
            { ...spot('wide', over, 0, 0), down, aside: true },
          ]
        : [...upOrDown, spot('over', over, 1, 0)];
    }
    case 'group':
      return road ? spotsOf('event', s, around) : [...upOrDown, spot('over', over, 1, 0)];
    case 'middle':
      return road ? [topLeft] : [topLeft, spot('over', over, 0, 0), high];
    case 'wind':
    case 'draft':
      return road
        ? [topLeft, spot('over', over, 0.5, 0)]
        : [spot('over', over, 0, 0), topLeft, high, under];
    case 'brake':
      return road
        ? [topLeft, spot('over', over, 0, 0)]
        : [spot('over', over, 0, 0), topLeft, high, under];
    case 'notice': {
      const centre = spot('centre', over, 0.5, 0);
      if (road) return [centre, topLeft];
      // In more lines beside what is there: at the right, or left of the rain cape.
      return [
        centre,
        topLeft,
        high,
        spot('corner', [0.73 * w, pad, right, 0.5 * h], 1, 0),
        spot('side', [pad, pad, 0.2 * w, low], 0, 0),
        under,
      ];
    }
    case 'incoming':
      return [spot('left', left, 0, 0.45)];
    case 'reminder': {
      if (road) return [topLeft, spot('right', [0.6 * w, pad, right, 0.44 * h], 1, 0)];
      const top = spot('top', over, 0.35, 0);
      const bottom = [
        { ...under, name: 'bottom' },
        // Narrower and with more lines, right of the rider.
        spot('bottom', [0.56 * w, 0.5 * h, right, low], 1, 1),
      ];
      return slope < -STEEP ? [top, ...bottom] : [...bottom, top];
    }
    case 'gate': {
      // Only the side view has it: at the end of the road ahead, on the near lane if that is free,
      // else over those who ride there.
      if (road) return [];
      const { x, y } = sideMeasures(s);
      const end = Math.min(low, y - slope * (w - x));
      return [
        spot('lane', [0.8 * w, end, right, low], 1, 0),
        // In a small scene at the top, as the names have no room of their own there (othersZone).
        spot('ahead', [0.8 * w, pad, right, end], 1, h < SCENE_MIN.height ? 0 : 1),
        high,
        under,
      ];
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
  // Only what reaches into the spot can be in the way.
  const near = cards.filter((r) => hits(area, r, gap));
  const drawn = zones.filter((r) => hits(area, r, 0));
  const xs = new Set([wish.x]);
  const ys = new Set([wish.y]);
  for (const [list, g] of [
    [near, gap],
    [drawn, 0],
  ] as const)
    for (const r of list) {
      for (const x of [r.x1 + g, r.x0 - g - size.width])
        if (x >= area.x0 && x <= area.x0 + roomX) xs.add(x);
      for (const y of [r.y1 + g, r.y0 - g - size.height])
        if (y >= area.y0 && y <= area.y0 + roomY) ys.add(y);
    }
  let best: Rect | null = null;
  let bestAway = Infinity;
  for (const x of xs)
    for (const y of ys) {
      if (spot.aside && x !== wish.x) continue;
      const away = Math.abs(x - wish.x) + Math.abs(y - wish.y);
      if (away >= bestAway) continue;
      const card = { x0: x, x1: x + size.width, y0: y, y1: y + size.height };
      if (!isFree(card, near, drawn, gap)) continue;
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
  // Rather short at the edge where it belongs than long at another one.
  if (card === 'middle' || (s.view === 'side' && ['group', 'wind', 'draft'].includes(card)))
    tries.sort(
      (a, b) =>
        Number(a[0] === 'icon') - Number(b[0] === 'icon') ||
        spots.indexOf(a[1]) - spots.indexOf(b[1]),
    );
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
    const free = card === 'ghost' && shape.view === 'road' ? [riderZone(shape)] : zones;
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
