import { afterEach, describe, expect, it } from 'vitest';
import {
  BOARD_CHEER_KIND,
  BOARD_EXPIRE_MS,
  BOARD_HEARTBEAT_MS,
  BOARD_KIND,
  BOARD_TAG,
  boardContent,
  boardName,
  boardTemplate,
  cheerTemplate,
  gridLocation,
  MAX_BOARD_ENTRIES,
  parseBoardCheer,
  parseBoardEvent,
  PublicCheerInbox,
  RideBroadcaster,
  RidingBoard,
  sanitizePseudonym,
  type BoardStats,
  type PublicCheer,
} from './board';
import { generateNostrKey, NostrPool, signEvent, type NostrEvent } from './nostr';
import { FakeClock, MemoryNostrPool } from './testing';
import { startFakeNostrRelay, type FakeNostrRelay } from './testing/fakeNostrRelay';
import { wsFactory } from './testing/wsTestUtils';

const T0 = 1_800_000_000_000; // ms
const S0 = T0 / 1000;

class MemoryPool extends MemoryNostrPool {}

/** Lets signing (async Web Crypto) settle. */
const settle = () => new Promise((r) => setTimeout(r, 120));

const STATS: BoardStats = {
  elapsedS: 1834.7,
  distanceM: 12_449,
  gainM: 344,
  mode: 'route',
  name: 'Kai',
  start: { lat: 47.26, lon: 11.39 },
};

function fakeEvent(
  content: unknown,
  over: Partial<NostrEvent> = {},
  rideId = '0123456789abcdef',
): NostrEvent {
  return {
    id: 'f'.repeat(64),
    pubkey: 'a'.repeat(64),
    sig: '0'.repeat(128),
    created_at: S0,
    kind: BOARD_KIND,
    tags: [
      ['d', rideId],
      ['t', BOARD_TAG],
      ['expiration', String(S0 + 150)],
    ],
    content: typeof content === 'string' ? content : JSON.stringify(content),
    ...over,
  };
}

describe('board values', () => {
  it('sanitises pseudonyms: one line, ≤ 20 chars, no links', () => {
    expect(sanitizePseudonym('  Kai  ')).toBe('Kai');
    expect(sanitizePseudonym('Anna\u0000​‮B')).toBe('Anna B');
    expect(sanitizePseudonym('Line\nbreak\ttab')).toBe('Line break tab');
    expect(sanitizePseudonym('x'.repeat(30))).toBe('x'.repeat(20));
    expect(sanitizePseudonym('St. Moritz rider')).toBe('St. Moritz rider');
    expect(sanitizePseudonym('Ünal 🚴')).toBe('Ünal 🚴');
    for (const bad of [
      'https://spam',
      'go to spam.com',
      'www.x',
      'me@mail',
      'a/b',
      'evil.example',
      'free。xyz',
      'hxxp://x',
      '',
      '   ',
    ]) {
      expect(sanitizePseudonym(bad), bad).toBeNull();
    }
    expect(sanitizePseudonym(42)).toBeNull();
  });

  it('rounds the start to the 0.5° grid', () => {
    expect(gridLocation(47.26, 11.39)).toEqual([47.5, 11.5]);
    expect(gridLocation(47.24, 11.24)).toEqual([47, 11]);
    expect(gridLocation(-33.87, 151.21)).toEqual([-34, 151]);
    expect(gridLocation(0.1, -0.2)).toEqual([0, 0]);
    expect(gridLocation(89.9, 179.9)).toEqual([90, 180]);
    expect(gridLocation(10, -179.9)).toEqual([10, 180]);
    expect(gridLocation(Number.NaN, 0)).toBeNull();
    expect(gridLocation(95, 0)).toBeNull();
  });

  it('builds exactly the rounded content (no name, route, power or heart rate)', () => {
    expect(boardContent(STATS, true)).toEqual({
      v: 1,
      el: 1834,
      mode: 'route',
      km: 12.4,
      up: 340,
      name: 'Kai',
      loc: [47.5, 11.5],
      cheers: 1,
    });
    const minimal = boardContent({ ...STATS, name: null, start: null }, false);
    expect(minimal).toEqual({ v: 1, el: 1834, mode: 'route', km: 12.4, up: 340 });
    expect(boardContent({ ...STATS, name: 'see x.com' }, false).name).toBeUndefined();
    // A spin-up glitch never produces content readers would refuse.
    const glitch = boardContent({ ...STATS, elapsedS: 5, distanceM: 50_000, gainM: 900 }, false);
    expect(parseBoardEvent(fakeEvent(glitch), S0)?.type).toBe('ride');
  });

  it('formats a heartbeat with d, t and NIP-40 expiration tags', () => {
    const t = boardTemplate('0123456789abcdef', boardContent(STATS, false), S0);
    expect(t.kind).toBe(30078);
    expect(t.tags).toEqual([
      ['d', '0123456789abcdef'],
      ['t', 'freilauf-riding-v1'],
      ['expiration', String(S0 + 150)],
    ]);
    expect(t.content.length).toBeLessThan(200);
  });

  it('names entries "A rider" without a pseudonym or when hidden', () => {
    expect(boardName({ name: null })).toBe('A rider');
    expect(boardName({ name: 'Kai' })).toBe('Kai');
    expect(boardName({ name: 'Kai' }, true)).toBe('A rider');
  });
});

describe('parseBoardEvent: strict schema and sanity bounds', () => {
  const ok = { v: 1, el: 1800, mode: 'free', km: 15.2, up: 120 };

  it('accepts a well-formed heartbeat and an "ended" event', () => {
    expect(parseBoardEvent(fakeEvent(ok), S0)).toMatchObject({
      type: 'ride',
      rideId: '0123456789abcdef',
      content: ok,
    });
    expect(parseBoardEvent(fakeEvent({ v: 1, end: 1 }), S0)).toMatchObject({ type: 'ended' });
  });

  it('drops wrong kinds, tags, versions and timestamps far from now', () => {
    const cases: [string, NostrEvent][] = [
      ['kind', fakeEvent(ok, { kind: 1 })],
      ['no tag', fakeEvent(ok, { tags: [['d', '0123456789abcdef']] })],
      ['bad d', fakeEvent(ok, {}, 'XYZ')],
      ['future', fakeEvent(ok, { created_at: S0 + 120 })],
      ['old', fakeEvent(ok, { created_at: S0 - 200 })],
      [
        'expired',
        fakeEvent(ok, {
          tags: [
            ['d', '0123456789abcdef'],
            ['t', BOARD_TAG],
            ['expiration', String(S0 - 1)],
          ],
        }),
      ],
      ['version', fakeEvent({ ...ok, v: 2 })],
      ['not json', fakeEvent('{nope')],
      ['array', fakeEvent('[1,2]')],
      ['too long', fakeEvent({ ...ok, pad: 'x'.repeat(500) })],
    ];
    for (const [what, ev] of cases) expect(parseBoardEvent(ev, S0), what).toBeNull();
  });

  it('applies bounds: ≤ 12 h, plausible distance and climbing, known modes', () => {
    const bad = [
      { ...ok, el: 12 * 3600 + 1 },
      { ...ok, el: -1 },
      { ...ok, el: 1.5 },
      { ...ok, km: 60 }, // 60 km in 30 min
      { ...ok, km: -1 },
      { ...ok, up: 2000 }, // 2000 m in 30 min
      { ...ok, up: 10.5 },
      { ...ok, mode: 'teleport' },
      { ...ok, km: '15' },
    ];
    for (const c of bad) expect(parseBoardEvent(fakeEvent(c), S0), JSON.stringify(c)).toBeNull();
  });

  it('drops a bad pseudonym or location but keeps the entry', () => {
    const p = parseBoardEvent(fakeEvent({ ...ok, name: 'visit spam.com', loc: [47.3, 11] }), S0);
    expect(p?.type).toBe('ride');
    if (p?.type !== 'ride') return;
    expect(p.content.name).toBeUndefined();
    expect(p.content.loc).toBeUndefined();
    const q = parseBoardEvent(fakeEvent({ ...ok, name: 'Kai', loc: [47.5, -122], cheers: 1 }), S0);
    expect(q).toMatchObject({ content: { name: 'Kai', loc: [47.5, -122], cheers: 1 } });
    const r = parseBoardEvent(fakeEvent({ ...ok, loc: [91, 0] }), S0);
    expect(r?.type).toBe('ride');
    expect(r?.type === 'ride' ? r.content.loc : 'x').toBeUndefined();
  });
});

describe('parseBoardCheer and the rider’s limits', () => {
  const own = 'b'.repeat(64);
  const cheer = (over: Partial<NostrEvent> = {}, content: unknown = { v: 1, kind: 'clap' }) =>
    ({
      ...cheerTemplate(own, 'clap', S0),
      content: JSON.stringify(content),
      id: 'e'.repeat(64),
      pubkey: 'c'.repeat(64),
      sig: '0'.repeat(128),
      ...over,
    }) as NostrEvent;

  it('accepts only fixed cheer kinds addressed to this ride, text-free', () => {
    expect(parseBoardCheer(cheer(), own, S0)).toBe('clap');
    expect(parseBoardCheer(cheer({}, { v: 1, kind: 'bell' }), own, S0)).toBe('bell');
    expect(parseBoardCheer(cheer({}, { v: 1, kind: 'hello there' }), own, S0)).toBeNull();
    expect(parseBoardCheer(cheer({}, { v: 1, kind: 'clap', text: 'hi' }), own, S0)).toBeNull();
    expect(parseBoardCheer(cheer({ kind: BOARD_KIND }), own, S0)).toBeNull();
    expect(parseBoardCheer(cheer({ pubkey: own }), own, S0)).toBeNull();
    expect(parseBoardCheer(cheer({ tags: [['p', own]] }), own, S0)).toBeNull();
    expect(
      parseBoardCheer(
        cheer({
          tags: [
            ['p', own],
            ['p', 'd'.repeat(64)],
            ['t', 'freilauf-cheer-v1'],
          ],
        }),
        own,
        S0,
      ),
    ).toBeNull();
    expect(parseBoardCheer(cheer({ created_at: S0 - 120 }), own, S0)).toBeNull();
    expect(parseBoardCheer(cheer({}, 'clap'), own, S0)).toBeNull();
    expect(cheer().kind).toBe(BOARD_CHEER_KIND);
  });

  it('limits each sender to bursts of 3 and everyone together to 6, then one per 5 s', () => {
    const inbox = new PublicCheerInbox();
    let t = T0;
    const take = (who: string) => inbox.accept(who, t);
    expect([take('a'), take('a'), take('a'), take('a')]).toEqual([true, true, true, false]);
    expect([take('b'), take('b'), take('b')]).toEqual([true, true, true]);
    // The global allowance is used up: a new sender (a fresh key per cheer) does not help.
    expect([take('c'), take('d'), take('e')]).toEqual([false, false, false]);
    t += 5_000;
    expect(take('c')).toBe(true);
    expect(take('d')).toBe(false);
    t += 60_000;
    let n = 0;
    for (let i = 0; i < 50; i++) if (take(`k${i}`)) n++;
    expect(n).toBe(6);
  });
});

describe('RideBroadcaster and RidingBoard (in memory)', () => {
  it('announces at once, every minute after, and "ended" on finish', async () => {
    const clock = new FakeClock(T0);
    const pool = new MemoryPool();
    const ride = new RideBroadcaster({
      pool,
      publicCheers: false,
      now: clock.now,
      timers: clock.timers,
    });
    ride.update(STATS);
    await settle();
    expect(pool.published).toHaveLength(1);
    expect(JSON.parse(pool.published[0]!.content)).toEqual(boardContent(STATS, false));
    expect(pool.published[0]!.pubkey).toBe(ride.pubkey);
    ride.update({ ...STATS, elapsedS: 1900 });
    clock.advance(BOARD_HEARTBEAT_MS - 1);
    await settle();
    expect(pool.published).toHaveLength(1);
    clock.advance(1);
    await settle();
    expect(pool.published).toHaveLength(2);
    expect(JSON.parse(pool.published[1]!.content).el).toBe(1900);
    await ride.end();
    expect(JSON.parse(pool.published[2]!.content)).toEqual({ v: 1, end: 1 });
    clock.advance(10 * BOARD_HEARTBEAT_MS);
    await settle();
    expect(pool.published).toHaveLength(3);
    // A fresh key per ride.
    const next = new RideBroadcaster({
      pool,
      publicCheers: false,
      now: clock.now,
      timers: clock.timers,
    });
    expect(next.pubkey).not.toBe(ride.pubkey);
    expect(next.rideId).not.toBe(ride.rideId);
    next.close();
  });

  it('a ride never announced sends no "ended" either', async () => {
    const pool = new MemoryPool();
    const ride = new RideBroadcaster({ pool, publicCheers: true });
    await ride.end();
    expect(pool.published).toHaveLength(0);
  });

  it('lists rides, expires them 150 s after the last heartbeat, removes ended ones', async () => {
    const clock = new FakeClock(T0);
    const pool = new MemoryPool();
    const board = new RidingBoard({ pool, now: clock.now, timers: clock.timers });
    const changes: number[] = [];
    board.onChange(() => changes.push(board.count));
    const a = new RideBroadcaster({
      pool,
      publicCheers: true,
      now: clock.now,
      timers: clock.timers,
    });
    const b = new RideBroadcaster({
      pool,
      publicCheers: false,
      now: clock.now,
      timers: clock.timers,
    });
    a.update(STATS);
    b.update({
      ...STATS,
      name: null,
      start: null,
      elapsedS: 60,
      distanceM: 400,
      gainM: 0,
      mode: 'free',
    });
    await settle();
    expect(board.count).toBe(2);
    const [first, second] = board.entries();
    expect(first).toMatchObject({
      id: a.pubkey,
      name: 'Kai',
      mode: 'route',
      elapsedS: 1834,
      km: 12.4,
      up: 340,
      loc: { lat: 47.5, lon: 11.5 },
      cheers: true,
    });
    expect(second).toMatchObject({ id: b.pubkey, name: null, loc: null, cheers: false });
    // b stops without "ended" (crash, offline): gone 150 s after its last heartbeat.
    b.close();
    clock.advance(BOARD_EXPIRE_MS - 5_000);
    await settle();
    expect(board.entries().map((e) => e.id)).toEqual([a.pubkey, b.pubkey]);
    clock.advance(10_000);
    await settle();
    expect(board.entries().map((e) => e.id)).toEqual([a.pubkey]);
    // Elapsed time moves on between heartbeats.
    expect(board.entries()[0]!.elapsedS).toBeGreaterThan(1834);
    await a.end();
    await settle();
    expect(board.count).toBe(0);
    expect(changes.at(-1)).toBe(0);
    board.close();
  });

  it('keeps one entry per ride key: newer heartbeats replace, older ones are ignored', async () => {
    const pool = new MemoryPool();
    const board = new RidingBoard({ pool, now: () => T0 });
    const key = generateNostrKey();
    const at = (s: number, el: number) =>
      signEvent(
        boardTemplate('0123456789abcdef', { v: 1, el, mode: 'free', km: 1, up: 0 }, s),
        key,
      );
    pool.deliver(await at(S0, 600));
    pool.deliver(await at(S0 - 60, 540)); // late copy from a slow relay
    expect(board.entries().map((e) => e.elapsedS)).toEqual([600]);
    pool.deliver(await at(S0 + 1, 601));
    expect(board.entries()).toHaveLength(1);
    expect(board.entries()[0]!.elapsedS).toBe(601);
    board.close();
  });

  it(`caps the board at ${MAX_BOARD_ENTRIES} entries`, () => {
    const pool = new MemoryPool();
    const board = new RidingBoard({ pool, now: () => T0 });
    for (let i = 0; i < MAX_BOARD_ENTRIES + 25; i++) {
      pool.deliver(
        fakeEvent(
          { v: 1, el: 100, mode: 'free', km: 1, up: 0 },
          { pubkey: i.toString(16).padStart(64, '0') },
        ),
      );
    }
    expect(board.count).toBe(MAX_BOARD_ENTRIES);
    expect(board.dropped).toBe(25);
    board.close();
  });

  it('mutes a ride locally', () => {
    const pool = new MemoryPool();
    const board = new RidingBoard({ pool, now: () => T0, muted: ['a'.repeat(64)] });
    pool.deliver(fakeEvent({ v: 1, el: 100, mode: 'free', km: 1, up: 0 }));
    expect(board.count).toBe(0);
    board.unmute('a'.repeat(64));
    expect(board.count).toBe(1);
    board.mute('a'.repeat(64));
    expect(board.entries()).toEqual([]);
    expect(board.muted).toEqual(['a'.repeat(64)]);
    board.close();
  });

  it('sends anonymous cheers only to rides that accept them, rate-limited', async () => {
    const clock = new FakeClock(T0);
    const pool = new MemoryPool();
    const board = new RidingBoard({ pool, now: clock.now, timers: clock.timers });
    const open = new RideBroadcaster({
      pool,
      publicCheers: true,
      now: clock.now,
      timers: clock.timers,
    });
    const closed = new RideBroadcaster({
      pool,
      publicCheers: false,
      now: clock.now,
      timers: clock.timers,
    });
    const got: PublicCheer[] = [];
    open.onCheer((c) => got.push(c));
    open.update(STATS);
    closed.update(STATS);
    await settle();
    expect(board.cheer(closed.pubkey, 'clap')).toMatchObject({ ok: false, reason: 'not-a-rider' });
    expect(board.cheer('9'.repeat(64), 'clap')).toMatchObject({ ok: false, reason: 'not-a-rider' });
    expect(board.cheer(open.pubkey, 'clap')).toEqual({ ok: true });
    expect(board.cheer(open.pubkey, 'bell')).toEqual({ ok: true });
    expect(board.cheer(open.pubkey, 'flame')).toEqual({ ok: true });
    const limited = board.cheer(open.pubkey, 'allez');
    expect(limited).toMatchObject({ ok: false, reason: 'rate-limited' });
    expect(board.cheerWaitMs(open.pubkey)).toBeGreaterThan(0);
    await settle();
    expect(got.map((c) => c.kind).sort()).toEqual(['bell', 'clap', 'flame']);
    // The cheer event carries nothing but the kind, addressed to the ride's key.
    const ev = pool.published.find(
      (e) => e.kind === BOARD_CHEER_KIND && e.content.includes('clap'),
    )!;
    expect(JSON.parse(ev.content)).toEqual({ v: 1, kind: 'clap' });
    expect(ev.tags).toEqual([
      ['p', open.pubkey],
      ['t', 'freilauf-cheer-v1'],
    ]);
    // Switched off mid-ride: no more cheers arrive.
    open.setPublicCheers(false);
    clock.advance(30_000);
    await settle();
    expect(board.cheer(open.pubkey, 'thumbs').ok).toBe(false); // the new heartbeat says so
    board.close();
    open.close();
    closed.close();
  });
});

describe('the board through fake relays (signatures checked by the relay)', () => {
  const relays: FakeNostrRelay[] = [];
  const pools: NostrPool[] = [];
  afterEach(async () => {
    for (const p of pools.splice(0)) p.close();
    for (const r of relays.splice(0)) await r.close();
  });
  const until = async (check: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it('publishes, lists once across two relays, cheers back, and ends', async () => {
    const a = await startFakeNostrRelay();
    const b = await startFakeNostrRelay({ rejectKinds: [BOARD_CHEER_KIND] });
    relays.push(a, b);
    const mk = () => {
      const p = new NostrPool({ urls: [a.url, b.url], createWebSocket: wsFactory() });
      pools.push(p);
      return p;
    };
    const riderPool = mk();
    const viewerPool = mk();
    await until(() => riderPool.openCount === 2 && viewerPool.openCount === 2);
    const ride = new RideBroadcaster({ pool: riderPool, publicCheers: true });
    const board = new RidingBoard({ pool: viewerPool });
    const cheers: string[] = [];
    ride.onCheer((c) => cheers.push(c.kind));
    await until(() => a.clients === 2 && b.clients === 2);
    await new Promise((r) => setTimeout(r, 50));
    ride.update(STATS);
    await until(() => board.count === 1);
    await until(() => a.stored().length === 1 && b.stored().length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(board.entries()).toHaveLength(1);
    expect(board.entries()[0]).toMatchObject({ id: ride.pubkey, name: 'Kai', km: 12.4 });
    // Every event the app sent passed the relay's independent signature check.
    expect(a.refused).toEqual([]);
    // A new viewer gets the stored heartbeat at once (addressable, not ephemeral).
    const late = new RidingBoard({ pool: mk() });
    await until(() => late.count === 1);
    // A cheer goes out through the relay that carries the ephemeral kind.
    expect(board.cheer(ride.pubkey, 'clap').ok).toBe(true);
    await until(() => cheers.length === 1);
    expect(cheers).toEqual(['clap']);
    expect(a.stored().some((e) => e.kind === BOARD_CHEER_KIND)).toBe(false); // never stored
    expect(b.refused.some((r) => r.reason === 'blocked')).toBe(true);
    await ride.end();
    await until(() => board.count === 0 && late.count === 0);
    board.close();
    late.close();
  });
});
