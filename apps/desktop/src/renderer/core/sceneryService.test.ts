import { buildRoute, type RouteTrack, unproject } from '@freilauf/routes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreilaufApi, OverpassReply } from '../../shared/contract';
import {
  SCENERY_JOBS_KEY,
  SceneryService,
  type SceneryServiceDeps,
  type SceneryStatus,
} from './sceneryService';

/** `km` straight north: one section per 3 km. */
const road = (lon0: number, km = 1) =>
  buildRoute({
    name: `Road ${lon0}`,
    points: Array.from({ length: km * 100 + 1 }, (_, i) => ({
      ...unproject({ lat0: 47, lon0 }, 0, i * 10),
      ele: 0,
    })),
    hasElevation: true,
  });

/** Only the first layer: how the queue behaves does not depend on what it asks for. */
const ONE = ['surroundings'] as const;

const EMPTY = '{"elements":[]}';
const ok = (text = EMPTY): OverpassReply => ({ status: 200, text, retryAfterS: null });
const status = (n: number, retryAfterS: number | null = null): OverpassReply => ({
  status: n,
  text: '',
  retryAfterS,
});

type Reply = (query: string, server: number, n: number) => Promise<OverpassReply> | OverpassReply;

/** What survives a restart: files, parts, the queue. */
function disk() {
  const kv = new Map<string, string>();
  return {
    files: new Map<string, string>(),
    parts: new Map<string, { savedAt: number; text: string }>(),
    storage: {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    },
  };
}

function setup(
  routes: RouteTrack[],
  reply: Reply,
  on = disk(),
  over: Partial<SceneryServiceDeps> = {},
) {
  const seen = { inFlight: 0, max: 0, at: [] as number[], servers: [] as number[] };
  const cancelled: string[] = [];
  const notices: string[] = [];
  const history: Record<string, SceneryStatus>[] = [];
  const partsOf = (id: string) => [...on.parts].filter(([k]) => k.startsWith(`${id}/`));
  let statusPage = '';
  const api: FreilaufApi['scenery'] = {
    overpass: async (_id, q, server) => {
      seen.max = Math.max(seen.max, ++seen.inFlight);
      seen.at.push(Date.now());
      seen.servers.push(server);
      try {
        return await reply(q, server, seen.at.length);
      } finally {
        seen.inFlight--;
      }
    },
    overpassStatus: async () => statusPage,
    cancelOverpass: (id) => void cancelled.push(id),
    load: async (id) => on.files.get(id) ?? null,
    save: async (id, t) => void on.files.set(id, t),
    remove: async (id) => void on.files.delete(id),
    list: async () => [...on.files].map(([routeId, t]) => ({ routeId, bytes: t.length })),
    listParts: async (id) =>
      partsOf(id).map(([k, p]) => ({ key: k.slice(id.length + 1), savedAt: p.savedAt })),
    loadPart: async (id, key) => on.parts.get(`${id}/${key}`)?.text ?? null,
    savePart: async (id, key, text) =>
      void on.parts.set(`${id}/${key}`, { savedAt: Date.now(), text }),
    removeParts: async (id) => partsOf(id).forEach(([k]) => on.parts.delete(k)),
  };
  const service = new SceneryService({
    api,
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    storage: on.storage,
    track: (id) => routes.find((r) => r.id === id) ?? null,
    servers: () => ['https://a.example/api/interpreter'],
    onStatus: (s) => history.push(s),
    onNotice: (_k, m) => void notices.push(m),
    ...over,
  });
  return {
    service,
    on,
    seen,
    cancelled,
    notices,
    history,
    partsOf,
    setStatusPage: (s: string) => void (statusPage = s),
    job: (r: RouteTrack) => service.status(r.id).job,
  };
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const MIN = 60_000;

describe('SceneryService: the background import queue', () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 10, 26) }));
  afterEach(() => vi.useRealTimers());

  it('works through several routes with one request at a time, spaced', async () => {
    const [a, b] = [road(9, 7), road(10, 7)];
    const t = setup([a, b], () => new Promise((r) => setTimeout(() => r(ok()), 400)));
    await t.service.init();
    t.service.load(a, null, ONE);
    t.service.load(b, null, ONE);
    t.service.load(a, null, ONE); // already queued: ignored
    await run(100);
    expect(t.job(a)).toMatchObject({ phase: 'loading', done: 0, total: 3 });
    expect(t.job(b)).toMatchObject({ phase: 'queued' });
    await run(20_000);
    expect(t.seen.max).toBe(1);
    expect(t.seen.at).toHaveLength(6);
    for (let i = 1; i < 6; i++)
      expect(t.seen.at[i]! - t.seen.at[i - 1]!).toBeGreaterThanOrEqual(1400);
    expect([...t.on.files.keys()].sort()).toEqual([a.id, b.id].sort());
    expect(t.service.status(a.id)).toMatchObject({
      job: null,
      stored: { summary: { missingM: 0 } },
    });
    expect(t.notices).toHaveLength(2);
    expect(t.on.parts.size).toBe(0); // not needed any more
    expect(t.on.storage.getItem(SCENERY_JOBS_KEY)).toBe('[]');
    expect((await t.service.model(a.id))?.routeId).toBe(a.id);
  });

  it('goes on after a restart with a route whose track has to be loaded first', async () => {
    const a = road(9, 7);
    const on = disk();
    const first = setup([a], () => new Promise(() => undefined), on);
    await first.service.init();
    first.service.load(a, null, ONE);
    first.service.dispose();
    const there: RouteTrack[] = [];
    const again = setup(there, () => ok(), on, {
      prepareTrack: async () => void there.push(a),
    });
    await again.service.init();
    await run(20_000);
    expect(again.service.status(a.id)).toMatchObject({
      job: null,
      stored: { summary: { missingM: 0 } },
    });
  });

  it('never gives up on a busy server: waits longer each time, then finishes', async () => {
    const a = road(9);
    let free = false;
    const t = setup([a], () => (free ? ok() : status(504)));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(1000);
    expect(t.job(a)).toMatchObject({ phase: 'waiting', reason: 'HTTP 504' });
    expect(t.job(a)!.retryAt! - Date.now()).toBe(4000); // 5 s, one of them gone
    await run(24 * 60 * MIN);
    const n = t.seen.at.length;
    expect(n).toBeGreaterThan(100); // a day of trying
    const gaps = t.seen.at.slice(1).map((x, i) => x - t.seen.at[i]!);
    expect(gaps.slice(0, 4)).toEqual([5000, 10_000, 20_000, 40_000]);
    expect(Math.max(...gaps)).toBe(10 * MIN);
    expect(t.job(a)!.phase).toBe('waiting');
    expect(t.notices).toEqual([]);
    free = true;
    await run(10 * MIN);
    expect(t.job(a)).toBeNull();
    expect(t.on.files.has(a.id)).toBe(true);
  });

  it('honours Retry-After, and the status page when a 429 does not say', async () => {
    const a = road(9);
    const t = setup([a], (_q, _s, n) => (n === 1 ? status(429, 90) : n === 2 ? status(429) : ok()));
    t.setStatusPage('Slot available after: 2026-11-26T00:05:00Z, in 200 seconds.\n');
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(10 * MIN);
    expect(t.seen.at.slice(1).map((x, i) => x - t.seen.at[i]!)).toEqual([90_000, 200_000]);
    expect(t.job(a)).toBeNull();
  });

  it('asks the next server while the first is busy, and stays with the one that answers', async () => {
    const a = road(9, 10);
    const t = setup([a], (_q, server) => (server === 0 ? status(504) : ok()), disk(), {
      servers: () => ['https://a.example/api', 'https://b.example/api'],
    });
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(1500);
    expect(t.history.some((h) => h[a.id]?.job?.server === 'b.example')).toBe(true);
    await run(20_000);
    expect(t.seen.servers).toEqual([0, 1, 1, 1, 1]);
    expect(t.job(a)).toBeNull();
  });

  it('halves a section the server finds too heavy', async () => {
    const a = road(9, 2);
    const heavy = JSON.stringify({ elements: [], remark: 'runtime error: Query timed out in q' });
    const t = setup([a], (_q, _s, n) => ok(n === 1 ? heavy : EMPTY));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(1500);
    expect(t.job(a)!.total).toBe(2);
    await run(10_000);
    expect(t.seen.at).toHaveLength(3);
    expect(t.job(a)).toBeNull();
  });

  it('goes on after a restart by itself, without asking for stored sections again', async () => {
    const a = road(9, 10);
    const on = disk();
    const t = setup([a], (_q, _s, n) => (n <= 2 ? ok() : new Promise(() => undefined)), on);
    await t.service.init();
    t.service.load(a, { junctions: false, townSigns: true }, ONE);
    await run(5000);
    expect(t.job(a)).toMatchObject({ phase: 'loading', done: 2, total: 4 });
    // Usable with what is there.
    const partial = t.service.status(a.id).stored!.summary!;
    expect(partial.missingM).toBeGreaterThan(3000);
    expect(partial.missingM).toBeLessThan(a.totalDistanceM);
    t.service.dispose();
    await run(10);
    expect(t.cancelled).toHaveLength(1);

    const queries: string[] = [];
    const again = setup(
      [a],
      (q) => {
        queries.push(q);
        return ok();
      },
      on,
    );
    await again.service.init();
    await run(10_000);
    expect(queries).toHaveLength(2);
    expect(queries[0]).not.toContain('traffic_signals'); // the same choice as before
    expect(again.job(a)).toBeNull();
    expect(again.service.status(a.id).stored!.summary).toMatchObject({
      missingM: 0,
      junctions: null,
    });
    // The route is gone: so is its job.
    on.storage.setItem(
      SCENERY_JOBS_KEY,
      JSON.stringify([{ routeId: 'route-gone', layer: 'surroundings' }, { layer: 'x' }, null]),
    );
    const third = setup([a], () => ok(), on);
    await third.service.init();
    await run(1000);
    expect(third.seen.at).toHaveLength(0);
  });

  it('pauses (kept across a restart), resumes, and lets the next import go first', async () => {
    const [a, b] = [road(9, 10), road(10)];
    const t = setup([a, b], () => ok());
    await t.service.init();
    t.service.load(a, null, ONE);
    t.service.load(b, null, ONE);
    await run(1100);
    t.service.pause(a.id);
    await run(5000);
    expect(t.job(a)).toMatchObject({ phase: 'paused', done: 2 });
    expect(t.job(b)).toBeNull(); // done meanwhile
    const n = t.seen.at.length;
    t.service.dispose();
    const again = setup([a, b], () => ok(), t.on);
    await again.service.init();
    await run(5000);
    expect(again.job(a)!.phase).toBe('paused');
    expect(again.seen.at).toHaveLength(0);
    again.service.resume(a.id);
    await run(10_000);
    expect(again.job(a)).toBeNull();
    expect(n + again.seen.at.length).toBe(5);
  });

  it('cancels at once; what has arrived stays, the rest can be loaded later', async () => {
    const a = road(9, 10);
    const t = setup([a], (_q, _s, n) => (n === 2 ? new Promise(() => undefined) : ok()));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(3000);
    t.service.cancel(a.id);
    expect(t.job(a)).toBeNull();
    await run(10);
    expect(t.cancelled).toHaveLength(1);
    expect(t.service.status(a.id).stored!.summary!.missingM).toBeGreaterThan(0);
    await run(MIN);
    expect(t.seen.at).toHaveLength(2);
    t.service.load(a, null, ONE);
    await run(20_000);
    expect(t.seen.at).toHaveLength(5); // three more sections of four
    expect(t.service.status(a.id).stored!.summary!.missingM).toBe(0);
  });

  it('cancelled before anything arrived leaves nothing', async () => {
    const a = road(9);
    const t = setup([a], () => new Promise(() => undefined));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(100);
    t.service.cancel(a.id);
    await run(100);
    expect(t.service.status(a.id)).toEqual({ stored: null, job: null });
    expect(t.on.files.size + t.on.parts.size).toBe(0);
  });

  it('stops on a real error, says so once, and tries again when told to', async () => {
    const [a, b] = [road(9), road(10)];
    let bad = true;
    const t = setup([a, b], () => (bad ? status(400) : ok()));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(100);
    expect(t.job(a)).toMatchObject({ phase: 'failed' });
    expect(t.notices).toEqual([
      'Surroundings of “Road 9” stopped loading: a.example did not accept the query (HTTP 400).',
    ]);
    await run(60 * MIN);
    expect(t.seen.at).toHaveLength(1);
    bad = false;
    t.service.load(b, null, ONE); // the next one still gets its chance
    await run(5000);
    expect(t.job(b)).toBeNull();
    t.service.resume(a.id);
    await run(5000);
    expect(t.job(a)).toBeNull();
  });

  it('rests while a ride is on: the request is dropped, nothing is built, then it goes on', async () => {
    const a = road(9, 10);
    let hang = false;
    const t = setup([a], () => (hang ? new Promise(() => undefined) : ok()));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(100);
    hang = true;
    await run(2000);
    const rev = t.service.status(a.id).stored!.rev;
    t.service.setHeld(true);
    expect(t.job(a)).toMatchObject({ phase: 'held', done: 1, total: 4 });
    await run(10);
    expect(t.cancelled).toHaveLength(1);
    const n = t.seen.at.length;
    await run(60 * MIN);
    expect(t.seen.at).toHaveLength(n);
    expect(t.service.status(a.id).stored!.rev).toBe(rev);
    hang = false;
    t.service.setHeld(false);
    await run(20_000);
    expect(t.job(a)).toBeNull();
    expect(t.seen.at).toHaveLength(n + 3);
  });

  it('keeps complete surroundings in use until a new import is complete', async () => {
    const a = road(9, 10);
    const t = setup([a], (_q, _s, n) => (n > 6 ? new Promise(() => undefined) : ok()));
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(20_000);
    const { rev } = t.service.status(a.id).stored!;
    t.service.load(a, null, ONE); // "Load again"
    await run(20_000);
    expect(t.job(a)).toMatchObject({ done: 2, total: 4 });
    expect(t.service.status(a.id).stored).toMatchObject({ rev, summary: { missingM: 0 } });
    t.service.cancel(a.id);
    await run(10);
    expect(t.on.parts.size).toBe(0);
    await t.service.remove(a.id);
    expect(t.service.status(a.id)).toEqual({ stored: null, job: null });
    expect(t.on.files.size).toBe(0);
  });

  it('asks a newly configured server right away', async () => {
    const a = road(9);
    let url = 'https://a.example/api';
    const t = setup([a], () => (url.includes('a.') ? status(504, 3000) : ok()), disk(), {
      servers: () => [url],
    });
    await t.service.init();
    t.service.load(a, null, ONE);
    await run(5000);
    expect(t.job(a)!.phase).toBe('waiting');
    url = 'https://mine.example/api';
    t.service.serversChanged();
    await run(100);
    expect(t.job(a)).toBeNull();
  });

  /** What a query is about. */
  const about = (q: string): string =>
    q.includes('"building"')
      ? 'surroundings'
      : q.includes('"tree_row"')
        ? 'nature'
        : q.includes('place_of_worship')
          ? 'sights'
          : 'street';

  it('loads the details after the surroundings, which can be used before', async () => {
    const a = road(9);
    const asked: string[] = [];
    const t = setup([a], (q) => {
      asked.push(about(q));
      return new Promise((r) => setTimeout(() => r(ok()), 400));
    });
    await t.service.init();
    t.service.load(a);
    await run(100);
    expect(t.job(a)).toMatchObject({ done: 0, total: 4 });
    await run(1500);
    expect(asked).toEqual(['surroundings', 'nature']);
    expect(t.job(a)).toMatchObject({ done: 1, total: 4 });
    expect(t.service.status(a.id).stored).not.toBeNull();
    expect(t.notices).toHaveLength(1);
    await run(20_000);
    expect(asked).toEqual(['surroundings', 'nature', 'sights', 'street']);
    expect(t.job(a)).toBeNull();
    expect(t.notices).toHaveLength(1);
    expect(t.on.parts.size).toBe(0);
    expect(t.service.status(a.id).stored!.summary!.detailsMissing).toEqual([]);
  });

  it('adds only the details to surroundings loaded without, also after a restart', async () => {
    const a = road(9);
    const asked: string[] = [];
    const first = setup([a], () => ok());
    await first.service.init();
    first.service.load(a, null, ONE);
    await run(20_000);
    const missing = first.service.status(a.id).stored!.summary!.detailsMissing;
    expect(missing).toEqual(['nature', 'sights', 'street']);
    const reply: Reply = (q) => {
      asked.push(about(q));
      return ok();
    };
    const second = setup([a], reply, first.on);
    await second.service.init();
    second.service.load(a, null, missing);
    await run(1000);
    second.service.dispose();
    const third = setup([a], reply, first.on);
    await third.service.init();
    await run(20_000);
    expect(asked).toEqual(['nature', 'sights', 'street']);
    expect(third.service.status(a.id).stored!.summary!.detailsMissing).toEqual([]);
    expect(third.notices).toEqual([`Details along “${a.name}” loaded.`]);
  });

  it('loads junctions and lights stored by an older version again, and only those', async () => {
    const a = road(9);
    const asked: string[] = [];
    const first = setup([a], () => ok());
    await first.service.init();
    first.service.load(a);
    await run(20_000);
    const file = [...first.on.files.keys()][0]!;
    const { o: _o, ...now } = JSON.parse(first.on.files.get(file)!) as Record<string, unknown>;
    first.on.files.set(file, JSON.stringify({ ...now, version: 3 }));
    const t = setup(
      [a],
      (q) => {
        asked.push(about(q));
        return ok();
      },
      first.on,
    );
    await t.service.init();
    await t.service.model(a.id);
    expect(t.service.status(a.id).stored!.summary!.oldLights).toBe(true);
    expect(asked).toEqual([]);
    t.service.load(a, null, ONE);
    await run(20_000);
    expect(asked).toEqual(['surroundings']);
    expect(t.service.status(a.id).stored!.summary).toMatchObject({
      oldLights: false,
      detailsMissing: [],
    });
  });

  it('completes a queue kept from a version without details', async () => {
    const a = road(9);
    const on = disk();
    on.storage.setItem(
      SCENERY_JOBS_KEY,
      JSON.stringify([
        { routeId: a.id, layer: 'surroundings', features: null, state: 'active', reason: null },
      ]),
    );
    const t = setup([a], () => ok(), on);
    await t.service.init();
    await run(20_000);
    expect(t.seen.at).toHaveLength(4);
    expect(t.service.status(a.id).stored!.summary!.detailsMissing).toEqual([]);
  });
});
