import { describe, expect, it } from 'vitest';
import {
  PIZZA_SLICE_KCAL,
  climbComparison,
  distanceComparison,
  energyComparison,
  headlineComparison,
} from './comparisons';

describe('comparisons', () => {
  it('climbing: the largest mountain reached, as a multiple', () => {
    expect(climbComparison(2962)?.text).toBe('as high as the Zugspitze');
    expect(climbComparison(7000)?.text).toBe('1.2 × Kilimanjaro');
    expect(climbComparison(10_000)?.text).toBe('1.1 × Mount Everest');
    expect(climbComparison(45_000)).toMatchObject({
      text: '5.1 × Mount Everest',
      reference: 'Mount Everest',
    });
    expect(climbComparison(120_000)?.text).toBe('14 × Mount Everest');
  });

  it('below the smallest mountain: a share of it', () => {
    expect(climbComparison(1481)?.text).toBe('50 % of the Zugspitze');
    expect(climbComparison(0)).toBeNull();
  });

  it('distance: well-known journeys', () => {
    expect(distanceComparison(560_000)?.text).toBe('as far as Munich to Venice by bike');
    expect(distanceComparison(1_680_000)?.text).toBe('3.0 × Munich to Venice by bike');
    expect(distanceComparison(45_000_000)?.text).toBe('1.1 × the Earth’s circumference');
    expect(distanceComparison(280_000)?.text).toBe('50 % of Munich to Venice by bike');
  });

  it('energy in slices of pizza', () => {
    expect(energyComparison(PIZZA_SLICE_KCAL * 12)?.text).toBe('12 slices of pizza');
    expect(energyComparison(300)?.text).toBe('1 slice of pizza');
    expect(energyComparison(100)).toBeNull();
    expect(energyComparison(null)).toBeNull();
  });

  it('leads with the comparison that reads best', () => {
    const climb = climbComparison(9000);
    const distance = distanceComparison(1_200_000);
    const energy = energyComparison(20_000);
    expect(headlineComparison([climb, distance, energy])?.kind).toBe('climb');
    // A climb below the Zugspitze reads worse than "2.1 × Munich to Venice".
    expect(headlineComparison([climbComparison(800), distance, energy])?.kind).toBe('distance');
    expect(
      headlineComparison([climbComparison(800), distanceComparison(100_000), energy])?.kind,
    ).toBe('energy');
    expect(headlineComparison([null, null, null])).toBeNull();
  });
});
