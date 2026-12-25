import { describe, expect, it } from 'vitest';
import { PRIORITY } from './cues';
import type { CueRequest } from './limiter';
import { BUDGET, CueLimiter } from './limiter';

const req = (over: Partial<CueRequest>): CueRequest => ({
  name: 'a',
  priority: PRIORITY.action,
  minGapS: 0,
  maxWaitS: 1,
  durationS: 0.4,
  atS: 0,
  ...over,
});

describe('CueLimiter', () => {
  it('drops the same cue within its gap', () => {
    const l = new CueLimiter();
    expect(l.request(req({ minGapS: 2 }), 0).play).toBe(true);
    expect(l.request(req({ minGapS: 2, atS: 1.5 }), 1.5)).toEqual({ play: false, reason: 'gap' });
    expect(l.request(req({ minGapS: 2, atS: 2.1 }), 2.1).play).toBe(true);
  });

  it('an equal cue waits for its turn, up to maxWaitS', () => {
    const l = new CueLimiter();
    l.request(req({}), 0);
    const b = l.request(req({ name: 'b' }), 0);
    expect(b.play && b.startS).toBeCloseTo(0.45, 3);
    expect(b.play && b.cut).toEqual([]);
    expect(l.request(req({ name: 'c', maxWaitS: 0.5 }), 0)).toEqual({
      play: false,
      reason: 'busy',
    });
  });

  it('a more important cue cuts a lesser one at once', () => {
    const l = new CueLimiter();
    const a = l.request(req({ priority: PRIORITY.info, durationS: 2 }), 0);
    const b = l.request(req({ name: 'b', priority: PRIORITY.alarm, atS: 0.5 }), 0.5);
    expect(b).toMatchObject({ play: true, startS: 0.5, cut: [a.play && a.id] });
  });

  it('nothing cuts or moves the booked ticks; others fit around them', () => {
    const l = new CueLimiter();
    const tick = (atS: number, durationS = 0.07) =>
      l.request(
        req({ name: 'tick', priority: PRIORITY.timing, maxWaitS: 0, atS, durationS, group: 's' }),
        0,
      );
    for (const at of [1, 2, 3]) expect(tick(at)).toMatchObject({ play: true, startS: at });
    expect(tick(4, 0.6)).toMatchObject({ play: true, startS: 4 });
    // 0.8 s fits between two ticks; 1.5 s only after the tone.
    const alarm = l.request(
      req({ name: 'x', priority: PRIORITY.alarm, atS: 1.02, durationS: 0.8, maxWaitS: 5 }),
      1.02,
    );
    expect(alarm).toMatchObject({ play: true, cut: [] });
    expect(alarm.play && alarm.startS).toBeCloseTo(1.12, 2);
    const long = l.request(
      req({ name: 'y', priority: PRIORITY.alarm, atS: 1.02, durationS: 1.5, maxWaitS: 5 }),
      1.02,
    );
    expect(long.play && long.startS).toBeGreaterThan(4.6);
    expect(l.slots.filter((s) => s.group === 's')).toHaveLength(4);
  });

  it('a flood of small cues is capped, important ones still get through', () => {
    const l = new CueLimiter();
    const played = Array.from({ length: 12 }, (_, i) =>
      l.request(req({ name: `n${i}`, atS: i * 0.45 }), i * 0.45),
    ).filter((d) => d.play);
    expect(played).toHaveLength(BUDGET);
    expect(l.request(req({ name: 'z', priority: PRIORITY.alarm, atS: 5.5 }), 5.5).play).toBe(true);
  });

  it('cancel unbooks a group, and its cues may be booked again', () => {
    const l = new CueLimiter();
    l.request(req({ name: 'go', atS: 3, group: 's', minGapS: 5 }), 0);
    expect(l.cancel('s', 1)).toHaveLength(1);
    expect(l.slots).toEqual([]);
    expect(l.request(req({ name: 'go', atS: 1, minGapS: 5 }), 1).play).toBe(true);
  });
});
