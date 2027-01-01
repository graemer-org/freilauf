import { turnarounds } from '@freilauf/routes';
import { draftSaving } from '@freilauf/sim';
import { describe, expect, it } from 'vitest';
import {
  oncomingAlpha,
  oncomingLateralM,
  OncomingRiders,
  ridesAcross,
  withOncoming,
} from './oncoming';
import { ROAD } from './roadMath';
import { placeGhost, placeRiders, withGhost } from './sceneMath';
import { syntheticTrack } from './testTrack';

/** 600 m out, round within 12 m, and back. */
const track = syntheticTrack([{ lengthM: 600 }, { lengthM: 12, turnDeg: 180 }, { lengthM: 600 }]);
const turn = turnarounds(track)[0]!.atM;
const at = (me: number, other: number, speedMps = 0) => {
  const riders = new OncomingRiders();
  riders.setLive([{ id: 'ghost', distanceM: other, speedMps }], 0);
  return riders.update(track, me, 0, 0, true).get('ghost') ?? null;
};

describe('oncoming riders in the scene', () => {
  it('close in at the speed of both, without steps at the samples', () => {
    const riders = new OncomingRiders();
    const dt = 1 / 60;
    let last = Infinity;
    for (let i = 0; i < 600; i++) {
      const t = i * dt;
      if (i % 15 === 0)
        riders.setLive([{ id: 'a', distanceM: turn + 20 + 9 * t, speedMps: 9 }], t * 1000);
      const { aheadM } = riders.update(track, turn - 400 + 8 * t, t * 1000, dt, false).get('a')!;
      expect(Math.abs(aheadM - (380 - 17 * t))).toBeLessThan(1.5);
      if (i > 0) expect(Math.abs(last - aheadM - 17 * dt)).toBeLessThan(0.1);
      last = aheadM;
    }
  });

  it('are forgotten when they leave, and nobody comes without a route', () => {
    const riders = new OncomingRiders();
    riders.setLive([{ id: 'a', distanceM: turn + 20, speedMps: 9 }], 0);
    expect(riders.update(null, turn - 100, 0, 0, true).size).toBe(0);
    expect(riders.update(track, turn - 100, 0, 0, true).size).toBe(1);
    riders.setLive([], 0);
    expect(riders.update(track, turn - 100, 0, 0, true).size).toBe(0);
  });

  it('ride on the left of the picture, over from the right-hand lane when they have turned', () => {
    for (const id of ['ghost', 'a', 'b', 'somebody']) {
      const lat = oncomingLateralM(id, at(turn - 300, turn + 100)!);
      expect(lat).toBeLessThan(-0.9);
      expect(lat).toBeGreaterThan(-ROAD.halfWidthM + 0.5);
      expect(oncomingLateralM(id, at(turn - 300, turn + 0.1)!)).toBeGreaterThan(0);
    }
    expect(ridesAcross(at(turn - 300, turn + 2)!)).toBe(true);
    expect(ridesAcross(at(turn - 300, turn + 20)!)).toBe(false);
    expect(ridesAcross(at(turn + 3, turn - 2.9 - 20)!)).toBe(false);
  });

  it('are not there while the rider turns round', () => {
    expect(oncomingAlpha(at(turn - 300, turn + 100)!)).toBe(1);
    expect(oncomingAlpha(at(turn + 10, turn - 100)!)).toBe(0);
  });

  it('give no draft, however near they pass', () => {
    const me = turn - 100;
    expect(draftSaving([{ gapM: 2 }], 10)).toBeGreaterThan(0.2);
    for (let past = 90; past <= 110; past += 2) {
      // What the ride counts is the distance along the route.
      const gapM = turn + past - me;
      expect(Math.abs(at(me, turn + past)?.aheadM ?? 0)).toBeLessThan(15);
      expect(draftSaving([{ gapM }], 10)).toBe(0);
    }
  });
});

describe('oncoming riders in the side view', () => {
  const friend = (peerId: string, gapM: number) => ({
    peerId,
    name: peerId,
    gapM,
    speedMps: 8,
    cadenceRpm: 80,
    stale: false,
  });
  const me = turn - 200;

  it('are placed where they are met, behind all others and facing left', () => {
    const placed = withGhost(
      placeRiders([friend('near', 4), friend('far', 90)]),
      placeGhost({ status: 'racing', aheadM: turn + 180 - me, speedMps: 8 }),
    );
    const list = withOncoming(placed, new Map([['ghost', at(me, turn + 180)!]]));
    expect(list.map((p) => p.id)).toEqual(['ghost', 'far', 'near']);
    expect(list[0]!.oncoming).toMatchObject({ facing: -1, outM: 0, inM: 0 });
    expect(list[0]!.onRoad).toBe(true);
    expect(Math.abs(list[0]!.gapM - 20)).toBeLessThan(2);
    expect(withOncoming(placed, new Map())).toBe(placed);
  });
});
