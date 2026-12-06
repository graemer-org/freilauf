/**
 * The rider type of a Wrap (docs/wrap.md): a playful persona from the period's numbers. The
 * rules are checked in a fixed order and the first that holds wins, so the result is
 * deterministic and every rider gets exactly one type; "Steady diesel" catches everyone else.
 * Each type carries a one-line reason built from the real numbers. Pure.
 */
import type { WrapStats } from './stats';

export type PersonaId =
  | 'binge'
  | 'rowdy'
  | 'ghostHunter'
  | 'mountainGoat'
  | 'social'
  | 'explorer'
  | 'sprinter'
  | 'earlyBird'
  | 'nightOwl'
  | 'diesel';

export interface Persona {
  id: PersonaId;
  name: string;
  /** One line from the numbers: why this type. */
  reason: string;
}

export interface PersonaRule {
  id: PersonaId;
  name: string;
  /** Plain description of the rule, for docs/wrap.md and the tests. */
  rule: string;
  /** The reason when the rule holds, else null. */
  test: (s: WrapStats) => string | null;
}

const pct = (part: number, whole: number): number => (whole > 0 ? (part / whole) * 100 : 0);
const share = (part: number, whole: number): string => `${Math.round(pct(part, whole))} %`;

function earlyRides(s: WrapStats): number {
  return s.hours.slice(0, 9).reduce((a, b) => a + b, 0);
}
function lateRides(s: WrapStats): number {
  return s.hours.slice(20).reduce((a, b) => a + b, 0);
}

/** In order: the first rule that holds names the rider. */
export const PERSONA_RULES: readonly PersonaRule[] = [
  {
    id: 'binge',
    name: 'Binge rider',
    rule: 'At least 3 episode workouts and at least 40 % of the riding time in them',
    test: (s) => {
      const e = s.episodes;
      if (!e || e.rides < 3 || s.totals.movingS <= 0) return null;
      const p = pct(e.minutes * 60, s.totals.movingS);
      return p >= 40
        ? `${share(e.minutes * 60, s.totals.movingS)} of your riding time was episode workouts — ${e.rides} of them.`
        : null;
    },
  },
  {
    id: 'rowdy',
    name: 'Rumble rowdy',
    rule: 'At least 3 Rumble rides, making up at least 25 % of all rides',
    test: (s) => {
      const r = s.rumble;
      if (!r || r.rides < 3 || pct(r.rides, s.rides) < 25) return null;
      return `${r.rides} Rumbles, ${r.hitsGiven} hit${r.hitsGiven === 1 ? '' : 's'} landed on others.`;
    },
  },
  {
    id: 'ghostHunter',
    name: 'Ghost hunter',
    rule: 'At least 5 ghost races, in at least 25 % of all rides',
    test: (s) => {
      const g = s.ghost;
      if (!g) return null;
      const races = g.won + g.lost;
      if (races < 5 || pct(races, s.rides) < 25) return null;
      return `${races} races against your own ghost, ${g.won} won.`;
    },
  },
  {
    id: 'mountainGoat',
    name: 'Mountain goat',
    rule: 'At least 2,000 m climbed and at least 12 m of climbing per km',
    test: (s) => {
      const { climbM, distanceM } = s.totals;
      if (climbM < 2000 || distanceM <= 0) return null;
      const perKm = climbM / (distanceM / 1000);
      return perKm >= 12
        ? `${Math.round(perKm)} m of climbing for every kilometre — ${climbM.toLocaleString('en-GB')} m in all.`
        : null;
    },
  },
  {
    id: 'social',
    name: 'Social spinner',
    rule: 'At least 3 rides in company, making up at least 30 % of all rides',
    test: (s) => {
      const c = s.company;
      if (!c || c.rides < 3 || pct(c.rides, s.rides) < 30) return null;
      return `${share(c.rides, s.rides)} of your rides had company${c.top ? `, most often ${c.top.name}` : ''}.`;
    },
  },
  {
    id: 'explorer',
    name: 'Explorer',
    rule: 'At least 6 different routes, or at least 5 routes ridden for the first time',
    test: (s) => {
      if (s.distinctRoutes < 6 && s.routesDiscovered.count < 5) return null;
      const fresh = s.routesDiscovered.count;
      return fresh > 0
        ? `${s.distinctRoutes} different routes, ${fresh} of them new to you.`
        : `${s.distinctRoutes} different routes, ridden again and again.`;
    },
  },
  {
    id: 'sprinter',
    name: 'Sprinter',
    rule: 'Best 5 s power at least 3 × the best 20 min power',
    test: (s) => {
      const p5 = s.bests.p5s?.powerW ?? null;
      const p20 = s.bests.p20m?.powerW ?? null;
      if (p5 === null || p20 === null || p20 <= 0 || p5 / p20 < 3) return null;
      return `${p5} W for 5 seconds — ${(p5 / p20).toFixed(1)} × your 20-minute best.`;
    },
  },
  {
    id: 'earlyBird',
    name: 'Early bird',
    rule: 'At least half of the rides started before 9:00',
    test: (s) => {
      const e = earlyRides(s);
      return s.rides > 0 && pct(e, s.rides) >= 50
        ? `${share(e, s.rides)} of your rides started before 9 in the morning.`
        : null;
    },
  },
  {
    id: 'nightOwl',
    name: 'Night owl',
    rule: 'At least half of the rides started at 20:00 or later',
    test: (s) => {
      const l = lateRides(s);
      return s.rides > 0 && pct(l, s.rides) >= 50
        ? `${share(l, s.rides)} of your rides started after 8 in the evening.`
        : null;
    },
  },
  {
    id: 'diesel',
    name: 'Steady diesel',
    rule: 'Everyone else: steady rides, week after week',
    test: (s) => {
      const avgMin = s.rides > 0 ? Math.round(s.totals.movingS / 60 / s.rides) : 0;
      const weeks = s.streakWeeks?.length ?? 0;
      return weeks >= 2
        ? `${s.rides} rides averaging ${avgMin} minutes, and ${weeks} weeks in a row with a ride.`
        : `${s.rides} rides averaging ${avgMin} minutes — steady does it.`;
    },
  },
];

export function personaFor(stats: WrapStats): Persona {
  for (const r of PERSONA_RULES) {
    const reason = r.test(stats);
    if (reason !== null) return { id: r.id, name: r.name, reason };
  }
  // Unreachable: the last rule always holds.
  return { id: 'diesel', name: 'Steady diesel', reason: `${stats.rides} rides.` };
}
