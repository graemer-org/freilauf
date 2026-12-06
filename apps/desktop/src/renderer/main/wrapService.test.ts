import { describe, expect, it } from 'vitest';
import type { RecordedRide } from '@freilauf/session';
import type { RideListItem } from '../../shared/contract';
import { WrapService } from './wrapService';

const NOW = Date.UTC(2026, 11, 6, 12);

function ride(id: string, startedAt: number): RecordedRide {
  return {
    id,
    name: 'Free ride',
    startedAt,
    riderMassKg: 75,
    samples: Array.from({ length: 120 }, (_, i) => ({
      timestamp: startedAt + i * 1000,
      elapsedS: i + 1,
      powerW: 200,
      cadenceRpm: 90,
      heartRateBpm: null,
      speedMps: 9,
      distanceM: (i + 1) * 9,
      gradePercent: 1,
      gear: 12,
    })),
  };
}

function setup() {
  const rides = new Map<string, RecordedRide>();
  const add = (id: string, startedAt: number) => rides.set(id, ride(id, startedAt));
  add('a', Date.UTC(2026, 2, 1, 17));
  add('b', Date.UTC(2026, 5, 3, 7));
  add('c', Date.UTC(2025, 6, 3, 7));
  const loads: string[] = [];
  let lists = 0;
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
  const saved: [string, number][] = [];
  const deps = {
    rides: {
      list: async (): Promise<RideListItem[]> => {
        lists++;
        return [...rides.values()].map((r) => ({
          id: r.id,
          name: r.name,
          startedAt: r.startedAt,
          durationS: r.samples.length,
          distanceM: r.samples.at(-1)!.distanceM,
          avgPowerW: 200,
          finished: true,
        }));
      },
      load: async (id: string) => {
        loads.push(id);
        return rides.get(id) ?? null;
      },
    },
    routeName: () => undefined,
    rider: () => null,
    saveImage: async (name: string, bytes: Uint8Array) => {
      saved.push([name, bytes.length]);
      return `/pictures/${name}`;
    },
    storage,
    now: () => NOW,
    utcOffsetMin: () => 60,
  };
  return { rides, add, loads, lists: () => lists, storage, deps, saved };
}

const Y2026 = { kind: 'year', year: 2026 } as const;

describe('WrapService', () => {
  it('computes from the rides of the period and caches the result until the ride list changes', async () => {
    const s = setup();
    const svc = new WrapService(s.deps);
    const first = await svc.compute(Y2026);
    expect(first.rides).toBe(2);
    expect(s.loads.sort()).toEqual(['a', 'b', 'c']);

    // A new service (as after a restart): the stored result, no ride read.
    s.loads.length = 0;
    const again = await new WrapService(s.deps).compute(Y2026);
    expect(again).toEqual(first);
    expect(s.loads).toEqual([]);

    // A new ride: computed again; only the new ride is read (digests stay in memory).
    s.add('d', Date.UTC(2026, 10, 1, 18));
    const more = await svc.compute(Y2026);
    expect(more.rides).toBe(3);
    expect(s.loads).toEqual(['d']);

    // A deleted ride: computed again, nothing read.
    s.rides.delete('a');
    s.loads.length = 0;
    expect((await svc.compute(Y2026)).rides).toBe(2);
    expect(s.loads).toEqual([]);
  });

  it('a chalk message written changes the result', async () => {
    const s = setup();
    const svc = new WrapService(s.deps);
    expect((await svc.compute(Y2026)).chalk).toBeNull();
    svc.countChalkWritten();
    expect((await svc.compute(Y2026)).chalk?.written).toBe(1);
  });

  it('a past period never reads later rides', async () => {
    const s = setup();
    await new WrapService(s.deps).compute({ kind: 'year', year: 2025 });
    expect(s.loads).toEqual(['c']);
  });

  it('the demo history: never reads, lists or stores rides', async () => {
    const s = setup();
    const svc = new WrapService(s.deps);
    const demo = await svc.compute(Y2026, { demo: true });
    expect(demo.rides).toBeGreaterThan(50);
    expect(s.loads).toEqual([]);
    expect(s.lists()).toBe(0);
    expect(s.storage.getItem('freilauf.wrap.results.v1')).toBeNull();
    expect(svc.demoPeriods().years[0]!.key).toBe('2026');
  });

  it('the season card and its dismissal; show my name; save image', async () => {
    const s = setup();
    const svc = new WrapService(s.deps);
    const list = await s.deps.rides.list();
    expect(svc.seasonCard(list)).toEqual({ year: 2026, title: 'Your 2026 Wrap is ready' });
    expect(svc.seasonCard([], true)?.year).toBe(2026);
    svc.dismissSeason(2026);
    expect(svc.seasonCard(list)).toBeNull();
    expect(new WrapService(s.deps).seasonCard(list)).toBeNull();
    expect(svc.memory().showName).toBe(false);
    svc.setShowName(true);
    expect(svc.memory().showName).toBe(true);
    expect(await svc.saveImage('x.png', new Uint8Array(8))).toBe('/pictures/x.png');
    expect(svc.periods(list).years.map((o) => o.key)).toEqual(['2026', '2025']);
    expect(svc.today()).toBe('2026-12-06');
  });
});
