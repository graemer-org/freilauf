/** Places beside the road: nobody stands in anybody else (docs/rendering.md). */
import { emptyScenery, type SceneryModel } from '@freilauf/routes';
import { describe, expect, it } from 'vitest';
import { allocate, PRIORITY, Roadside, type SlotRequest } from './roadside';
import { RoadShape } from './roadTurns';
import { makeTownModel } from './testTown';

const ask = (id: string, priority: number, atM: number, more: Partial<SlotRequest> = {}) => ({
  id,
  priority,
  atM,
  lat: 4,
  halfAlongM: 2,
  halfAcrossM: 0.5,
  ...more,
});

describe('allocate', () => {
  it('the more important one stays, the other one moves or drops out', () => {
    const got = allocate([
      ask('plate', 4, 100, { shifts: [{ along: 1 }, { along: -5 }] }),
      ask('light', 0, 101),
      ask('post', 6, 100),
    ]);
    expect(got.get('light')!.atM).toBe(101);
    expect(got.get('plate')!.atM).toBe(95);
    expect(got.has('post')).toBe(false);
  });

  it('tries further out and the other side, and keeps off what is blocked', () => {
    const got = allocate(
      [ask('a', 1, 50, { shifts: [{ out: 2 }, { across: true }] }), ask('b', 0, 50)],
      (s) => s.lat > 5,
    );
    expect(got.get('a')!.lat).toBe(-4);
  });

  it('does not depend on the order of the requests', () => {
    const list = Array.from({ length: 40 }, (_, i) =>
      ask(`r${i}`, i % 5, (i * 37) % 90, { shifts: [{ along: 6 }, { out: 1.5 }] }),
    );
    const a = allocate(list);
    const b = allocate([...list].reverse());
    expect([...b.entries()].sort()).toEqual([...a.entries()].sort());
    const slots = [...a.values()];
    for (let i = 0; i < slots.length; i++)
      for (let j = i + 1; j < slots.length; j++)
        expect(
          Math.abs(slots[i]!.atM - slots[j]!.atM) >= 4 ||
            Math.abs(slots[i]!.lat - slots[j]!.lat) >= 1,
        ).toBe(true);
  });
});

describe('the roadside of a town', () => {
  const { track, model } = makeTownModel();
  const shape = RoadShape.of(track, model.junctions, 3.1)!;
  const side = new Roadside(
    track.totalDistanceM,
    false,
    [
      { atM: 350, gradePercent: 5 },
      { atM: 640, gradePercent: -4 },
    ],
    model,
    shape,
  );

  it('keeps every light and lets others yield', () => {
    const lights = side.objects.filter((o) => o.kind === 'light');
    expect(lights).toHaveLength(model.roadFeatures.filter((f) => f.kind === 'signals').length);
    expect(PRIORITY.light).toBeLessThan(PRIORITY.street);
    expect(side.objects.some((o) => o.kind === 'street')).toBe(true);
    expect(side.objects.some((o) => o.kind === 'town')).toBe(true);
  });

  it('puts nothing into a house or on to a side road', () => {
    for (const o of side.objects)
      for (const b of model.buildings)
        expect(
          o.kind === 'light' ||
            Math.abs(b.alongM - o.atM) >= b.lengthM / 2 ||
            Math.abs(b.offsetM - o.lat) >= b.depthM / 2,
        ).toBe(true);
  });

  it('finds an item a place clear of them, and trees keep clear of signs', () => {
    const light = side.objects.find((o) => o.kind === 'light')!;
    expect(side.freeBeside(light.atM, light.lat, 0.3)).toBeGreaterThan(light.lat);
    expect(side.treeFits(1, light.atM - 10, light.lat + 2, 2)).toBe(false);
    expect(side.treeFits(1, 0, 0, 2)).toBe(false); // remembered
  });

  it('works without surroundings', () => {
    const plain = new Roadside(500, false, [{ atM: 100, gradePercent: 5 }], null, null);
    expect(plain.objects.filter((o) => o.kind === 'grade')).toHaveLength(1);
    const empty: SceneryModel = emptyScenery('x', 500, false);
    expect(new Roadside(500, false, [], empty, null).objects.every((o) => o.kind === 'post')).toBe(
      true,
    );
  });
});
