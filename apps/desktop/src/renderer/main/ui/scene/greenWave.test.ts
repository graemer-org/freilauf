import { describe, expect, it } from 'vitest';
import {
  type Approach,
  GreenWave,
  type Light,
  type LightPhase,
  lightPlan,
  type LightPlan,
  stepLight,
} from './greenWave';

const plan = (kind: LightPlan['kind'], greenAtS: number): LightPlan => ({
  kind,
  greenAtS,
  offsetS: 0,
});

/** Rides up to and past a light; the phases seen, with the time to arrival when they began. */
function ride(
  p: LightPlan,
  fromM: number,
  speedAt: (tS: number, dM: number) => number,
  dt = 1 / 60,
) {
  let light: Light | null = null;
  let d = fromM;
  const seen: { phase: LightPhase; d: number; t: number }[] = [];
  let t = 0;
  for (; d > 0 && t < 3600; t += dt) {
    const a: Approach = { distanceM: d, speedMps: speedAt(t, d), timeS: t, dtS: dt };
    light = stepLight(light, p, a);
    if (seen.at(-1)?.phase !== light.phase) seen.push({ phase: light.phase, d, t });
    d -= a.speedMps * dt;
  }
  return { seen, atPass: light!.phase, passed: d <= 0, endS: t };
}

describe('lightPlan', () => {
  it('is fixed per route and place, and varied', () => {
    expect(lightPlan('route-a', 450)).toEqual(lightPlan('route-a', 450));
    const n = { early: 0, just: 0, 'last-moment': 0 };
    for (let i = 0; i < 2000; i++) n[lightPlan('route-a', 100 + i * 37).kind]++;
    expect(n.early).toBeGreaterThan(700);
    expect(n.just).toBeGreaterThan(650);
    expect(n['last-moment']).toBeGreaterThan(150);
    expect(n['last-moment']).toBeLessThan(400);
    const kinds = (r: string) =>
      Array.from({ length: 30 }, (_, i) => lightPlan(r, 200 + i * 300).kind).join();
    expect(kinds('route-a')).not.toBe(kinds('route-b'));
  });
});

describe('stepLight', () => {
  it('turns green long before, just before, or at the last moment', () => {
    for (const [p, eta] of [
      [plan('early', 16), 16],
      [plan('just', 3), 3],
      [plan('last-moment', 1.3), 1.3],
    ] as const) {
      const r = ride(p, 250, () => 9);
      expect(r.atPass).toBe('green');
      const green = r.seen.at(-1)!;
      expect(green.phase).toBe('green');
      expect(r.endS - green.t).toBeCloseTo(eta, 0);
      // Red before, through red-amber.
      expect(r.seen.at(-2)!.phase).toBe('red-amber');
      expect(r.seen.at(-3)!.phase).toBe('red');
    }
  });

  it('is never anything but green when passed, whatever the speed does', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 1500; run++) {
      const p = lightPlan(`route-${run}`, 300);
      const dt = [1 / 60, 1 / 30, 0.1, 0.25][run % 4]!;
      let v = rand() * 12;
      let until = 0;
      // Speeds jump without warning: stops, sprints, full speed from a standstill.
      const r = ride(
        p,
        20 + rand() * 400,
        (t) => {
          if (t >= until) {
            v = rand() < 0.25 ? 0 : rand() * 25;
            until = t + rand() * 6;
          }
          return v;
        },
        dt,
      );
      expect(r.passed).toBe(true);
      expect(r.atPass).toBe('green');
    }
  });

  it('gives way to a sprint from a stop on red', () => {
    const p = plan('last-moment', 1.2);
    const r = ride(p, 200, (t) => (t < 16 ? 0 : 20));
    expect(r.seen.some((x) => x.phase === 'red')).toBe(true);
    expect(r.atPass).toBe('green');
  });

  it('runs its ordinary cycle for a rider who stands far away, and stays green for one nearby', () => {
    const phases = (d: number) => {
      let l: Light | null = null;
      const out = new Set<string>();
      for (let t = 0; t < 70; t += 0.1) {
        l = stepLight(l, plan('just', 3), { distanceM: d, speedMps: 0, timeS: t, dtS: 0.1 });
        out.add(l.phase);
      }
      return out;
    };
    expect(phases(120)).toEqual(new Set(['green', 'amber', 'red', 'red-amber']));
    expect(phases(15)).toEqual(new Set(['green']));
  });

  it('takes a green back only through amber, when the rider stops far out', () => {
    const p = plan('early', 20);
    const r = ride(p, 300, (t) => (t < 16 ? 9 : t < 90 ? 0 : 9));
    const names = r.seen.map((s) => s.phase);
    names.forEach((n, i) => {
      if (n === 'red' && i > 0) expect(names[i - 1]).toBe('amber');
      if (n === 'amber') expect(names[i - 1]).toBe('green');
    });
    expect(names).toContain('amber');
    expect(r.atPass).toBe('green');
  });
});

describe('GreenWave', () => {
  it('counts lights in a row, not a jump over them, and says so from the third on', () => {
    const w = new GreenWave('route-a');
    const lights = [200, 400, 600, 800, 3000].map((m) => ({ at: m, alongM: m }));
    let t = 0;
    const go = (from: number, to: number) => {
      for (let d = from; d < to; d += 1, t += 0.1)
        w.update(
          lights.filter((l) => l.at > d && l.at < d + 450),
          { positionM: d, speedMps: 10, timeS: t, dtS: 0.1 },
        );
    };
    go(100, 450);
    expect([w.row, w.note(t)]).toEqual([2, null]);
    go(450, 610);
    expect([w.row, w.note(t)]).toEqual([3, 'Green wave ×3']);
    expect(w.note(t + 5)).toBeNull();
    go(700, 710);
    go(2900, 2990); // jumped over the one at 800
    expect(w.passed).toBe(3);
    t += 600;
    go(2990, 3010);
    expect([w.passed, w.row]).toEqual([4, 1]);
  });
});
