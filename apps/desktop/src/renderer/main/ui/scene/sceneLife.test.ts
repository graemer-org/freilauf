/** What the details add to the road: where it stands, and that nothing gets in anybody's way. */
import { emptyDetails, emptyScenery, type SceneryModel } from '@freilauf/routes';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../../shared/contract';
import { churchShape, churchTip } from './detailDraw';
import { otherLateralM, ROAD, riderLateralM } from './roadMath';
import { Roadside } from './roadside';
import { RoadShape } from './roadTurns';
import {
  flockAt,
  lifeKey,
  lifeOf,
  type LifeOptions,
  MOVING,
  moversIn,
  planLife,
  roadAt,
  type SightBuilding,
} from './sceneLife';
import { makeTownModel } from './testTown';

const { track, model } = makeTownModel();
const shape = RoadShape.of(track, model.junctions, ROAD.halfWidthM)!;
const all: LifeOptions = lifeOf(DEFAULT_SETTINGS.scenery);
const none: LifeOptions = {
  trees: false,
  sights: false,
  street: false,
  traffic: false,
  animals: false,
  density: 'normal',
};

describe('the plan of a route', () => {
  const plan = planLife(track, model, shape, all);

  it('gives sights a body clear of houses, roads and water', () => {
    const bodies = plan.model.buildings.filter((b): b is SightBuilding => 'sight' in b);
    expect(new Set(bodies.map((b) => b.sight))).toEqual(
      new Set(['chapel', 'castle', 'ruin', 'tower', 'windmill', 'watermill', 'station']),
    );
    for (const b of bodies) {
      expect(Math.abs(b.offsetM) - b.depthM / 2).toBeGreaterThan(ROAD.halfWidthM + ROAD.vergeM);
      for (const c of plan.model.buildings)
        expect(
          c === b ||
            Math.abs(c.alongM - b.alongM) >= (c.lengthM + b.lengthM) / 2 ||
            Math.abs(c.offsetM - b.offsetM) >= (c.depthM + b.depthM) / 2,
        ).toBe(true);
    }
    // The church is in the map as a house already: its name only.
    expect(plan.plates.map((p) => p.name)).toContain('St. Mary’s Church');
  });

  it('a church has a spire well above its nave, whatever height the map gives', () => {
    for (const [lengthM, depthM, heightM] of [
      [26, 14, 18],
      [20, 11, 8],
      [8, 6, 4],
      [14, 30, 12],
      [70, 30, 95],
    ] as const) {
      const c = churchShape(lengthM, depthM, churchTip({ lengthM, depthM, heightM }));
      expect(c.nave).toBeLessThan(c.ridge);
      expect(c.ridge).toBeLessThan(c.tower);
      expect(c.tip).toBeGreaterThan(c.ridge * 1.5);
      expect(c.width).toBeLessThan(Math.min(lengthM, depthM) * 0.5);
    }
  });

  it('lets rivers pass under the road, with a bridge once', () => {
    const river = model.details!.sights.find((s) => s.kind === 'river')!;
    const banks = plan.model.water.filter(
      (w) => w.nearM === 0 && w.fromM < river.alongM && w.toM > river.alongM,
    );
    expect(banks.map((w) => w.side).sort()).toEqual([-1, 1]);
    const over = plan.model.structures.filter(
      (s) => s.kind === 'bridge' && s.fromM <= river.alongM && s.toM >= river.alongM,
    );
    expect(over).toHaveLength(1);
  });

  it('is the same every time, and adds nothing when all is off', () => {
    expect(planLife(track, model, shape, all)).toEqual(plan);
    const off = planLife(track, model, shape, none);
    // But for houses that stood on a side road (clearRoads.ts).
    expect({ ...off.model, buildings: model.buildings }).toEqual(model);
    expect(planLife(track, off.model, shape, none).model).toBe(off.model);
    for (const list of [off.plates, off.props, off.parked, off.animals, off.edgings])
      expect(list).toEqual([]);
    expect(lifeKey(none)).not.toBe(lifeKey(all));
  });

  it('each switch takes away its own group only', () => {
    const without = (o: Partial<LifeOptions>) => planLife(track, model, shape, { ...all, ...o });
    expect(
      without({ street: false }).props.every((p) => p.kind === 'viewpoint' || p.kind === 'summit'),
    ).toBe(true);
    expect(without({ street: false }).animals).toEqual(plan.animals);
    expect(without({ traffic: false }).parked).toEqual([]);
    expect(without({ animals: false }).animals).toEqual([]);
    expect(without({ trees: false }).edgings.every((e) => e.kind === 'guard_rail')).toBe(true);
    expect(without({ sights: false }).plates).toEqual([]);
    expect(without({ density: 'low' }).plates.length).toBeLessThan(plan.plates.length);
  });

  it('gives everything a place of its own beside the road', () => {
    const side = new Roadside(track.totalDistanceM, false, [], plan.model, shape, plan);
    const kinds = new Set(side.objects.map((o) => o.kind));
    for (const k of ['sight', 'prop', 'parked', 'animal'] as const) expect(kinds).toContain(k);
    const halfAlong = { prop: 0.2, parked: 2.1, animal: 1, sight: 0.2 } as const;
    const solid = side.objects.filter(
      (o) => o.kind === 'prop' || o.kind === 'parked' || o.kind === 'animal' || o.kind === 'sight',
    );
    solid.forEach((o, i) => {
      expect(Math.abs(o.lat) - o.halfAcrossM).toBeGreaterThan(ROAD.halfWidthM);
      for (const w of plan.waters)
        expect(w.side > 0 !== o.lat > 0 || Math.abs(w.atM - o.atM) >= w.halfM).toBe(true);
      for (const q of solid.slice(i + 1))
        expect(
          Math.abs(o.atM - q.atM) >=
            halfAlong[o.kind as keyof typeof halfAlong] +
              halfAlong[q.kind as keyof typeof halfAlong] ||
            Math.abs(o.lat - q.lat) >= o.halfAcrossM + q.halfAcrossM - 1e-6,
        ).toBe(true);
    });
  });

  it('works with surroundings loaded without details', () => {
    const old: SceneryModel = { ...model, details: null };
    const p = planLife(track, old, shape, all);
    expect({ ...p.model, buildings: old.buildings }).toEqual(old);
    expect(p.parked).toEqual([]);
    expect(moversIn(old, shape, 'high', 0, 4000, 100)).toEqual([]);
  });
});

describe('the traffic', () => {
  const total = 20_000;
  const road = (
    kind: 'primary' | 'track' | 'cycleway' | 'service',
    oneway = false,
  ): SceneryModel => ({
    ...emptyScenery('r', total, false),
    details: { ...emptyDetails(), roads: [{ kind, fromM: 0, toM: total, oneway, lit: false }] },
  });
  const over = (m: SceneryModel, density: 'low' | 'normal' | 'high' = 'normal') =>
    Array.from({ length: 200 }, (_, i) => moversIn(m, null, density, 0, total, i * 7)).flat();

  it('keeps to the oncoming lane, clear of every rider', () => {
    const own = riderLateralM(-1); // steered all the way to the left
    const others = Array.from({ length: 500 }, (_, i) => otherLateralM(`p${i}`));
    for (const how of Object.values(MOVING)) {
      const inner = how.lat + how.halfAcrossM;
      expect(inner).toBeLessThan(-0.5);
      expect(Math.min(own, ...others) - 0.4 - inner).toBeGreaterThan(0.4);
    }
    // And on the road.
    expect(MOVING.car.lat - MOVING.car.halfAcrossM).toBeGreaterThan(-ROAD.halfWidthM);
  });

  it('cars where cars may be, people where they may not', () => {
    const kinds = (m: SceneryModel) => new Set(over(m).map((x) => x.kind));
    expect(kinds(road('primary'))).toEqual(new Set(['car']));
    expect(kinds(road('primary', true))).toEqual(new Set());
    expect(kinds(road('service'))).toEqual(new Set());
    expect(kinds(road('track')).has('car')).toBe(false);
    expect(kinds(road('cycleway'))).toEqual(new Set(['cyclist', 'walker']));
  });

  it('comes steadily nearer, never bunches up, and is more with more detail', () => {
    const m = road('primary');
    const a = moversIn(m, null, 'normal', 0, total, 50);
    const b = moversIn(m, null, 'normal', 0, total, 51);
    for (const x of a) {
      const y = b.find((q) => q.id === x.id);
      if (y) expect(x.atM - y.atM).toBeCloseTo(MOVING.car.mps, 6);
    }
    for (let i = 1; i < a.length; i++)
      expect(Math.abs(a[i]!.atM - a[i - 1]!.atM)).toBeGreaterThan(50);
    expect(over(m, 'low').length).toBeLessThan(over(m).length);
    expect(over(m, 'high').length).toBeGreaterThan(over(m).length);
  });

  it('fades where its road ends, instead of vanishing', () => {
    const m = road('primary');
    m.details!.roads = [
      { kind: 'primary', fromM: 0, toM: 5000, oneway: false, lit: false },
      { kind: 'track', fromM: 5000, toM: total, oneway: false, lit: false },
    ];
    for (let t = 0; t < 400; t += 0.5)
      for (const x of moversIn(m, null, 'high', 4900, 5100, t)) {
        expect(x.kind === 'car' ? x.atM : 0).toBeLessThanOrEqual(5000);
        if (x.kind === 'car' && x.atM > 4995) expect(x.alpha).toBeLessThan(0.35);
      }
    expect(roadAt(m.details!.roads, 4999)?.kind).toBe('primary');
    expect(roadAt(m.details!.roads, 5001)?.kind).toBe('track');
  });

  it('stays off the junctions the route turns at', () => {
    for (let t = 0; t < 600; t += 3)
      for (const x of moversIn(model, shape, 'high', 0, track.totalDistanceM, t))
        for (const turn of shape.turns)
          if (Math.abs(x.atM - turn.atM) < 18) expect(x.alpha).toBeLessThan(0.05);
  });

  it('birds: now and then, not always', () => {
    const seen = Array.from({ length: 200 }, (_, i) => flockAt('r', i * 45 + 5, 'normal'));
    const n = seen.filter(Boolean).length;
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThan(140);
  });
});
