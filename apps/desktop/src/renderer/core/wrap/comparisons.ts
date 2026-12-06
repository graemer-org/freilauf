/**
 * Plain-fact comparisons for Freilauf Wrap (docs/wrap.md): climbing against well-known
 * mountains, distance against well-known journeys, energy in slices of pizza. Pure.
 */

export interface Reference {
  name: string;
  /** Metres (heights and distances). */
  m: number;
}

/** Summit heights above sea level. */
export const MOUNTAINS: readonly Reference[] = [
  { name: 'the Zugspitze', m: 2962 },
  { name: 'the Großglockner', m: 3798 },
  { name: 'Mont Blanc', m: 4806 },
  { name: 'Kilimanjaro', m: 5895 },
  { name: 'Mount Everest', m: 8849 },
];

/** Journeys and distances (approximate, by bike where it says so). */
export const JOURNEYS: readonly Reference[] = [
  { name: 'Munich to Venice by bike', m: 560_000 },
  { name: 'the length of the Danube', m: 2_850_000 },
  { name: 'the Earth’s circumference', m: 40_075_000 },
  { name: 'the distance to the Moon', m: 384_400_000 },
];

/** A typical slice of pizza (kcal). */
export const PIZZA_SLICE_KCAL = 285;

export interface Comparison {
  kind: 'climb' | 'distance' | 'energy';
  /** "5.1 × Mount Everest", "3 × Munich to Venice by bike", "12 slices of pizza". */
  text: string;
  /** The ratio against the reference (slices for pizza). */
  ratio: number;
  reference: string;
  referenceM?: number;
}

function times(ratio: number): string {
  return ratio >= 10 ? String(Math.round(ratio)) : (Math.round(ratio * 10) / 10).toFixed(1);
}

/**
 * The reference that reads best: the largest one reached at least once; below the smallest,
 * the share of the smallest ("62 % of the Zugspitze"). Null for nothing.
 */
function against(
  value: number,
  refs: readonly Reference[],
  kind: Comparison['kind'],
): Comparison | null {
  if (!(value > 0) || refs.length === 0) return null;
  let best: Reference | null = null;
  for (const r of refs) if (value >= r.m) best = r;
  if (!best) {
    const r = refs[0]!;
    const pct = Math.max(1, Math.round((value / r.m) * 100));
    return {
      kind,
      text: `${pct} % of ${r.name}`,
      ratio: value / r.m,
      reference: r.name,
      referenceM: r.m,
    };
  }
  const ratio = value / best.m;
  const text = ratio < 1.05 ? `as high as ${best.name}` : `${times(ratio)} × ${best.name}`;
  return {
    kind,
    text: kind === 'distance' && ratio < 1.05 ? `as far as ${best.name}` : text,
    ratio,
    reference: best.name,
    referenceM: best.m,
  };
}

export function climbComparison(climbM: number): Comparison | null {
  return against(climbM, MOUNTAINS, 'climb');
}

export function distanceComparison(distanceM: number): Comparison | null {
  return against(distanceM, JOURNEYS, 'distance');
}

export function energyComparison(kcal: number | null): Comparison | null {
  if (kcal === null || !(kcal >= PIZZA_SLICE_KCAL / 2)) return null;
  const slices = Math.round(kcal / PIZZA_SLICE_KCAL);
  return {
    kind: 'energy',
    text: `${slices.toLocaleString('en-GB')} slice${slices === 1 ? '' : 's'} of pizza`,
    ratio: slices,
    reference: 'a slice of pizza',
  };
}

/**
 * The comparison to lead with: one whose ratio is a satisfying "at least once, not absurdly
 * many" (1 – 50 ×), climbing before distance; else energy; else whatever exists.
 */
export function headlineComparison(list: readonly (Comparison | null)[]): Comparison | null {
  const all = list.filter((c): c is Comparison => c !== null);
  const good = all.find((c) => c.kind !== 'energy' && c.ratio >= 1 && c.ratio <= 50);
  return good ?? all.find((c) => c.kind === 'energy') ?? all[0] ?? null;
}
