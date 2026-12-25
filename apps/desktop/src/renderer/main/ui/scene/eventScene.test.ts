import { describe, expect, it } from 'vitest';
import type { RideEventKind, RideEventLive, RideEventsLive } from '../../../../shared/rideEvents';
import {
  type Actor,
  boomAngle,
  carAt,
  cowAt,
  dogAt,
  eventKey,
  eventLight,
  EventSceneState,
  headlights,
  swerveM,
  tractorAt,
} from './eventScene';

const frame = (over: Partial<RideEventLive>, distanceM = 100, nowMs = 0) => {
  const s = new EventSceneState();
  s.setLive(
    {
      active: {
        seq: 1,
        kind: 'dog',
        reaction: 'sprint',
        phase: 'act',
        ageS: 1,
        remainingS: 5,
        windowS: 8,
        target: 200,
        progress: 0,
        aheadM: null,
        mapped: false,
        points: 0,
        ...over,
      },
    } as RideEventsLive,
    distanceM,
    0,
  );
  return s.update(nowMs)!;
};

describe('between two samples', () => {
  it('time runs on, but not for ever, and not while the ride stands still', () => {
    expect(frame({}, 100, 200)).toMatchObject({ t: 1.2, leftS: 4.8 });
    expect(frame({}, 100, 60_000).t).toBeCloseTo(1.6);
    const s = new EventSceneState();
    expect(s.update(0)).toBeNull();
    const active = { ...frame({}), ageS: 1, remainingS: 5, aheadM: null };
    s.setLive({ active } as unknown as RideEventsLive, 0, 0, false);
    expect(s.update(500)!.t).toBe(1);
    s.setLive(null, 0, 0);
    expect(s.update(0)).toBeNull();
  });

  it('a spot on the road stays where it is as the rider comes nearer', () => {
    expect(frame({ aheadM: 40 }, 100).atM).toBe(140);
    expect(frame({ aheadM: 30 }, 110).atM).toBe(140);
    expect(frame({}).atM).toBeNull();
  });

  it('with less motion a new picture only when something changed', () => {
    expect(eventKey(null)).toBe('');
    expect(eventKey(frame({}))).toBe(eventKey(frame({ ageS: 1.2 })));
    expect(eventKey(frame({}))).not.toBe(eventKey(frame({ phase: 'made' })));
  });
});

describe('nobody comes into the own line', () => {
  /** Level with the rider (their bike is about ±0.5 m round 1.35 m) means beside them. */
  const beside = (a: Actor | null, halfM: number) => {
    if (!a || a.alpha <= 0.02 || a.aheadM > 1.5 || a.aheadM < -3) return;
    expect(a.lat + halfM < 0.85 || a.lat - halfM > 1.85).toBe(true);
  };
  for (const reduced of [false, true])
    it(`dog, tractor, car and cow keep to the side (reduced: ${reduced})`, () => {
      for (const phase of ['announce', 'act', 'made', 'missed'] as const)
        for (let ageS = 0; ageS <= 4; ageS += 0.05)
          for (const progress of phase === 'act' ? [0, 0.5, 1] : [phase === 'made' ? 1 : 0]) {
            const f = (kind: RideEventKind) => frame({ kind, phase, ageS, progress });
            beside(dogAt(f('dog'), reduced), 0.35);
            beside(tractorAt(f('tractor'), reduced), 1.05);
            beside(carAt(f('car'), reduced), 0.9);
            for (let ahead = 5; ahead > -4; ahead -= 0.5)
              beside(cowAt(frame({ kind: 'cow', phase, ageS, aheadM: ahead }), 100), 1.3);
          }
    });

  it('the car shows first by its lights, then passes', () => {
    expect(carAt(frame({ kind: 'car' }), false)).toBeNull();
    expect(headlights(frame({ kind: 'car' }))).toBeGreaterThan(0.5);
    expect(headlights(frame({ kind: 'dog' }))).toBe(0);
    const at = (ageS: number) => carAt(frame({ kind: 'car', phase: 'made', ageS }), false)!.aheadM;
    expect(at(2)).toBeGreaterThan(at(1));
  });

  it('the tractor pulls over as the push goes on', () => {
    const at = (progress: number) => tractorAt(frame({ kind: 'tractor', progress }), false);
    expect(at(1).lat).toBeGreaterThan(at(0).lat);
    expect(at(1).aheadM).toBeLessThan(at(0).aheadM);
  });
});

describe('barrier, light and swerve', () => {
  it('the booms close with the time and never lie across for whoever made it', () => {
    const at = (remainingS: number) => boomAngle(frame({ kind: 'crossing', remainingS }), false);
    expect(at(8)).toBeGreaterThan(at(1));
    expect(boomAngle(frame({ phase: 'made' }), false)).toBeGreaterThan(25);
    expect(boomAngle(frame({ phase: 'missed', ageS: 4 }), true)).toBeLessThan(10);
  });

  it('the light is green until the last moments, amber when missed, never red', () => {
    expect(eventLight(frame({ kind: 'light', phase: 'announce' }))).toBe('green');
    expect(eventLight(frame({ kind: 'light', remainingS: 1 }))).toBe('amber');
    expect(eventLight(frame({ kind: 'light', phase: 'made' }))).toBe('green');
    expect(eventLight(frame({ kind: 'light', phase: 'missed' }))).toBe('amber');
  });

  it('a dodge swings round the hole; none with less motion or when missed', () => {
    const hole = (over: Partial<RideEventLive>) =>
      frame({ kind: 'pothole', phase: 'made', progress: 1, aheadM: 1, ...over });
    expect(swerveM(hole({}), 100, false)).toBeGreaterThan(0.8);
    expect(swerveM(hole({ aheadM: 30 }), 100, false)).toBe(0);
    expect(swerveM(hole({ aheadM: -10 }), 100, false)).toBe(0);
    expect(swerveM(hole({}), 100, true)).toBe(0);
    expect(swerveM(hole({ phase: 'missed' }), 100, false)).toBe(0);
    expect(swerveM(hole({ kind: 'cow' }), 100, false)).toBe(0);
    expect(swerveM(null, 100, false)).toBe(0);
  });
});
