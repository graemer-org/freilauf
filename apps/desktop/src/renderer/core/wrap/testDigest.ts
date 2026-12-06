/** Test helper: a ride digest with sensible defaults (tests only). */
import { dayKey } from '@freilauf/community';
import type { RideDigest } from './digest';
import { DIGEST_VERSION, localHour, weekdayOfDay } from './digest';

let n = 0;

/**
 * A digest for a ride starting at `local` (`2026-03-14T18:30`, local time at `offset`), with
 * any fields overridden.
 */
export function testDigest(local: string, over: Partial<RideDigest> = {}, offset = 60): RideDigest {
  const [d, t = '18:00'] = local.split('T');
  const [y, m, dd] = d!.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  const startedAt = Date.UTC(y!, m! - 1, dd!, hh!, mm!) - offset * 60_000;
  const day = dayKey(startedAt, offset);
  return {
    dv: DIGEST_VERSION,
    id: over.id ?? `ride-${++n}`,
    startedAt,
    utcOffsetMin: offset,
    day,
    weekday: weekdayOfDay(day),
    hour: localHour(startedAt, offset),
    movingS: 3600,
    distanceM: 30_000,
    climbM: 200,
    workKj: 600,
    kcal: 598,
    fatG: 20,
    carbG: 100,
    avgPowerW: 170,
    npW: 180,
    best: { p5s: 600, p1m: 350, p5m: 260, p20m: 220 },
    hr: null,
    zonesS: null,
    ftpW: null,
    route: null,
    recap: null,
    ...over,
  };
}
