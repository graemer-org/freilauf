/** Nothing solid stands on a road that leaves the ridden one (clearRoads.ts, roadScenery.ts). */
import {
  buildScenery,
  parseGpx,
  parseOverpassJson,
  prepareRoute,
  type SceneryBuilding,
  type SceneryModel,
} from '@freilauf/routes';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../../shared/contract';
import {
  makeTownStart,
  TOWN_START_CORNER_M,
} from '../../../../../../../packages/routes/test/townStartFixture';
import { houseOnRoad } from './clearRoads';
import { ROAD } from './roadMath';
import { type PlacedArm, placeArms, roadUnder, SceneryFrame } from './roadScenery';
import { Roadside } from './roadside';
import { armBends, armPoint, RoadShape } from './roadTurns';
import { type LifeOptions, lifeOf, planLife } from './sceneLife';
import { makeTownModel } from './testTown';

function townStart() {
  const town = makeTownStart();
  const raw = parseGpx(town.gpx);
  if (!raw.ok) throw new Error(raw.errors.join());
  const route = prepareRoute(raw.track);
  if (!route.ok) throw new Error(route.errors.join());
  const answer = parseOverpassJson(JSON.stringify(town.overpass));
  if (!answer.ok) throw new Error(answer.error);
  return { track: route.track, model: buildScenery(route.track, answer.elements, 1).model };
}

const all: LifeOptions = lifeOf(DEFAULT_SETTINGS.scenery);
const off: LifeOptions = {
  trees: false,
  sights: false,
  street: false,
  traffic: false,
  animals: false,
  density: 'normal',
};
const start = townStart();
const shapeOf = (t: ReturnType<typeof townStart>) =>
  RoadShape.of(t.track, t.model.junctions, ROAD.halfWidthM);
const armsOf = (m: SceneryModel, shape: RoadShape | null): PlacedArm[] =>
  m
    .junctions!.filter((j) => !shape?.turns.some((t) => t.junction === j))
    .flatMap((j) => placeArms(j, j.alongM));

const shape = shapeOf(start)!;
const arms = armsOf(start.model, shape);
const inWay = (m: SceneryModel, a = arms, s: RoadShape | null = shape, margin = 0) =>
  m.buildings.filter((b) => houseOnRoad(b, a, s, margin));

describe('houses and side roads', () => {
  it('the start of the town has houses in the way as they are stored', () => {
    // The one that was moved back from the very edge of the road stands on Schräggasse.
    const hit = inWay(start.model).map((b) => b.alongM);
    expect(hit.some((s) => s > 165 && s < 182)).toBe(true);
  });

  it('a house beside a bend stays where it is: the road goes round it', () => {
    const m = planLife(start.track, start.model, shape, off).model;
    const at = (s: number, lat: number) => (b: SceneryBuilding) =>
      Math.abs(b.alongM - s) < 2 && Math.abs(b.offsetM - lat) < 3;
    // At Am Bogen, and straight on where the route turns off.
    for (const is of [at(89, 38), at(TOWN_START_CORNER_M + 7, -44)]) {
      const house = start.model.buildings.find(is)!;
      expect(house).toBeDefined();
      expect(m.buildings).toContain(house);
    }
    // With straight stubs, as older versions stored them, both are in the way and give way.
    const old: SceneryModel = {
      ...start.model,
      junctions: start.model.junctions!.map((j) => ({
        ...j,
        arms: j.arms.map(({ bends: _b, ...a }) => a),
      })),
    };
    const s = shapeOf({ track: start.track, model: old })!;
    const a = armsOf(old, s);
    for (const is of [at(89, 38), at(TOWN_START_CORNER_M + 7, -44)])
      expect(inWay(old, a, s).some(is)).toBe(true);
    expect(inWay(planLife(start.track, old, s, off).model, a, s)).toEqual([]);
  });

  it('none is left on a road, and hardly any goes', () => {
    for (const o of [all, off]) {
      const m = planLife(start.track, start.model, shape, o).model;
      expect(inWay(m)).toEqual([]);
      const houses = m.buildings.filter((b) => !('sight' in b));
      expect(houses.length).toBeGreaterThanOrEqual(start.model.buildings.length - 2);
    }
  });

  it('nor in the test town, with its turns and roundabouts', () => {
    const { track, model } = makeTownModel();
    const s = RoadShape.of(track, model.junctions, ROAD.halfWidthM);
    const a = armsOf(model, s);
    const m = planLife(track, model, s, all).model;
    expect(inWay(m, a, s)).toEqual([]);
    expect(m.buildings.length).toBeGreaterThan(model.buildings.length * 0.95);
  });

  it('a moved house keeps off the ridden road and gets into no other', () => {
    const m = planLife(start.track, start.model, shape, off).model;
    const apart = (a: SceneryBuilding, b: SceneryBuilding): boolean =>
      Math.abs(a.alongM - b.alongM) >= (a.lengthM + b.lengthM) / 2 - 1e-6 ||
      Math.abs(a.offsetM - b.offsetM) >= (a.depthM + b.depthM) / 2 - 1e-6;
    const moved = m.buildings.filter((b) => !start.model.buildings.includes(b));
    expect(moved.length).toBeGreaterThan(0);
    for (const b of moved) {
      expect(Math.abs(b.offsetM) - b.depthM / 2).toBeGreaterThan(
        ROAD.halfWidthM + ROAD.vergeM - 0.1,
      );
      for (const c of start.model.buildings.filter((q) => m.buildings.includes(q)))
        expect(apart(b, c)).toBe(true);
    }
    expect(m.buildings.map((b) => b.alongM)).toEqual(
      m.buildings.map((b) => b.alongM).sort((p, q) => p - q),
    );
  });

  it('leaves the rest of the road alone: furniture, sights, parked cars', () => {
    const plan = planLife(start.track, start.model, shape, all);
    const side = new Roadside(start.track.totalDistanceM, false, [], plan.model, shape, plan);
    for (const o of side.objects)
      if (o.kind === 'prop' || o.kind === 'parked' || o.kind === 'sight')
        expect(roadUnder(arms, shape, o.atM, o.lat, 0), `${o.kind} at ${o.atM}`).toBe(false);
  });
});

describe('a side road that bends', () => {
  const bend = arms.find((a) => Math.abs(a.atM - 80) < 3 && a.side === 1)!;

  it('runs where the map has it, not straight on', () => {
    expect(bend.bent).toBeDefined();
    expect(roadUnder([bend], null, 80, 10, 0)).toBe(true);
    expect(roadUnder([bend], null, 88, 24, 0)).toBe(true);
    expect(roadUnder([bend], null, 125, 31, 0)).toBe(true);
    expect(roadUnder([bend], null, 80, 30, 0)).toBe(false);
  });

  it('keeps its width through the bends', () => {
    const { pts, halfM } = bend.bent!;
    for (let i = 1; i < pts.length; i++) {
      const [p, q] = [pts[i - 1]!, pts[i]!];
      const len = Math.hypot(q.s - p.s, q.l - p.l);
      // The edge of each piece is as far from its middle all along.
      for (const e of [p, q])
        expect(Math.abs(e.ds * (q.l - p.l) - e.dl * (q.s - p.s)) / len).toBeCloseTo(halfM, 0);
    }
  });

  it('leaves the gap for a hedge where it runs, wherever that is', () => {
    const frame = new SceneryFrame();
    frame.arms.push(...arms.filter((a) => a.atM < 200));
    for (const lat of [7, 14, 24, 31]) {
      const free: [number, number][] = [];
      frame.clearOfSideRoads(60, 140, lat, 0, (a, b) => free.push([a, b]));
      for (let s = 60.5; s < 140; s += 1)
        if (frame.onSideRoad(s, lat, 0))
          expect(
            free.some(([a, b]) => s > a && s < b),
            `${s}/${lat}`,
          ).toBe(false);
      for (let i = 1; i < free.length; i++)
        expect(free[i]![0]).toBeGreaterThanOrEqual(free[i - 1]![1]);
    }
  });

  it('also when the route turns off and the road goes on without it', () => {
    const turn = shape.turns.find((t) => Math.abs(t.atM - TOWN_START_CORNER_M) < 5)!;
    const arm = turn.arms.find((a) => a.course)!;
    expect(arm.own).toBeNull();
    expect(armBends(arm).length).toBeGreaterThan(0);
    // It ends 70 m to the left and 75 m on.
    const end = armPoint(arm, 25 + 36, 0);
    expect(end.x).toBeLessThan(-15);
    // The house straight on is clear of it.
    const m = planLife(start.track, start.model, shape, off).model;
    for (const b of m.buildings) expect(houseOnRoad(b, arms, shape, 0)).toBe(false);
  });
});
