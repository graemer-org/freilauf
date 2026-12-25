/**
 * Drafting: how much of the air's drag a rider is spared behind others. Every number of the model
 * is in DRAFT and explained in docs/drafting.md (ADR 0022). Pure; positions are metres along the
 * road from the rider (+ = ahead), measured from bike to bike like every gap in the app: two bikes
 * wheel to wheel are BIKE_LENGTH_M apart.
 */

/** Front axle to front axle of two bikes that ride wheel to wheel. */
export const BIKE_LENGTH_M = 1.7;

export const DRAFT = {
  /**
   * Share of the drag saved right behind a chain of one, two, three … riders. One rider's slip
   * is worth roughly 20–35 % in published measurements, deep in a small group 40–50 %; these stay
   * in the lower half, as nobody holds a wheel perfectly.
   */
  peak: [0.27, 0.33, 0.37, 0.4, 0.42] as readonly number[],
  /** Side by side there is no shelter; it is full from the first to the second of these gaps. */
  besideM: 0.6,
  fullFromM: 1.5,
  fullToM: 3,
  /** Nothing is left beyond this gap; in between it fades along (1 − x)^fade. */
  endM: 12,
  fade: 1.5,
  /** Off the line of the rider ahead: full up to the first, nothing beyond the second (m). */
  lineFullM: 0.35,
  lineEndM: 1.15,
  /** Riders this far or less behind the next one belong to the same chain. */
  chainM: 5,
  /** At a crawl there is no wake to speak of (m/s): none below the first, all from the second. */
  slowMps: [1.5, 3] as readonly [number, number],
  /** Less than this is not worth a mark on the ride: it counts as nothing. */
  minSaving: 0.01,
} as const;

/** One rider who may give shelter. */
export interface Shelter {
  /** Metres ahead (+) or behind (−). */
  gapM: number;
  /** Metres beside the rider's own line (either sign); absent: in line. */
  asideM?: number;
}

const ramp = (v: number, from: number, to: number): number =>
  Math.max(0, Math.min(1, (v - from) / (to - from)));

/** How much of the full shelter is left at a gap, 0 … 1. */
export function shelterAt(gapM: number): number {
  const { besideM, fullFromM, fullToM, endM, fade } = DRAFT;
  if (!(gapM > besideM) || gapM >= endM) return 0;
  if (gapM < fullFromM) return ramp(gapM, besideM, fullFromM);
  if (gapM <= fullToM) return 1;
  return (1 - (gapM - fullToM) / (endM - fullToM)) ** fade;
}

const inLine = (asideM: number | undefined): number =>
  1 - ramp(Math.abs(asideM ?? 0), DRAFT.lineFullM, DRAFT.lineEndM);

/**
 * The share of the drag area saved (0 … 0.42) behind `riders` at `speedMps`. The nearest rider
 * ahead gives it, everyone in an unbroken chain in front of them deepens it.
 */
export function draftSaving(riders: readonly Shelter[], speedMps: number): number {
  if (!Number.isFinite(speedMps)) return 0;
  const pace = ramp(speedMps, DRAFT.slowMps[0], DRAFT.slowMps[1]);
  if (pace <= 0) return 0;
  const ahead = riders
    .filter((r) => Number.isFinite(r.gapM) && r.gapM > DRAFT.besideM && inLine(r.asideM) > 0)
    .sort((a, b) => a.gapM - b.gapM);
  const first = ahead[0];
  if (!first) return 0;
  let chain = 1;
  for (let i = 1; i < ahead.length; i++) {
    if (ahead[i]!.gapM - ahead[i - 1]!.gapM > DRAFT.chainM) break;
    chain++;
  }
  const peak = DRAFT.peak[Math.min(chain, DRAFT.peak.length) - 1]!;
  const saving = peak * shelterAt(first.gapM) * inLine(first.asideM) * pace;
  return saving >= DRAFT.minSaving ? saving : 0;
}

/** A saving as given, or 0 for anything that is none: 0 … 0.6. */
export const cleanSaving = (saving: number): number =>
  Number.isFinite(saving) && saving > 0 ? Math.min(0.6, saving) : 0;
