/**
 * The card over the ride scene that the controller's A, B and d-pad (and Enter, Esc, ← →) are for
 * right now. At most one at a time, whatever else is open.
 */

/** The cards that take an answer, the most urgent first. */
export const PROMPT_ORDER = ['event', 'turn', 'challenge', 'reminder'] as const;
export type PromptId = (typeof PROMPT_ORDER)[number];

/** What can be chosen on a card with a choice, from left to right; the first is the usual one. */
export type PromptChoice = 'yes' | 'no';
export const PROMPT_CHOICES: Partial<Record<PromptId, readonly PromptChoice[]>> = {
  turn: ['yes', 'no'],
};

export interface PromptLive {
  id: PromptId;
  /** The highlighted choice; null on a card with nothing to choose between. */
  choice: PromptChoice | null;
}

/** left/right: move the highlight; confirm: do it; decline: put the card away. */
export type PromptInput = 'left' | 'right' | 'confirm' | 'decline';
