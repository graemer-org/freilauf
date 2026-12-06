import { describe, expect, it } from 'vitest';
import type { RecordedRide } from '@freilauf/session';
import { demoHistory } from './demo';
import type { WrapListItem } from './loader';
import {
  RESULT_CACHE_KEY,
  RESULT_CACHE_SIZE,
  WrapCancelled,
  WrapLoader,
  WrapResultCache,
  resultKey,
  rideListFingerprint,
} from './loader';
import { computeWrap } from './stats';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 17);

function item(i: number, over: Partial<WrapListItem> = {}): WrapListItem {
  return {
    id: `r${i}`,
    startedAt: T0 + i * DAY,
    durationS: 1800,
    distanceM: 15_000,
    finished: true,
    ...over,
  };
}

function ride(id: string, startedAt: number): RecordedRide {
  return {
    id,
    name: 'Free ride',
    startedAt,
    riderMassKg: 75,
    samples: Array.from({ length: 60 }, (_, i) => ({
      timestamp: startedAt + i * 1000,
      elapsedS: i + 1,
      powerW: 180,
      cadenceRpm: 85,
      heartRateBpm: null,
      speedMps: 9,
      distanceM: (i + 1) * 9,
      gradePercent: 0,
      gear: 10,
    })),
  };
}

function fakeStore(items: WrapListItem[]) {
  const loads: string[] = [];
  return {
    loads,
    load: async (id: string) => {
      loads.push(id);
      if (id === 'broken') throw new Error('unreadable');
      const it = items.find((x) => x.id === id);
      return it ? ride(id, it.startedAt) : null;
    },
  };
}

const deps = (store: ReturnType<typeof fakeStore>) => ({
  load: store.load,
  context: () => ({ utcOffsetMin: () => 60 }),
  yieldToUi: async () => {},
  batch: 2,
});

describe('rideListFingerprint', () => {
  const list = [item(1), item(2), item(3)];
  it('is stable and ignores order and unfinished autosaves', () => {
    const fp = rideListFingerprint(list);
    expect(rideListFingerprint([...list].reverse())).toBe(fp);
    expect(rideListFingerprint([...list, item(9, { finished: false })])).toBe(fp);
    expect(fp.startsWith('3-')).toBe(true);
  });
  it('changes when a ride is added, removed or changed', () => {
    const fp = rideListFingerprint(list);
    expect(rideListFingerprint([...list, item(4)])).not.toBe(fp);
    expect(rideListFingerprint(list.slice(1))).not.toBe(fp);
    expect(rideListFingerprint([item(1), item(2), item(3, { distanceM: 16_000 })])).not.toBe(fp);
  });
});

describe('WrapLoader', () => {
  it('reads each ride once, with progress; skips unfinished, unreadable and later rides', async () => {
    const items = [
      item(1),
      item(2),
      item(3),
      item(4, { finished: false }),
      item(5, { id: 'broken' }),
      item(40),
    ];
    const store = fakeStore(items);
    const loader = new WrapLoader(deps(store));
    const progress: [number, number][] = [];
    const got = await loader.digests(items, {
      untilMs: T0 + 30 * DAY,
      onProgress: (d, t) => progress.push([d, t]),
    });
    expect(got.map((g) => g.id)).toEqual(['r1', 'r2', 'r3']);
    expect(store.loads.sort()).toEqual(['broken', 'r1', 'r2', 'r3']);
    expect(progress).toEqual([
      [0, 4],
      [2, 4],
      [4, 4],
    ]);

    // Again: nothing is read; a new ride is read alone; a changed ride is read again.
    store.loads.length = 0;
    await loader.digests(items, { untilMs: T0 + 30 * DAY });
    expect(store.loads).toEqual([]);
    const more = [...items, item(6)];
    more[0] = item(1, { durationS: 1900 });
    items.push(item(6)); // now in the store
    store.loads.length = 0;
    const again = await loader.digests(more, { untilMs: T0 + 30 * DAY });
    expect(store.loads.sort()).toEqual(['r1', 'r6']);
    expect(again.map((g) => g.id)).toEqual(['r1', 'r2', 'r3', 'r6']);
  });

  it('forgets deleted rides', async () => {
    const items = [item(1), item(2)];
    const loader = new WrapLoader(deps(fakeStore(items)));
    await loader.digests(items);
    expect(loader.cached).toBe(2);
    await loader.digests([item(2)]);
    expect(loader.cached).toBe(1);
  });

  it('can be cancelled', async () => {
    const items = Array.from({ length: 10 }, (_, i) => item(i));
    const controller = new AbortController();
    const loader = new WrapLoader({
      ...deps(fakeStore(items)),
      yieldToUi: async () => controller.abort(),
    });
    await expect(loader.digests(items, { signal: controller.signal })).rejects.toBeInstanceOf(
      WrapCancelled,
    );
    expect(loader.cached).toBe(2); // what was read is kept for the next try
  });
});

describe('WrapResultCache', () => {
  const stats = computeWrap(
    demoHistory(2025, Date.UTC(2026, 11, 6)),
    { kind: 'year', year: 2026 },
    '2026-12-06',
  );

  it('keeps results by key, the newest few, and survives a JSON round trip', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
    const cache = new WrapResultCache(storage);
    const key = (n: number) =>
      resultKey({ kind: 'year', year: 2026 }, `fp${n}`, '2026-12-06', 'c0');
    cache.put(key(0), stats);
    expect(cache.get(key(0))).toEqual(stats);
    expect(cache.get(key(1))).toBeNull();
    for (let n = 1; n <= RESULT_CACHE_SIZE; n++) cache.put(key(n), stats);
    expect(cache.get(key(0))).toBeNull(); // the oldest went
    expect(cache.get(key(RESULT_CACHE_SIZE))).not.toBeNull();
    expect(JSON.parse(map.get(RESULT_CACHE_KEY)!)).toHaveLength(RESULT_CACHE_SIZE);
  });

  it('a damaged, full or missing storage never throws', () => {
    const cache = new WrapResultCache({
      getItem: () => '{not json',
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(cache.get('x')).toBeNull();
    expect(() => cache.put('x', stats)).not.toThrow();
    const none = new WrapResultCache(null);
    none.put('x', stats);
    expect(none.get('x')).toBeNull();
  });

  it('the key changes with the period, the rides, the day and the chalk count', () => {
    const base = resultKey({ kind: 'year', year: 2026 }, 'fp', '2026-12-06', 'c0');
    expect(resultKey({ kind: 'month', year: 2026, month: 3 }, 'fp', '2026-12-06', 'c0')).not.toBe(
      base,
    );
    expect(resultKey({ kind: 'year', year: 2026 }, 'fp2', '2026-12-06', 'c0')).not.toBe(base);
    expect(resultKey({ kind: 'year', year: 2026 }, 'fp', '2026-12-07', 'c0')).not.toBe(base);
    expect(resultKey({ kind: 'year', year: 2026 }, 'fp', '2026-12-06', 'c1')).not.toBe(base);
  });
});
