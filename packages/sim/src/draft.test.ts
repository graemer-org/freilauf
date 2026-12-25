import { describe, expect, it } from 'vitest';
import { DRAFT, cleanSaving, draftSaving, shelterAt } from './draft';
import { effectiveSimulation, SoftwareShifter } from './gearing';
import { DEFAULT_BIKE, draftedBike, resistingForce, steadyPower, stepBike } from './physics';

const V = 10;
const one = (gapM: number, asideM?: number) => draftSaving([{ gapM, asideM: asideM ?? 0 }], V);

describe('the draft model', () => {
  it('is strong within a bike length or two and gone by 12 m', () => {
    expect(one(2)).toBeCloseTo(0.27);
    expect(one(3)).toBeCloseTo(0.27);
    expect(one(5)).toBeGreaterThan(0.15);
    expect(one(5)).toBeLessThan(0.22);
    expect(one(8)).toBeLessThan(0.1);
    expect(one(12)).toBe(0);
    expect(one(50)).toBe(0);
  });

  it('never grows with the gap and has no steps', () => {
    let last = shelterAt(DRAFT.fullToM);
    for (let g = DRAFT.fullToM; g <= 14; g += 0.05) {
      const s = shelterAt(g);
      expect(s).toBeLessThanOrEqual(last + 1e-12);
      expect(last - s).toBeLessThan(0.02);
      last = s;
    }
  });

  it('gives nothing beside or in front of someone', () => {
    expect(one(0.5)).toBe(0);
    expect(one(0)).toBe(0);
    expect(one(-3)).toBe(0);
    expect(one(1)).toBeGreaterThan(0);
    expect(one(1)).toBeLessThan(one(1.4));
  });

  it('needs the line of the rider ahead', () => {
    expect(one(2, 0.3)).toBeCloseTo(0.27);
    expect(one(2, -0.7)).toBeLessThan(0.16);
    expect(one(2, 1.2)).toBe(0);
    // Someone beside the line does not count as part of the chain either.
    expect(draftSaving([{ gapM: 2 }, { gapM: 4.5, asideM: -1.6 }], V)).toBeCloseTo(0.27);
  });

  it('deepens with an unbroken chain, up to 42 %', () => {
    const chain = (n: number, step = 2.2) =>
      draftSaving(
        Array.from({ length: n }, (_, i) => ({ gapM: 2.2 + i * step })),
        V,
      );
    expect(chain(2)).toBeCloseTo(0.33);
    expect(chain(4)).toBeCloseTo(0.4);
    expect(chain(9)).toBeCloseTo(0.42);
    expect(chain(4, 6)).toBeCloseTo(0.27);
  });

  it('saves little when slow, and next to nothing of the power on a steep climb', () => {
    expect(draftSaving([{ gapM: 2 }], 1)).toBe(0);
    const saved = (v: number, grade: number) =>
      1 -
      steadyPower(v, grade, draftedBike(DEFAULT_BIKE, 0.27)) / steadyPower(v, grade, DEFAULT_BIKE);
    expect(saved(10, 0)).toBeGreaterThan(0.2);
    expect(saved(3.2, 8)).toBeLessThan(0.01);
  });

  it('is unmoved by nonsense', () => {
    expect(draftSaving([], V)).toBe(0);
    expect(draftSaving([{ gapM: NaN }], V)).toBe(0);
    expect(draftSaving([{ gapM: 2 }], NaN)).toBe(0);
    expect([cleanSaving(NaN), cleanSaving(-1), cleanSaving(3)]).toEqual([0, 0, 0.6]);
  });
});

describe('a draft in the physics and at the trainer', () => {
  it('takes its share of the drag only, and without one changes nothing at all', () => {
    expect(draftedBike(DEFAULT_BIKE, 0)).toBe(DEFAULT_BIKE);
    const alone = resistingForce(V, 0, DEFAULT_BIKE);
    const behind = resistingForce(V, 0, draftedBike(DEFAULT_BIKE, 0.3));
    expect(alone - behind).toBeCloseTo(0.3 * 0.5 * 1.225 * 0.32 * V * V);
    let v = 8;
    for (let i = 0; i < 600; i++)
      v = stepBike(v, 200, 0, draftedBike(DEFAULT_BIKE, 0.3), 0.25).speedMps;
    let w = 8;
    for (let i = 0; i < 600; i++) w = stepBike(w, 200, 0, DEFAULT_BIKE, 0.25).speedMps;
    expect(v / w).toBeGreaterThan(1.08);
    expect(v / w).toBeLessThan(1.16);
  });

  it('makes the wind resistance sent to the trainer smaller in every gear', () => {
    for (const ratio of [1.23, 2.4, 3.49]) {
      const solo = effectiveSimulation(ratio, 1, { bike: DEFAULT_BIKE });
      const drafted = effectiveSimulation(ratio, 1, { bike: DEFAULT_BIKE }, 0, 0.3);
      expect(drafted.windResistanceKgM).toBeCloseTo(solo.windResistanceKgM * 0.7);
      expect({ ...drafted, windResistanceKgM: 0 }).toEqual({ ...solo, windResistanceKgM: 0 });
      expect(effectiveSimulation(ratio, 1, { bike: DEFAULT_BIKE }, 0, 0)).toEqual(solo);
    }
  });

  it('is sent once per change and kept through a gear change', () => {
    const sent: number[] = [];
    const s = new SoftwareShifter(async (p) => void sent.push(p.windResistanceKgM), {
      bike: DEFAULT_BIKE,
      initialGear: 12,
    });
    s.setDraft(0);
    s.setDraft(0.25);
    s.setDraft(0.25);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeCloseTo(0.196 * 0.75);
    s.shift(1);
    expect(sent[1]! / 0.196).toBeCloseTo(0.75 * (2.61 / 2.4) ** 3);
  });
});
