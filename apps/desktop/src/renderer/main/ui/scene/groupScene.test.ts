import { SLOPE_PLAY } from '../scenePlace';
import { describe, expect, it } from 'vitest';
import type { PassingGroupLive } from '../../../../shared/drafting';
import {
  NearState,
  drawnSideM,
  GroupSceneState,
  groupLabel,
  jerseyOf,
  looksOf,
  rideOutM,
  sidePlaces,
  swingOutM,
} from './groupScene';
import { ROAD } from './roadMath';

const group = (gaps: number[], over: Partial<PassingGroupLive> = {}): PassingGroupLive => ({
  seq: 1,
  kind: 'touring',
  from: 'behind',
  phase: 'passing',
  ageS: 1,
  riders: gaps.map((gapM) => ({ gapM, sideM: -1.6 })),
  speedMps: 9,
  joined: false,
  stayS: 0,
  holdW: 200,
  turn: null,
  end: null,
  fade: 1,
  tone: 0,
  ...over,
});

describe('a simulated group between two samples', () => {
  it('rolls on smoothly at its own speed', () => {
    const s = new GroupSceneState();
    let gap = 0;
    let last = 0;
    s.setLive(group([0]), 8, 0);
    for (let ms = 0; ms < 5000; ms += 16) {
      if (ms % 256 === 0) s.setLive(group([(gap = ms / 1000)]), 8, ms);
      const g = s.update(ms, 0.016, false)!.riders[0]!.gapM;
      expect(g - last).toBeGreaterThan(-0.001);
      expect(g - last).toBeLessThan(0.05);
      last = g;
    }
    expect(last).toBeCloseTo(gap, 0);
  });

  it('stands still with reduced motion or in a pause, and is as the sample has it', () => {
    const s = new GroupSceneState();
    s.setLive(group([3, 0.4]), 8, 0);
    const a = s.update(500, 0.016, true)!;
    expect(a.riders.map((r) => r.gapM)).toEqual([3, 0.4]);
    expect(s.update(900, 0.4, true)!.riders).toEqual(a.riders);
    s.setLive(null, 8, 1000);
    expect(s.update(1000, 0.1, false)).toBeNull();
  });

  it('says that it is simulated; a chain gang wears one jersey, never the grey one', () => {
    expect(groupLabel('pair')).toBe('Two riders (simulated)');
    expect(new Set([0, 1, 2, 3].map((i) => jerseyOf('chainGang', 0.5, i))).size).toBe(1);
    expect(new Set([0, 1, 2].map((i) => jerseyOf('touring', 0.99, i)))).toEqual(new Set([0, 1, 3]));
  });
});

describe('who they are', () => {
  it('a chain gang shares the jersey, but no two next to each other look the same', () => {
    for (const kind of ['chainGang', 'touring', 'pair'] as const)
      for (const tone of [0, 0.3, 0.7, 0.99]) {
        const all = Array.from({ length: 7 }, (_, i) => looksOf(kind, tone, i));
        if (kind === 'chainGang') expect(new Set(all.map((l) => l.jersey)).size).toBe(1);
        all.slice(1).forEach((l, i) => {
          expect(l.size).not.toBe(all[i]!.size);
          expect(l.helmet).not.toBe(all[i]!.helmet);
        });
        expect(new Set(all.map((l) => l.skin)).size).toBeGreaterThan(1);
        for (const l of all) expect(Math.abs(l.size - 1)).toBeLessThan(0.1);
      }
  });
});

describe('side view: in and out of the picture', () => {
  it('whoever fades rides out ahead or behind; the others are where they are', () => {
    expect(rideOutM(5, 1, 3)).toBeCloseTo(0, 9);
    expect(rideOutM(5, 0, 3)).toBe(6);
    expect(rideOutM(-5, 0, 3)).toBe(-6);
  });
});

describe('side view: what the cards keep clear of', () => {
  const friend = (gapM: number, over = {}) => ({ gapM, onRoad: true, ...over });
  it('names the sides where others ride, for a while after they left them; not for the ghost', () => {
    const n = new NearState();
    n.update(0, [friend(5, { ghost: true }), friend(200, { onRoad: false })], null, 0, true);
    expect(n.near).toBe('');
    n.update(0, [friend(5)], null, 1000, true);
    expect(n.near).toBe('ahead');
    n.update(0, [friend(-5)], null, 2000, true);
    expect(n.near).toBe('ahead behind');
    n.update(0, [friend(-5)], null, 7000, true);
    expect(n.near).toBe('behind');
    n.update(0, [], null, 7000, false);
    expect(n.near).toBe('');
  });
  it('follows the slope in steps, never further off than the places allow, without flicker', () => {
    const n = new NearState();
    const steps = new Set<number>();
    for (let s = -0.38; s <= 0.38; s += 0.001) {
      n.update(s, [], null, 0, true);
      expect(Math.abs(n.slope - s)).toBeLessThanOrEqual(SLOPE_PLAY);
      steps.add(n.slope);
    }
    expect(steps.size).toBeLessThan(22);
    n.update(0.022, [], null, 0, true);
    const was = n.slope;
    n.update(0.018, [], null, 0, true);
    n.update(0.022, [], null, 0, true);
    expect(n.slope).toBe(was);
  });
});

describe('overtaking slower riders in the road view', () => {
  const at = (gapM: number, sideM: number) => {
    const s = new GroupSceneState();
    s.setLive(group([], { riders: [{ gapM, sideM }] }), 9, 0);
    return s.update(0, 0, true);
  };
  it('they stay on the asphalt, the rider swings out for them, and the room between stays', () => {
    for (const offset of [-1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2]) {
      const sideM = Math.min(1.7, Math.max(1.45, offset + 1.3));
      const theirs = drawnSideM(sideM);
      const own = offset - swingOutM(at(0, sideM), offset);
      expect(ROAD.riderBaseM + theirs + 0.3).toBeLessThan(ROAD.halfWidthM - ROAD.edgeInsetM);
      expect(theirs - own).toBeGreaterThanOrEqual(1.349);
      expect(own).toBeGreaterThanOrEqual(-ROAD.riderReachM);
    }
  });
  it('nothing of it for a group that passes, that rides in line, or that is far off', () => {
    for (const side of [-1.6, 0]) {
      expect(drawnSideM(side)).toBeCloseTo(side, 9);
      expect(swingOutM(at(2, side), 0)).toBe(0);
    }
    expect(swingOutM(at(30, 1.45), 0)).toBe(0);
    expect(swingOutM(null, 0)).toBe(0);
  });
});

describe('side view', () => {
  it('true to scale close by, pulled to the edge further off, distances kept', () => {
    expect(sidePlaces([{ gapM: 2 }, { gapM: -0.5 }], 5)).toEqual([2, -0.5]);
    const far = sidePlaces([{ gapM: 42.6 }, { gapM: 40 }], 5);
    expect(far[1]).toBeLessThan(5);
    expect(far[1]).toBeGreaterThan(4);
    expect(far[0]! - far[1]!).toBeCloseTo(2.6);
    let last = -Infinity;
    for (let g = -60; g <= 60; g += 0.5) {
      const [x] = sidePlaces([{ gapM: g }], 5);
      expect(x).toBeGreaterThan(last);
      last = x!;
    }
    expect(sidePlaces([], 5)).toEqual([]);
  });
});
