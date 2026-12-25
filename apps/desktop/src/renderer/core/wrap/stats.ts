/**
 * Freilauf Wrap's numbers (docs/wrap.md): everything the story shows, computed from ride digests
 * (digest.ts) of a period. Pure and deterministic; a fact that has no data is null (or 0 for
 * counts) and its card is left out — never a row of zeros.
 */
import type { BestEfforts } from '@freilauf/community';
import { BEST_EFFORT_KEYS, addWeeks, weekKeyOfDay, weeksBetween } from '@freilauf/community';
import type { Comparison } from './comparisons';
import {
  climbComparison,
  distanceComparison,
  energyComparison,
  headlineComparison,
} from './comparisons';
import type { RideDigest } from './digest';
import type { WrapPeriod } from './period';
import { inPeriod, isRunning, periodKey, periodLabel } from './period';
import type { Persona } from './persona';
import { personaFor } from './persona';

/** 1 – 3 rides: the short, kind version. */
export const FEW_RIDES = 3;

export interface DayRef {
  /** Local day, `2026-03-14`. */
  day: string;
  rideId: string;
}

export interface Named {
  name: string;
  rides: number;
}

export interface WrapStats {
  period: WrapPeriod;
  label: string;
  /** The period is still running ("2026 so far"). */
  soFar: boolean;
  rides: number;
  /** 1 – FEW_RIDES rides. */
  few: boolean;
  activeDays: number;
  totals: {
    distanceM: number;
    movingS: number;
    climbM: number;
    workKj: number;
    /** null when no ride had an estimate. */
    kcal: number | null;
    fatG: number | null;
    carbG: number | null;
  };
  longestRide: (DayRef & { movingS: number; distanceM: number }) | null;
  biggestClimbDay: { day: string; climbM: number; rides: number } | null;
  /** The quickest full ride of a route (by average speed over the route). */
  fastestRouteRide:
    (DayRef & { routeId: string; name: string | null; timeS: number; speedMps: number }) | null;
  /** The route ridden most (at least twice). */
  favouriteRoute: { routeId: string; name: string | null; rides: number; distanceM: number } | null;
  /** Rides per weekday (Monday first) and per hour of the start, in local time. */
  weekdays: number[];
  hours: number[];
  favouriteWeekday: number | null;
  favouriteHour: number | null;
  /** Longest runs of consecutive days and ISO weeks with a ride (inside the period). */
  streakDays: { length: number; from: string; to: string } | null;
  streakWeeks: { length: number; from: string; to: string } | null;
  /** Year periods: moving time per month (s) and the busiest month (1–12). */
  months: number[] | null;
  busiestMonth: { month: number; movingS: number; rides: number } | null;
  /** The best power of the period per duration, with its day. */
  bests: Record<keyof BestEfforts, { powerW: number; day: string } | null>;
  /** Durations whose best of the period beat every ride before the period. */
  newPowerBests: (keyof BestEfforts)[];
  /** FTP as stored with the rides: first, last and every change. */
  ftp: { first: number; last: number; changes: { day: string; ftpW: number }[] } | null;
  /** Time-weighted average and normalised power, and the trend first half → second half. */
  power: { avgW: number; npW: number; trend: { fromW: number; toW: number } | null } | null;
  heartRate: { avgBpm: number; maxBpm: number; rides: number } | null;
  /** Seconds in power zones 1–7. */
  zonesS: number[] | null;
  ghost: { won: number; lost: number; bestMarginS: number | null } | null;
  /** Rides that set a new best time for a whole route (same wind conditions). */
  routeBests: number;
  rumble: {
    rides: number;
    feedBags: number;
    used: number;
    hitsGiven: number;
    hitsTaken: number;
    favouriteItem: { kind: string; uses: number } | null;
  } | null;
  powerUps: { rides: number; picked: number; used: number } | null;
  /** Quick events (docs/events.md); absent in a Wrap cached before they existed. */
  events?: {
    rides: number;
    seen: number;
    made: number;
    bestStreak: number;
    favourite: { kind: string; made: number } | null;
  } | null;
  /** Drafting (docs/drafting.md); absent in a Wrap cached before it existed. */
  drafting?: {
    rides: number;
    timeS: number;
    distanceM: number;
    groups: number;
    pulls: number;
    longestS: number;
  } | null;
  cheers: { named: number; anonymous: number; top: Named | null } | null;
  chalk: { passed: number; written: number } | null;
  company: { rides: number; top: Named | null } | null;
  episodes: { rides: number; minutes: number } | null;
  workouts: { rides: number; minutes: number } | null;
  windRides: number;
  /** Routes ridden for the first time ever in the period. */
  routesDiscovered: { count: number; names: string[] };
  distinctRoutes: number;
  comparisons: {
    climb: Comparison | null;
    distance: Comparison | null;
    energy: Comparison | null;
    headline: Comparison | null;
  };
  /** Null for the short version (too few rides to say). */
  persona: Persona | null;
  /** How many rides lacked the recap counters (recorded before they existed). */
  ridesWithoutRecap: number;
}

export interface WrapExtras {
  /** Chalk messages written in the period (counted as they are written). */
  chalkWritten?: number;
}

const DAY_MS = 86_400_000;

function dayIndex(day: string): number {
  return Math.round(
    Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8))) / DAY_MS,
  );
}

function argmax(values: readonly number[]): number | null {
  let best: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (values[i]! > 0 && (best === null || values[i]! > values[best]!)) best = i;
  }
  return best;
}

/** The name that occurs in the most rides (ties: the one seen first). */
function topName(lists: readonly (readonly string[])[]): Named | null {
  const counts = new Map<string, number>();
  for (const names of lists)
    for (const n of new Set(names)) counts.set(n, (counts.get(n) ?? 0) + 1);
  let top: Named | null = null;
  for (const [name, rides] of counts) if (!top || rides > top.rides) top = { name, rides };
  return top;
}

function longestRun(
  sorted: readonly number[],
): { length: number; from: number; to: number } | null {
  if (sorted.length === 0) return null;
  let best = { length: 1, from: sorted[0]!, to: sorted[0]! };
  let start = sorted[0]!;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1]! + 1) start = sorted[i]!;
    const length = sorted[i]! - start + 1;
    if (length > best.length) best = { length, from: start, to: sorted[i]! };
  }
  return best;
}

function dayOfIndex(i: number): string {
  return new Date(i * DAY_MS).toISOString().slice(0, 10);
}

const byStart = (a: RideDigest, b: RideDigest): number =>
  a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The Wrap of `period`. `history` is every ride on record (any order); rides before the period
 * decide what is new (bests, routes discovered). `today` is the local day now.
 */
export function computeWrap(
  history: readonly RideDigest[],
  period: WrapPeriod,
  today: string,
  extras: WrapExtras = {},
): WrapStats {
  const all = [...history].sort(byStart);
  const rides = all.filter((d) => inPeriod(d.day, period));
  // Local days sort as text; `<key>-00` sorts before the period's first day.
  const start = `${periodKey(period)}-00`;
  const before = all.filter((d) => d.day < start);
  const n = rides.length;

  // ── totals ──
  let distanceM = 0;
  let movingS = 0;
  let climbM = 0;
  let workKj = 0;
  let kcal: number | null = null;
  let fatG: number | null = null;
  let carbG: number | null = null;
  for (const r of rides) {
    distanceM += r.distanceM;
    movingS += r.movingS;
    climbM += r.climbM;
    workKj += r.workKj;
    if (r.kcal !== null) kcal = (kcal ?? 0) + r.kcal;
    if (r.fatG !== null) fatG = (fatG ?? 0) + r.fatG;
    if (r.carbG !== null) carbG = (carbG ?? 0) + r.carbG;
  }
  const days = [...new Set(rides.map((r) => r.day))].sort();

  // ── records ──
  let longest: RideDigest | null = null;
  for (const r of rides)
    if (r.movingS > 0 && (!longest || r.movingS > longest.movingS)) longest = r;
  const climbByDay = new Map<string, { climbM: number; rides: number }>();
  for (const r of rides) {
    const c = climbByDay.get(r.day) ?? { climbM: 0, rides: 0 };
    climbByDay.set(r.day, { climbM: c.climbM + r.climbM, rides: c.rides + 1 });
  }
  let biggestClimbDay: WrapStats['biggestClimbDay'] = null;
  for (const [day, c] of [...climbByDay].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (c.climbM >= 1 && (!biggestClimbDay || c.climbM > biggestClimbDay.climbM)) {
      biggestClimbDay = { day, climbM: Math.round(c.climbM), rides: c.rides };
    }
  }
  let fastest: WrapStats['fastestRouteRide'] = null;
  for (const r of rides) {
    const t = r.route?.fullTimeS ?? null;
    if (!r.route || t === null || t <= 0 || r.route.lengthM <= 0) continue;
    const speed = r.route.lengthM / t;
    if (!fastest || speed > fastest.speedMps) {
      fastest = {
        day: r.day,
        rideId: r.id,
        routeId: r.route.id,
        name: r.route.name,
        timeS: t,
        speedMps: speed,
      };
    }
  }

  // ── routes ──
  const routeCount = new Map<string, { rides: number; distanceM: number; name: string | null }>();
  for (const r of rides) {
    if (!r.route) continue;
    const c = routeCount.get(r.route.id) ?? { rides: 0, distanceM: 0, name: null };
    routeCount.set(r.route.id, {
      rides: c.rides + 1,
      distanceM: c.distanceM + r.distanceM,
      name: r.route.name ?? c.name,
    });
  }
  let favouriteRoute: WrapStats['favouriteRoute'] = null;
  for (const [routeId, c] of routeCount) {
    if (c.rides >= 2 && (!favouriteRoute || c.rides > favouriteRoute.rides)) {
      favouriteRoute = { routeId, name: c.name, rides: c.rides, distanceM: c.distanceM };
    }
  }
  const knownBefore = new Set(before.filter((r) => r.route).map((r) => r.route!.id));
  const discovered: string[] = [];
  const discoveredIds = new Set<string>();
  for (const r of rides) {
    if (!r.route || knownBefore.has(r.route.id) || discoveredIds.has(r.route.id)) continue;
    discoveredIds.add(r.route.id);
    if (r.route.name) discovered.push(r.route.name);
  }
  // New best route times: chronologically over the whole history, same route, wind and drafting or not.
  const bestTime = new Map<string, number>();
  let routeBests = 0;
  for (const r of all) {
    const t = r.route?.fullTimeS ?? null;
    if (!r.route || t === null || t <= 0) continue;
    const key = `${r.route.id}|${r.route.windKey ?? ''}|${r.route.drafted ? 'd' : ''}`;
    const prev = bestTime.get(key);
    if (prev === undefined || t < prev) {
      if (prev !== undefined && inPeriod(r.day, period)) routeBests++;
      bestTime.set(key, t);
    }
  }

  // ── rhythm ──
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const hours = Array.from({ length: 24 }, () => 0);
  for (const r of rides) {
    weekdays[r.weekday]!++;
    hours[r.hour]!++;
  }
  const dayRun = longestRun(days.map(dayIndex));
  const weeks = [
    ...new Set(days.map((d) => weekKeyOfDay(d)).filter((w): w is string => w !== null)),
  ].sort();
  let weekRun: WrapStats['streakWeeks'] = null;
  if (weeks.length > 0) {
    let best = { length: 1, from: weeks[0]!, to: weeks[0]! };
    let start = weeks[0]!;
    for (let i = 1; i < weeks.length; i++) {
      if (addWeeks(weeks[i - 1]!, 1) !== weeks[i]) start = weeks[i]!;
      const length = weeksBetween(start, weeks[i]!) + 1;
      if (length > best.length) best = { length, from: start, to: weeks[i]! };
    }
    weekRun = best;
  }
  let months: number[] | null = null;
  let busiestMonth: WrapStats['busiestMonth'] = null;
  if (period.kind === 'year' && n > 0) {
    months = Array.from({ length: 12 }, () => 0);
    const monthRides = Array.from({ length: 12 }, () => 0);
    for (const r of rides) {
      const m = Number(r.day.slice(5, 7)) - 1;
      months[m]! += r.movingS;
      monthRides[m]!++;
    }
    const m = argmax(months);
    if (m !== null) busiestMonth = { month: m + 1, movingS: months[m]!, rides: monthRides[m]! };
  }

  // ── power ──
  const bests = {} as WrapStats['bests'];
  const newPowerBests: (keyof BestEfforts)[] = [];
  for (const key of BEST_EFFORT_KEYS) {
    let top: { powerW: number; day: string } | null = null;
    for (const r of rides) {
      const v = r.best[key];
      if (v !== null && v > 0 && (!top || v > top.powerW)) top = { powerW: v, day: r.day };
    }
    bests[key] = top;
    let prior: number | null = null;
    for (const r of before) {
      const v = r.best[key];
      if (v !== null && (prior === null || v > prior)) prior = v;
    }
    if (top && prior !== null && top.powerW > prior) newPowerBests.push(key);
  }
  const ftpRides = rides.filter((r) => r.ftpW !== null);
  let ftp: WrapStats['ftp'] = null;
  if (ftpRides.length > 0) {
    const changes: { day: string; ftpW: number }[] = [];
    for (const r of ftpRides) {
      if (changes.length === 0 || changes.at(-1)!.ftpW !== r.ftpW) {
        changes.push({ day: r.day, ftpW: r.ftpW! });
      }
    }
    ftp = { first: changes[0]!.ftpW, last: changes.at(-1)!.ftpW, changes };
  }
  const powered = rides.filter((r) => r.avgPowerW > 0 && r.movingS > 0);
  let power: WrapStats['power'] = null;
  if (powered.length > 0) {
    const weight = (list: RideDigest[], f: (r: RideDigest) => number): number => {
      const t = list.reduce((a, r) => a + r.movingS, 0);
      return t > 0 ? Math.round(list.reduce((a, r) => a + f(r) * r.movingS, 0) / t) : 0;
    };
    const half = Math.floor(powered.length / 2);
    power = {
      avgW: weight(powered, (r) => r.avgPowerW),
      npW: weight(powered, (r) => r.npW),
      trend:
        powered.length >= 6
          ? {
              fromW: weight(powered.slice(0, half), (r) => r.avgPowerW),
              toW: weight(powered.slice(powered.length - half), (r) => r.avgPowerW),
            }
          : null,
    };
  }
  const withHr = rides.filter((r) => r.hr !== null);
  const heartRate =
    withHr.length > 0
      ? {
          avgBpm: Math.round(
            withHr.reduce((a, r) => a + r.hr!.avg * Math.max(1, r.movingS), 0) /
              withHr.reduce((a, r) => a + Math.max(1, r.movingS), 0),
          ),
          maxBpm: Math.max(...withHr.map((r) => r.hr!.max)),
          rides: withHr.length,
        }
      : null;
  let zonesS: number[] | null = null;
  for (const r of rides) {
    if (!r.zonesS) continue;
    zonesS ??= [0, 0, 0, 0, 0, 0, 0];
    r.zonesS.forEach((s, i) => (zonesS![i]! += s));
  }

  // ── recap counters ──
  const recaps = rides.map((r) => r.recap).filter((r) => r !== null);
  let won = 0;
  let lost = 0;
  let bestMarginS: number | null = null;
  for (const c of recaps) {
    // A duel ridden with drafting is neither won nor lost: the two are not alike.
    if (!c.ghost || c.drafting) continue;
    if (c.ghost.won) {
      won++;
      if (bestMarginS === null || c.ghost.gapS > bestMarginS) bestMarginS = c.ghost.gapS;
    } else lost++;
  }
  const rumbleRecaps = recaps.filter((c) => c.rumble);
  let rumble: WrapStats['rumble'] = null;
  if (rumbleRecaps.length > 0) {
    const items = new Map<string, number>();
    const sum = { feedBags: 0, used: 0, hitsGiven: 0, hitsTaken: 0 };
    for (const c of rumbleRecaps) {
      const ru = c.rumble!;
      sum.feedBags += ru.feedBags;
      sum.used += ru.used;
      sum.hitsGiven += ru.hitsGiven;
      sum.hitsTaken += ru.hitsTaken;
      for (const [k, v] of Object.entries(ru.items ?? {})) items.set(k, (items.get(k) ?? 0) + v);
    }
    let fav: { kind: string; uses: number } | null = null;
    for (const [kind, uses] of [...items].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (!fav || uses > fav.uses) fav = { kind, uses };
    }
    rumble = { rides: rumbleRecaps.length, ...sum, favouriteItem: fav };
  }
  const puRecaps = recaps.filter((c) => c.powerUps);
  const powerUps = puRecaps.length
    ? {
        rides: puRecaps.length,
        picked: puRecaps.reduce((a, c) => a + c.powerUps!.picked, 0),
        used: puRecaps.reduce((a, c) => a + c.powerUps!.used, 0),
      }
    : null;
  const eventRecaps = recaps.filter((c) => c.events);
  let events: WrapStats['events'] = null;
  if (eventRecaps.length > 0) {
    const kinds = new Map<string, number>();
    const sum = { seen: 0, made: 0, bestStreak: 0 };
    for (const c of eventRecaps) {
      const e = c.events!;
      sum.seen += e.seen;
      sum.made += e.made;
      sum.bestStreak = Math.max(sum.bestStreak, e.bestStreak);
      for (const [k, v] of Object.entries(e.kinds ?? {})) kinds.set(k, (kinds.get(k) ?? 0) + v);
    }
    let favourite: { kind: string; made: number } | null = null;
    for (const [kind, made] of [...kinds].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (!favourite || made > favourite.made) favourite = { kind, made };
    }
    events = { rides: eventRecaps.length, ...sum, favourite };
  }
  const drafts = recaps.map((c) => c.drafting).filter((x) => x !== undefined);
  const drafting = drafts.length
    ? {
        rides: drafts.length,
        timeS: drafts.reduce((a, x) => a + x.timeS, 0),
        distanceM: drafts.reduce((a, x) => a + x.distanceM, 0),
        groups: drafts.reduce((a, x) => a + (x.groups ?? 0), 0),
        pulls: drafts.reduce((a, x) => a + (x.pulls ?? 0), 0),
        longestS: Math.max(...drafts.map((x) => x.longestS ?? 0)),
      }
    : null;
  const cheerRecaps = recaps.filter((c) => c.cheers);
  const cheers = cheerRecaps.length
    ? {
        named: cheerRecaps.reduce((a, c) => a + c.cheers!.named, 0),
        anonymous: cheerRecaps.reduce((a, c) => a + c.cheers!.anonymous, 0),
        top: topName(cheerRecaps.map((c) => c.cheers!.names ?? [])),
      }
    : null;
  const passed = recaps.reduce((a, c) => a + (c.chalk?.passed ?? 0), 0);
  const written = Math.max(0, Math.floor(extras.chalkWritten ?? 0));
  const chalk = passed + written > 0 ? { passed, written } : null;
  const companyRecaps = recaps.filter((c) => c.company);
  const company = companyRecaps.length
    ? {
        rides: companyRecaps.length,
        top: topName(companyRecaps.map((c) => c.company!.names ?? [])),
      }
    : null;
  const workoutOf = (kind: 'episode' | 'workout') => {
    const list = recaps.filter(
      (c) =>
        c.workout &&
        (kind === 'episode' ? c.workout.kind === 'episode' : c.workout.kind !== 'episode'),
    );
    return list.length
      ? { rides: list.length, minutes: list.reduce((a, c) => a + c.workout!.minutes, 0) }
      : null;
  };
  const windRides = rides.filter((r) => r.route?.windKey).length;

  const climb = climbComparison(climbM);
  const distance = distanceComparison(distanceM);
  const energy = energyComparison(kcal);

  const stats: WrapStats = {
    period,
    label: periodLabel(period, today),
    soFar: isRunning(period, today),
    rides: n,
    few: n > 0 && n <= FEW_RIDES,
    activeDays: days.length,
    totals: {
      distanceM: Math.round(distanceM),
      movingS: Math.round(movingS),
      climbM: Math.round(climbM),
      workKj: Math.round(workKj),
      kcal: kcal === null ? null : Math.round(kcal),
      fatG: fatG === null ? null : Math.round(fatG),
      carbG: carbG === null ? null : Math.round(carbG),
    },
    longestRide: longest
      ? {
          day: longest.day,
          rideId: longest.id,
          movingS: longest.movingS,
          distanceM: longest.distanceM,
        }
      : null,
    biggestClimbDay,
    fastestRouteRide: fastest,
    favouriteRoute,
    weekdays,
    hours,
    favouriteWeekday: argmax(weekdays),
    favouriteHour: argmax(hours),
    streakDays: dayRun
      ? { length: dayRun.length, from: dayOfIndex(dayRun.from), to: dayOfIndex(dayRun.to) }
      : null,
    streakWeeks: weekRun,
    months,
    busiestMonth,
    bests,
    newPowerBests,
    ftp,
    power,
    heartRate,
    zonesS,
    ghost: won + lost > 0 ? { won, lost, bestMarginS } : null,
    routeBests,
    rumble,
    powerUps,
    events,
    drafting,
    cheers,
    chalk,
    company,
    episodes: workoutOf('episode'),
    workouts: workoutOf('workout'),
    windRides,
    routesDiscovered: { count: discoveredIds.size, names: discovered.slice(0, 5) },
    distinctRoutes: routeCount.size,
    comparisons: {
      climb,
      distance,
      energy,
      headline: headlineComparison([climb, distance, energy]),
    },
    persona: null,
    ridesWithoutRecap: rides.length - recaps.length,
  };
  stats.persona = n > FEW_RIDES ? personaFor(stats) : null;
  return stats;
}
