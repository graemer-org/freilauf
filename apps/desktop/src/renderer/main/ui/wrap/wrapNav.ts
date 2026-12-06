/**
 * How the Wrap story moves (docs/wrap.md): pure state and actions, so navigation, autoplay and
 * reduced motion are tested without a DOM.
 */

/** How long a card stays before autoplay moves on (ms). */
export const CARD_MS = 6500;
/** How long the big number counts up (ms); 0 with reduced motion. */
export const COUNT_UP_MS = 1100;

export interface NavState {
  index: number;
  count: number;
  /** Autoplay is paused (by the rider, or because the last card is reached). */
  paused: boolean;
  /** Time spent on the current card so far (ms), for autoplay and its progress segment. */
  elapsedMs: number;
}

export type NavAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'goto'; index: number }
  | { type: 'togglePause' }
  | { type: 'pause' }
  | { type: 'tick'; ms: number };

export function initialNav(count: number, autoplay = true): NavState {
  return { index: 0, count: Math.max(0, count), paused: !autoplay || count <= 1, elapsedMs: 0 };
}

export function navReducer(s: NavState, a: NavAction): NavState {
  const last = Math.max(0, s.count - 1);
  switch (a.type) {
    case 'next':
      if (s.index >= last) return { ...s, elapsedMs: CARD_MS, paused: true };
      return { ...s, index: s.index + 1, elapsedMs: 0 };
    case 'prev':
      return { ...s, index: Math.max(0, s.index - 1), elapsedMs: 0 };
    case 'goto':
      return { ...s, index: Math.min(last, Math.max(0, Math.floor(a.index))), elapsedMs: 0 };
    case 'togglePause':
      // Resuming on the last card starts it over.
      if (s.paused && s.index >= last && s.elapsedMs >= CARD_MS) {
        return { ...s, paused: false, index: 0, elapsedMs: 0 };
      }
      return { ...s, paused: !s.paused };
    case 'pause':
      return s.paused ? s : { ...s, paused: true };
    case 'tick': {
      if (s.paused || !(a.ms > 0)) return s;
      const elapsedMs = s.elapsedMs + a.ms;
      if (elapsedMs < CARD_MS) return { ...s, elapsedMs };
      if (s.index >= last) return { ...s, elapsedMs: CARD_MS, paused: true };
      return { ...s, index: s.index + 1, elapsedMs: 0 };
    }
  }
}

/** How full each progress segment is (0 … 1). */
export function segmentFill(s: NavState, i: number): number {
  if (i < s.index) return 1;
  if (i > s.index) return 0;
  return Math.min(1, Math.max(0, s.elapsedMs / CARD_MS));
}

/** Keys → actions: ←/→ step, Space pauses or plays, Escape closes. */
export function keyAction(key: string): NavAction | 'close' | null {
  switch (key) {
    case 'ArrowRight':
    case 'PageDown':
      return { type: 'next' };
    case 'ArrowLeft':
    case 'PageUp':
      return { type: 'prev' };
    case ' ':
    case 'Spacebar':
      return { type: 'togglePause' };
    case 'Escape':
      return 'close';
    case 'Home':
      return { type: 'goto', index: 0 };
    case 'End':
      return { type: 'goto', index: Number.MAX_SAFE_INTEGER };
    default:
      return null;
  }
}

/** A tap at `x` (0 … 1 across the card): the left third goes back, the rest forward. */
export function tapAction(x: number): NavAction {
  return x < 1 / 3 ? { type: 'prev' } : { type: 'next' };
}

/** The value a counting number shows `t` ms in (ease-out); the final value with reduced motion. */
export function countUpValue(target: number, t: number, reducedMotion: boolean): number {
  if (reducedMotion || t >= COUNT_UP_MS || !(target > 0)) return target;
  const p = Math.max(0, t) / COUNT_UP_MS;
  return target * (1 - (1 - p) ** 3);
}

/** Formats a big number with its decimals (en-GB grouping). */
export function formatBig(value: number, decimals: number): string {
  return new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}
