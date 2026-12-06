import { describe, expect, it } from 'vitest';
import type { RideRecap } from '@freilauf/session';
import type { RideDigest } from './digest';
import { PERSONA_RULES, personaFor } from './persona';
import type { WrapStats } from './stats';
import { computeWrap } from './stats';
import { testDigest as d } from './testDigest';

const Y = { kind: 'year', year: 2026 } as const;
const wrap = (rides: RideDigest[]): WrapStats => computeWrap(rides, Y, '2027-01-02');
const r = (v: Partial<RideRecap>): RideRecap => ({ v: 1, ...v });

/** Ten plain evening rides on weekdays: nothing special — a steady diesel. */
function base(
  n = 10,
  over: (i: number) => Partial<RideDigest> = () => ({}),
  time: (i: number) => string = () => '17:00',
): RideDigest[] {
  return Array.from({ length: n }, (_, i) =>
    d(`2026-03-${String(i + 2).padStart(2, '0')}T${time(i)}`, {
      climbM: 100,
      distanceM: 30_000,
      best: { p5s: 500, p1m: 330, p5m: 260, p20m: 220 },
      ...over(i),
    }),
  );
}

describe('rider type', () => {
  it('every rule has a name and a plain description; ten types, diesel last', () => {
    expect(PERSONA_RULES).toHaveLength(10);
    expect(PERSONA_RULES.at(-1)!.id).toBe('diesel');
    expect(new Set(PERSONA_RULES.map((x) => x.id)).size).toBe(10);
    for (const rule of PERSONA_RULES) expect(rule.rule.length).toBeGreaterThan(10);
  });

  it('Steady diesel when nothing else holds, with a reason from the numbers', () => {
    const p = personaFor(wrap(base()));
    expect(p.id).toBe('diesel');
    expect(p.reason).toMatch(/^10 rides averaging 60 minutes/);
  });

  const cases: [string, RideDigest[]][] = [
    [
      'binge',
      base(10, (i) => (i < 5 ? { recap: r({ workout: { kind: 'episode', minutes: 60 } }) } : {})),
    ],
    [
      'rowdy',
      base(10, (i) =>
        i < 3 ? { recap: r({ rumble: { feedBags: 3, used: 2, hitsGiven: 4, hitsTaken: 1 } }) } : {},
      ),
    ],
    [
      'ghostHunter',
      base(10, (i) =>
        i < 5 ? { recap: r({ ghost: { won: i % 2 === 0, gapS: 5, complete: true } }) } : {},
      ),
    ],
    ['mountainGoat', base(10, () => ({ climbM: 400, distanceM: 30_000 }))],
    [
      'social',
      base(10, (i) => (i < 4 ? { recap: r({ company: { riders: 1, names: ['Anna'] } }) } : {})),
    ],
    [
      'explorer',
      base(10, (i) => ({
        route: { id: `r${i % 6}`, name: null, lengthM: 1, fullTimeS: null, windKey: null },
      })),
    ],
    ['sprinter', base(10, () => ({ best: { p5s: 900, p1m: 400, p5m: 290, p20m: 250 } }))],
    [
      'earlyBird',
      base(
        10,
        () => ({}),
        (i) => (i < 5 ? '06:30' : '17:00'),
      ),
    ],
    [
      'nightOwl',
      base(
        10,
        () => ({}),
        (i) => (i < 5 ? '21:00' : '17:00'),
      ),
    ],
  ];
  for (const [id, rides] of cases) {
    it(`${id}: its rule picks it, with a reason`, () => {
      const p = personaFor(wrap(rides));
      expect(p.id).toBe(id);
      expect(p.reason.length).toBeGreaterThan(10);
      expect(p.reason).toMatch(/\d/);
    });
  }

  it('just below a threshold does not count', () => {
    // 2 Rumbles of 10 rides: not a rowdy (needs 3); 4 ghost races: not a hunter (needs 5).
    const rides = base(10, (i) =>
      i < 2
        ? { recap: r({ rumble: { feedBags: 3, used: 2, hitsGiven: 4, hitsTaken: 1 } }) }
        : i < 6
          ? { recap: r({ ghost: { won: true, gapS: 3, complete: true } }) }
          : {},
    );
    expect(personaFor(wrap(rides)).id).toBe('diesel');
  });

  it('exclusive and ordered: the first rule that holds wins', () => {
    // A climbing, sprinting early bird who binge-watches episodes: Binge rider comes first.
    const all = base(
      10,
      (i) => ({
        climbM: 400,
        best: { p5s: 900, p1m: 400, p5m: 290, p20m: 250 },
        ...(i < 6 ? { recap: r({ workout: { kind: 'episode', minutes: 60 } }) } : {}),
      }),
      () => '06:00',
    );
    const s = wrap(all);
    const holding = PERSONA_RULES.filter((rule) => rule.test(s) !== null).map((x) => x.id);
    expect(holding).toEqual(['binge', 'mountainGoat', 'sprinter', 'earlyBird', 'diesel']);
    expect(personaFor(s).id).toBe('binge');
    // Same numbers, same type, every time.
    expect(personaFor(wrap(all))).toEqual(personaFor(s));
  });
});
