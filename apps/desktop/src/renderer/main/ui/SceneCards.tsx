/**
 * Puts the cards and chips over the ride scene where they belong (docs/rendering.md). The cards
 * themselves know nothing of each other: this measures those that are there, asks scenePlace.ts, and
 * writes the place and the form (`data-form`) on them, before anything is painted.
 */
import { useLayoutEffect, useRef } from 'react';
import { reminderPlaced } from './ReminderUi';
import type { Around, Card, Form, PassingCard, Placed, Rect, SceneShape, Size } from './scenePlace';
import {
  CARDS,
  PASSING,
  drawnZones,
  isFree,
  placeAgain,
  placeCards,
  placePassing,
} from './scenePlace';

const SELECTOR: Record<Card | PassingCard, string> = {
  switch: '.scene-switch',
  attribution: '.scene-attribution:not([hidden])',
  itemRight: '.rb-item.rb-right',
  itemLeft: '.rb-item.rb-left',
  ghost: '.ghost-chip',
  dock: '.pu-dock:not(:empty)',
  event: '.ev-card:not(.grp-card)',
  group: '.grp-card',
  middle: '.rb-middle:not(:empty)',
  wind: '.wind-chip',
  draft: '.draft-chip',
  brake: '.scene-brake:not([hidden])',
  notice: '.rb-notice',
  incoming: '.rb-incoming',
  reminder: '.rem-hud[data-seq]',
  gate: '.gate-chip:not([hidden])',
};

/** What a card is about: with another content it may be placed anew. */
const ABOUT = ['data-kind', 'data-phase', 'data-turn', 'data-state', 'data-status'] as const;

function about(el: HTMLElement): string {
  const parts = [el, ...el.querySelectorAll('[data-testid]')].map((e) =>
    [e.getAttribute('data-testid'), ...ABOUT.map((a) => e.getAttribute(a))].join(' '),
  );
  return parts.join('|');
}

/** Whether words that must be whole are cut off. */
function isCut(el: HTMLElement): boolean {
  for (const e of [el, ...el.querySelectorAll('strong, .ev-text, .rb-text, .pu-text, .rem-chip')])
    if (e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1) return true;
  return false;
}

function measured(el: HTMLElement, form: Form, maxWidth: number): Size | null {
  el.dataset.form = form;
  el.style.setProperty('--room', `${maxWidth}px`);
  // Whole pixels, so that the measured size is never short of the real one.
  return isCut(el) ? null : { width: el.offsetWidth + 1, height: el.offsetHeight + 1 };
}

/** Held at the side it is placed by, so that it grows to the other one. */
function put(el: HTMLElement, placed: Placed | null, width: number, height: number): void {
  if (!placed) {
    el.dataset.form = 'none';
    return;
  }
  const { rect, spot, form } = placed;
  const { style } = el;
  el.dataset.form = form;
  el.dataset.spot = spot.name;
  style.setProperty('--room', `${Math.floor(spot.area.x1 - spot.area.x0) - 1}px`);
  const x = spot.at.x;
  style.left = x === 1 ? 'auto' : `${Math.round(x === 0 ? rect.x0 : (rect.x0 + rect.x1) / 2)}px`;
  style.right = x === 1 ? `${Math.round(width - rect.x1)}px` : 'auto';
  style.translate = x > 0 && x < 1 ? '-50% 0' : 'none';
  style.top = spot.at.y === 1 ? 'auto' : `${Math.round(rect.y0)}px`;
  style.bottom = spot.at.y === 1 ? `${Math.round(height - rect.y1)}px` : 'auto';
}

/** Where it is, without the movement of an animation. */
function rectOf(el: HTMLElement): Rect {
  const width = el.offsetWidth;
  const x0 = el.offsetLeft - (el.style.translate.startsWith('-50%') ? width / 2 : 0);
  return { x0, x1: x0 + width, y0: el.offsetTop, y1: el.offsetTop + el.offsetHeight };
}

/** Places are whole pixels, zones are not: that much is no reason to move. */
const within = (r: Rect): Rect => ({
  x0: r.x0 + 1,
  x1: r.x1 - 1,
  y0: r.y0 + 1,
  y1: r.y1 - 1,
});

const shown = (els: Iterable<HTMLElement>): HTMLElement[] =>
  [...els].filter((e) => e.dataset.form !== 'none');

/**
 * Keeps the cards of one scene in place. They are placed anew when one of them comes or goes or is
 * about something else, and when the scene has another size; while only their numbers change they
 * stay where they are; if one grows into another, only that one moves.
 */
function keepPlaces(scene: HTMLElement, root: HTMLElement) {
  let last = '';
  let slope: string | undefined;
  let cards = new Map<Card, HTMLElement>();
  const passing = new Map<PassingCard, { el: HTMLElement; id: string; placed: boolean }>();

  const update = (): void => {
    const width = scene.clientWidth;
    const height = scene.clientHeight;
    if (width === 0 || height === 0) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const around: Around = {
      rumble: scene.querySelector('.rb-layer') !== null,
    };
    const near = (root.dataset.near ?? '').split(' ');
    const shape: SceneShape = {
      view: root.dataset.view === 'side' ? 'side' : 'road',
      width,
      height,
      rem,
      near: {
        slope: Number(root.dataset.slope ?? 0),
        ahead: near.includes('ahead'),
        behind: near.includes('behind'),
        line: near.includes('line'),
        cape: around.rumble,
      },
      topRight: 0,
    };
    const inside = (r: Rect): boolean => r.x0 >= 0 && r.y0 >= 0 && r.x1 <= width && r.y1 <= height;
    const find = <C extends Card | PassingCard>(names: readonly C[]): Map<C, HTMLElement> => {
      const out = new Map<C, HTMLElement>();
      for (const c of names) {
        const el = scene.querySelector<HTMLElement>(SELECTOR[c]);
        if (el) out.set(c, el);
      }
      return out;
    };
    const topRight = (): void => {
      const ghost = cards.get('ghost');
      shape.topRight = ghost && ghost.dataset.form !== 'none' ? rectOf(ghost).y1 + 6 : 0;
    };

    // What stays.
    const now = find(CARDS);
    const seen = [
      [width, height, rem, shape.view, ...near].join(),
      ...[...now].map(([c, el]) => `${c} ${about(el)}`),
    ].join('\n');
    const same = seen === last && [...now].every(([c, el]) => cards.get(c) === el);
    const resized = !last.startsWith(`${seen.split('\n')[0]}\n`);
    cards = now;
    last = seen;
    const measure = (c: Card, form: Form, max: number): Size | null =>
      measured(now.get(c)!, form, max);
    // On another slope there may be room for what was left out.
    const tilted = root.dataset.slope !== slope;
    slope = root.dataset.slope;
    const again = tilted && [...now.values()].some((el) => el.dataset.form === 'none');
    /** Whether all can stay, but for those that have to go aside a little. */
    const stay = (): boolean => {
      topRight();
      const here = [...now].filter(([, el]) => el.dataset.form !== 'none');
      const kept: Rect[] = [];
      for (const [c, el] of here) {
        const r = rectOf(el);
        if (!inside(r) || !isFree(within(r), kept, drawnZones(shape), 0)) {
          const others = here.filter(([o]) => o !== c).map(([, e]) => rectOf(e));
          const at = placeAgain(c, el.dataset.form as Form, shape, around, others, measure);
          if (!at) return false;
          put(el, at, width, height);
          topRight();
        }
        kept.push(rectOf(el));
      }
      return true;
    };
    if (!same || again || !stay()) {
      const plan = placeCards([...now.keys()], shape, around, measure);
      for (const [c, el] of now) put(el, plan.get(c) ?? null, width, height);
      topRight();
    }

    // What passes, in the room that is left.
    const brief = find(PASSING);
    for (const c of passing.keys()) if (!brief.has(c)) passing.delete(c);
    const taken = shown(now.values()).map(rectOf);
    for (const [c, el] of [...brief].sort(
      // Whoever is there already has the first say, but the way to the next gate goes aside for all.
      ([a], [b]) =>
        Number(a === 'gate') - Number(b === 'gate') ||
        Number(passing.has(b)) - Number(passing.has(a)),
    )) {
      const id = el.dataset.seq ?? el.textContent ?? '';
      const was = passing.get(c);
      // The gate's chip is at the end of the road, and goes up and down with it.
      const moved = resized || (c === 'gate' && tilted);
      const known = was?.el === el && was.id === id && !moved;
      const seq = Number(el.dataset.seq);
      // A reminder that went to the row above stays there.
      if (known && c === 'reminder' && !was.placed) continue;
      const free = (): boolean =>
        el.dataset.form !== 'none' &&
        inside(rectOf(el)) &&
        // It was placed without the others, so a later one may be right beside it.
        isFree(within(rectOf(el)), taken, drawnZones(shape), c === 'gate' ? 0.5 * rem - 1 : 0);
      if (!known || !free()) {
        const at = placePassing(c, shape, around, taken, (_, form, max) => measured(el, form, max));
        put(el, at, width, height);
        passing.set(c, { el, id, placed: at !== null });
        if (c === 'reminder') reminderPlaced(at ? seq : null);
      }
      if (el.dataset.form !== 'none') taken.push(rectOf(el));
    }
  };

  update();
  const observer = new MutationObserver(update);
  observer.observe(scene, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'class', 'data-seq', ...ABOUT],
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-near', 'data-slope'] });
  const size = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
  size?.observe(scene);
  return () => {
    observer.disconnect();
    size?.disconnect();
  };
}

/** Among the cards in the scene, after all others. */
export function SceneCards() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const scene = ref.current?.parentElement;
    const root = scene?.closest<HTMLElement>('.scene');
    if (!scene || !root) return;
    return keepPlaces(scene, root);
  }, []);
  return <span ref={ref} hidden />;
}
