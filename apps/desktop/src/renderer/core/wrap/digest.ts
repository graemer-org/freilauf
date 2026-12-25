/**
 * One ride boiled down to what Freilauf Wrap needs (docs/wrap.md): a few hundred bytes instead
 * of thousands of samples, so a year of rides is read once and then kept. Pure.
 */
import type { BestEfforts } from '@freilauf/community';
import { dayKey, rideFacts } from '@freilauf/community';
import type { RecordedRide, RideRecap } from '@freilauf/session';
import { rideEnergy, rideRouteInfo } from '@freilauf/session';
import { zoneOf } from '@freilauf/workouts';
import { readRecap } from './recap';

/** Bump when the digest's meaning changes: cached digests of an older version are recomputed. */
export const DIGEST_VERSION = 1;

export interface RideDigest {
  dv: number;
  id: string;
  /** Unix epoch ms. */
  startedAt: number;
  /** UTC offset (minutes east) of the ride's local time. */
  utcOffsetMin: number;
  /** Local calendar day of the start, `2026-03-14`. */
  day: string;
  /** Local weekday (0 = Monday … 6 = Sunday) and hour (0–23) of the start. */
  weekday: number;
  hour: number;
  movingS: number;
  distanceM: number;
  climbM: number;
  workKj: number;
  /** Estimated kcal (docs/energy.md); null without power or heart rate. */
  kcal: number | null;
  /** Grams of fat and carbohydrate; null without power or FTP. */
  fatG: number | null;
  carbG: number | null;
  avgPowerW: number;
  npW: number;
  best: BestEfforts;
  /** Heart rate of the ride; null when it has none. */
  hr: { avg: number; max: number } | null;
  /** Seconds in power zones 1–7 (by the ride's FTP); null without an FTP. */
  zonesS: number[] | null;
  ftpW: number | null;
  route: {
    id: string;
    name: string | null;
    /** Length of one pass of the route (m). */
    lengthM: number;
    /** Time for the whole route in one go; null when not ridden in full. */
    fullTimeS: number | null;
    /** Conditions key of the wind it was ridden with; null without wind. */
    windKey: string | null;
    /** Ridden with drafting: its time is compared only with others of its kind. */
    drafted?: true;
  } | null;
  recap: RideRecap | null;
}

export interface DigestContext {
  /** UTC offset (minutes east) at a time, for rides that did not store theirs. */
  utcOffsetMin: (ms: number) => number;
  /** A route's name by its base id (the route library), when the ride did not store it. */
  routeName?: (routeId: string) => string | undefined;
  /** The rider's age and sex for the energy estimate (as in the summary). */
  rider?: { ageYears?: number | null; sex?: string | null; ftpW?: number | null } | null;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Weekday (0 = Monday) of a `YYYY-MM-DD` day. */
export function weekdayOfDay(day: string): number {
  const ms = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8)));
  return (new Date(ms).getUTCDay() + 6) % 7;
}

/** Local hour (0–23) of `ms` at `offsetMin`. */
export function localHour(ms: number, offsetMin: number): number {
  const local = ms + offsetMin * 60_000;
  return Math.floor((((local % 86_400_000) + 86_400_000) % 86_400_000) / 3_600_000);
}

/** The digest of a stored ride; null when it carries nothing to count (no start time). */
export function digestRide(ride: RecordedRide, ctx: DigestContext): RideDigest | null {
  if (!fin(ride.startedAt)) return null;
  const recap = readRecap((ride as { recap?: unknown }).recap);
  const offset = fin(recap?.utcOffsetMin)
    ? recap.utcOffsetMin
    : Math.max(-840, Math.min(840, Math.round(ctx.utcOffsetMin(ride.startedAt))));
  const facts = rideFacts({
    // rideFacts limits ids to 64 characters; the id plays no part in what it computes.
    rideId: 'wrap',
    startedAt: ride.startedAt,
    samples: ride.samples,
    ftpW: fin(ride.ftpW) ? ride.ftpW : (ctx.rider?.ftpW ?? 0),
    utcOffsetMin: offset,
  });
  if (!facts) return null;
  const energy = rideEnergy(ride, ctx.rider ?? {});
  let hrSum = 0;
  let hrN = 0;
  let hrMax = 0;
  const ftp = facts.ftpW;
  const zones = ftp ? [0, 0, 0, 0, 0, 0, 0] : null;
  let prev: number | null = null;
  for (const s of ride.samples) {
    if (fin(s.heartRateBpm) && s.heartRateBpm > 20 && s.heartRateBpm < 250) {
      hrSum += s.heartRateBpm;
      hrN++;
      if (s.heartRateBpm > hrMax) hrMax = s.heartRateBpm;
    }
    if (zones && ftp) {
      const e = fin(s.elapsedS) ? s.elapsedS : null;
      const dt = e !== null && prev !== null ? Math.min(5, Math.max(0, e - prev)) : 1;
      if (e !== null) prev = e;
      const p = fin(s.powerW) ? Math.max(0, s.powerW) : 0;
      if (p > 0) zones[zoneOf(p / ftp) - 1]! += dt;
    }
  }
  const info = rideRouteInfo(ride);
  const routeName = info ? (recap?.routeName ?? ctx.routeName?.(info.id) ?? null) : null;
  const day = dayKey(ride.startedAt, offset);
  return {
    dv: DIGEST_VERSION,
    id: ride.id,
    startedAt: ride.startedAt,
    utcOffsetMin: offset,
    day,
    weekday: weekdayOfDay(day),
    hour: localHour(ride.startedAt, offset),
    movingS: facts.movingS,
    distanceM: facts.distanceM,
    climbM: facts.elevationGainM,
    workKj: facts.energyKj,
    kcal: energy.kcal === null ? null : Math.round(energy.kcal),
    fatG: energy.fatG === null ? null : Math.round(energy.fatG),
    carbG: energy.carbG === null ? null : Math.round(energy.carbG),
    avgPowerW: facts.avgPowerW,
    npW: facts.normalizedPowerW,
    best: { ...facts.best },
    hr: hrN > 0 ? { avg: Math.round(hrSum / hrN), max: Math.round(hrMax) } : null,
    zonesS: zones && zones.some((z) => z > 0) ? zones.map((z) => Math.round(z)) : null,
    // Only the FTP the ride stored counts for the progression (older rides have none).
    ftpW: fin(ride.ftpW) && ride.ftpW > 0 ? Math.round(ride.ftpW) : null,
    route: info
      ? {
          id: info.id,
          name: routeName,
          lengthM: fin(ride.route?.lengthM) ? Math.round(ride.route.lengthM) : 0,
          fullTimeS: fin(info.fullTimeS) ? Math.round(info.fullTimeS) : null,
          windKey: info.weather?.key ?? null,
          ...(info.drafting ? { drafted: true } : {}),
        }
      : null,
    recap,
  };
}

/** A digest read back from a cache: the right version and shape, or null. */
export function isDigest(v: unknown): v is RideDigest {
  if (!v || typeof v !== 'object') return false;
  const d = v as Partial<RideDigest>;
  return (
    d.dv === DIGEST_VERSION &&
    typeof d.id === 'string' &&
    fin(d.startedAt) &&
    typeof d.day === 'string' &&
    fin(d.movingS) &&
    fin(d.distanceM) &&
    typeof d.best === 'object' &&
    d.best !== null
  );
}
