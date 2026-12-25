import { beforeAll, describe, expect, it } from 'vitest';
import { junctionPlan, type PlanPoint } from './junctionPlan';
import { ROAD } from './roadMath';
import { buildTurns, planPoint, type Turn } from './roadTurns';
import { makeTownModel } from './testTown';

const inside = (areas: readonly PlanPoint[][], x: number, z: number): boolean =>
  areas.some((pts) => {
    let wind = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const side = (b.x - a.x) * (z - a.z) - (x - a.x) * (b.z - a.z);
      if (a.z <= z && b.z > z && side > 0) wind++;
      else if (a.z > z && b.z <= z && side < 0) wind--;
    }
    return wind !== 0;
  });

describe('ground plan of junctions', () => {
  let turns: readonly Turn[] = [];
  beforeAll(() => {
    const { track, model } = makeTownModel();
    turns = buildTurns(track, model.junctions, ROAD.halfWidthM);
  });

  it('there are corners and roundabouts to look at', () => {
    expect(turns.some((t) => t.ring)).toBe(true);
    expect(turns.some((t) => !t.ring)).toBe(true);
  });

  it('the line the rider rides is asphalt all the way, across its whole width', () => {
    for (const t of turns) {
      const plan = junctionPlan(t);
      for (let s = plan.fromM + 0.5; s < plan.toM - 0.5; s += 0.5) {
        const q = planPoint(t, s);
        for (const lat of [-0.5, 0.5]) {
          const x = q.x + Math.cos(q.heading) * lat;
          const z = q.z - Math.sin(q.heading) * lat;
          expect(inside(plan.asphalt, x, z), `turn at ${t.atM}, ${s - t.atM} m`).toBe(true);
        }
      }
    }
  });

  it('every side road joins: asphalt from the middle to where the plain road begins', () => {
    for (const t of turns) {
      const plan = junctionPlan(t);
      for (const { arm, reachM } of plan.legs)
        for (let u = t.ring ? t.ring.radiusM : 0; u < reachM - 0.2; u += 0.5)
          for (const v of [-0.9, 0, 0.9]) {
            const across = v * arm.halfM * (u > 4 ? 1 : 0);
            const x = t.px + Math.sin(arm.angle) * u + Math.cos(arm.angle) * across;
            const z = t.pz + Math.cos(arm.angle) * u - Math.sin(arm.angle) * across;
            expect(inside(plan.asphalt, x, z), `turn at ${t.atM}, ${u} m out`).toBe(true);
          }
    }
  });

  it('the verge lies around the asphalt everywhere', () => {
    expect(ROAD.vergeM).toBeGreaterThan(0);
    for (const t of turns) {
      const plan = junctionPlan(t);
      for (const p of plan.asphalt.flat()) {
        const near = [0, 1, 2, 3].some((k) => {
          const a = (k * Math.PI) / 2;
          return inside(plan.verge, p.x + Math.cos(a) * 0.05, p.z + Math.sin(a) * 0.05);
        });
        expect(near).toBe(true);
      }
    }
  });
});
