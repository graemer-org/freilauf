/**
 * How the cards over the ride scene say what answers them (shared/prompt.ts): the controller's
 * buttons while one is connected, the keys otherwise.
 */
import type { PromptId } from '../../../shared/prompt';
import type { AppState } from '../appStore';
import { useAppState } from './hooks';

/** What a card needs to know about its hints. */
export interface CardHints {
  /** A controller is connected: its buttons are shown instead of keys. */
  controller: boolean;
  /** This card is the one that A, B, the d-pad, Enter and Esc answer now. */
  active: boolean;
}

export const NO_CONTROLLER: CardHints = { controller: false, active: false };

export const hasController = (s: AppState): boolean =>
  s.live?.devices.controller?.state === 'connected';

export function useCardHints(id: PromptId): CardHints {
  const controller = useAppState(hasController);
  const active = useAppState((s) => s.live?.prompt?.id === id);
  return { controller, active };
}

/** A round controller button. */
export function PadButton({ name }: { name: 'A' | 'B' }) {
  return <span className="pad-btn">{name}</span>;
}

/** Left or right on the d-pad, or the arrow keys. */
export function PadArrow({ to }: { to: 'left' | 'right' }) {
  return (
    <svg viewBox="0 0 10 12" className="pad-arrow" aria-hidden="true">
      <path d={to === 'left' ? 'M9 1 1 6l8 5z' : 'm1 1 8 5-8 5z'} fill="currentColor" />
    </svg>
  );
}

/**
 * The button (or key) for one action of a card. It keeps its room when it does not apply, so that
 * a card has the same size whether it is its turn or not. A letter key always works; everything
 * else only on the active card.
 */
export function PromptHint({
  hints,
  pad,
  keyName,
  applies = true,
}: {
  hints: CardHints;
  pad: 'A' | 'B';
  keyName: string;
  applies?: boolean;
}) {
  const works = hints.controller ? hints.active && applies : hints.active || keyName.length === 1;
  return (
    <span
      className="prompt-hint"
      data-hint={hints.controller ? pad : keyName}
      data-off={works ? undefined : ''}
      aria-hidden="true"
    >
      {hints.controller ? <PadButton name={pad} /> : <kbd>{keyName}</kbd>}
    </span>
  );
}
