/**
 * A made-up ride history for trying Freilauf Wrap (simulation mode, tests, screenshots). It is
 * deterministic — the same years give the same rides — lives in memory only and is never
 * saved or mixed with real rides: every id starts with DEMO_PREFIX and the story says "Demo".
 */
import type { BestEfforts } from '@freilauf/community';
import { dayKey, seededRandom } from '@freilauf/community';
import type { RideRecap } from '@freilauf/session';
import type { RideDigest } from './digest';
import { DIGEST_VERSION, localHour, weekdayOfDay } from './digest';

export const DEMO_PREFIX = 'demo-';

const ROUTES = [
  { id: 'demo-lakeside', name: 'Lakeside Loop', lengthM: 18_400, climbPerKm: 6 },
  { id: 'demo-ridge', name: 'Ridge Road', lengthM: 31_200, climbPerKm: 21 },
  { id: 'demo-valley', name: 'Valley Classic', lengthM: 42_000, climbPerKm: 9 },
  { id: 'demo-pass', name: 'The Old Pass', lengthM: 24_800, climbPerKm: 34 },
  { id: 'demo-coast', name: 'Coast Flats', lengthM: 27_500, climbPerKm: 3 },
  { id: 'demo-forest', name: 'Forest Rollers', lengthM: 15_900, climbPerKm: 14 },
  { id: 'demo-harbour', name: 'Harbour Sprint', lengthM: 9_800, climbPerKm: 4 },
] as const;

const FRIENDS = ['Anna', 'Ben', 'Chiara', 'Deniz'];
const EVENTS = ['dog', 'townSprint', 'pothole', 'cow', 'tractor', 'gust'];
const ITEMS = ['bottle', 'puddle', 'hornets', 'cape', 'tailwind', 'tacks'];

/** The demo history: from 1 January of `fromYear` up to `nowMs`. */
export function demoHistory(fromYear: number, nowMs: number, utcOffsetMin = 60): RideDigest[] {
  const rand = seededRandom(0x5eed0000 + fromYear);
  const out: RideDigest[] = [];
  let ftp = 205;
  const start = Date.UTC(fromYear, 0, 1, 0, 0) - utcOffsetMin * 60_000;
  let seen = 0;
  for (let t = start; t <= nowMs; t += 86_400_000) {
    const day = dayKey(t + 12 * 3_600_000, utcOffsetMin);
    const month = Number(day.slice(5, 7));
    const weekday = weekdayOfDay(day);
    // More riding in the dark months, a streak in late January, weekends busier.
    const base = month <= 3 || month >= 10 ? 0.55 : 0.32;
    const streak = day >= `${fromYear}-01-18` && day <= `${fromYear}-02-01`;
    const p = streak ? 1 : base + (weekday >= 5 ? 0.15 : 0) - (weekday === 4 ? 0.2 : 0);
    if (rand() > p) continue;
    seen++;
    if (seen % 40 === 0) ftp += 4 + Math.floor(rand() * 5);
    const evening = rand() < 0.62;
    const hour = evening ? 18 + Math.floor(rand() * 3) : 6 + Math.floor(rand() * 2);
    const startedAt = t + (hour * 60 + Math.floor(rand() * 50)) * 60_000;
    if (startedAt > nowMs) break; // later today: not ridden yet
    const minutes = 30 + Math.floor(rand() * (weekday >= 5 ? 110 : 60));
    const movingS = minutes * 60;
    const onRoute = rand() < 0.7;
    const route = onRoute ? ROUTES[Math.floor(rand() * rand() * ROUTES.length)]! : null;
    const avgPowerW = Math.round(ftp * (0.62 + rand() * 0.18));
    const npW = Math.round(avgPowerW * (1.04 + rand() * 0.08));
    const speed = 7.4 + rand() * 2.2;
    const distanceM = Math.round(movingS * speed);
    const climbM = Math.round(
      (distanceM / 1000) * (route ? route.climbPerKm : 5) * (0.8 + rand() * 0.4),
    );
    const workKj = Math.round((avgPowerW * movingS) / 1000);
    // Every demo ride lasts at least 30 minutes: all four bests exist.
    const best: BestEfforts = {
      p5s: Math.round(ftp * (2.6 + rand() * 1.4)),
      p1m: Math.round(ftp * (1.45 + rand() * 0.4)),
      p5m: Math.round(ftp * (1.08 + rand() * 0.15)),
      p20m: Math.round(ftp * (0.9 + rand() * 0.12)),
    };
    const fullRoute = route && distanceM >= route.lengthM && rand() < 0.6;
    const recap: RideRecap = { v: 1, utcOffsetMin };
    if (route) recap.routeName = route.name;
    const kind = rand();
    if (kind < 0.22) recap.workout = { kind: 'episode', minutes };
    else if (kind < 0.36) recap.workout = { kind: 'workout', minutes };
    if (fullRoute && rand() < 0.5) {
      const gapS = Math.round((rand() * 140 - 50) * 10) / 10;
      recap.ghost = { won: gapS > 0, gapS, complete: true };
    }
    const group = rand() < 0.2;
    if (group) {
      const names = FRIENDS.filter(() => rand() < 0.45);
      recap.company = {
        riders: Math.max(1, names.length + (rand() < 0.3 ? 1 : 0)),
        ...(names.length ? { names } : {}),
      };
      if (rand() < 0.55) {
        const items: Record<string, number> = {};
        for (let i = 0; i < 2 + Math.floor(rand() * 4); i++) {
          const item = ITEMS[Math.floor(rand() * ITEMS.length)]!;
          items[item] = (items[item] ?? 0) + 1;
        }
        recap.rumble = {
          feedBags: 3 + Math.floor(rand() * 6),
          used: Object.values(items).reduce((a, b) => a + b, 0),
          hitsGiven: Math.floor(rand() * 5),
          hitsTaken: Math.floor(rand() * 4),
          items,
        };
      }
    } else if (rand() < 0.25) {
      recap.powerUps = { picked: 2 + Math.floor(rand() * 4), used: 1 + Math.floor(rand() * 3) };
    }
    if (rand() < 0.3) {
      const names = FRIENDS.filter(() => rand() < 0.35);
      recap.cheers = {
        named: names.length + Math.floor(rand() * 3),
        anonymous: Math.floor(rand() * 4),
        ...(names.length ? { names } : {}),
      };
      if (recap.cheers.named + recap.cheers.anonymous === 0) delete recap.cheers;
    }
    if (route && rand() < 0.15) recap.chalk = { passed: 1 + Math.floor(rand() * 3) };
    // From the day alone, so that the rest of the made-up year stays as it is.
    if (!recap.workout && seen % 3 !== 0) {
      const kinds: Record<string, number> = {};
      for (let i = 0; i < 1 + (seen % 5); i++) {
        const kind = EVENTS[(seen * (i + 2) + i * i) % EVENTS.length]!;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      const made = Object.values(kinds).reduce((a, b) => a + b, 0);
      recap.events = {
        seen: made + (seen % 4),
        made,
        bestStreak: Math.max(1, made - (seen % 2)),
        kinds,
      };
    }
    if (!recap.workout && seen % 4 === 1) {
      const groups = 1 + (seen % 2);
      const timeS = groups * (240 + (seen % 7) * 60);
      recap.drafting = {
        timeS,
        distanceM: timeS * 9,
        groups,
        ...(seen % 3 !== 0 ? { pulls: 1 } : {}),
        longestS: Math.round(timeS / groups) + 20,
      };
    }
    const hasHr = rand() < 0.8;
    const zonesS = [0.12, 0.38, 0.22, 0.14, 0.08, 0.04, 0.02].map((f) =>
      Math.round(f * movingS * (0.8 + rand() * 0.4)),
    );
    out.push({
      dv: DIGEST_VERSION,
      id: `${DEMO_PREFIX}${day}-${hour}`,
      startedAt,
      utcOffsetMin,
      day: dayKey(startedAt, utcOffsetMin),
      weekday: weekdayOfDay(dayKey(startedAt, utcOffsetMin)),
      hour: localHour(startedAt, utcOffsetMin),
      movingS,
      distanceM,
      climbM,
      workKj,
      kcal: Math.round(workKj * 0.996),
      fatG: Math.round((workKj * 0.996 * 0.32) / 9.4),
      carbG: Math.round((workKj * 0.996 * 0.68) / 4.1),
      avgPowerW,
      npW,
      best,
      hr: hasHr ? { avg: 128 + Math.floor(rand() * 22), max: 160 + Math.floor(rand() * 24) } : null,
      zonesS,
      ftpW: ftp,
      route: route
        ? {
            id: route.id,
            name: route.name,
            lengthM: route.lengthM,
            fullTimeS: fullRoute ? Math.round(route.lengthM / speed) : null,
            windKey: rand() < 0.12 ? `${fromYear}-06-14T09:00` : null,
          }
        : null,
      recap,
    });
  }
  return out;
}

export function isDemoId(id: string): boolean {
  return id.startsWith(DEMO_PREFIX);
}
