/**
 * Chalk messages between members over a mock meeting point (a hub that connects whoever is
 * online): reconciliation between two and three apps, store and forward, a companion page's
 * outbox while nobody is online, the catalogue for phones, and the bounds of the traffic.
 */
import { describe, expect, it } from 'vitest';
import {
  bookSyncStore,
  ChalkBook,
  ChalkOutbox,
  draftChalk,
  type ChalkMessage,
  type RouteCatalogueEntry,
} from './chalk';
import { ChalkSync, type ChalkLink, type ChalkPeer } from './chalkSync';
import { FakeClock } from './testing';

const T0 = Date.UTC(2026, 10, 29, 18);

interface Node {
  info: ChalkPeer;
  online: boolean;
  onMessage: Set<(peerId: string, raw: string) => void>;
  onPeers: Set<() => void>;
}

class Hub {
  readonly nodes = new Map<string, Node>();
  readonly wire: { from: string; to: string; raw: string; at: number }[] = [];
  readonly clock: FakeClock;
  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  link(info: ChalkPeer): ChalkLink & { setOnline(on: boolean): void } {
    const node: Node = { info, online: false, onMessage: new Set(), onPeers: new Set() };
    this.nodes.set(info.peerId, node);
    const others = () => [...this.nodes.values()].filter((n) => n !== node && n.online);
    return {
      peers: () => (node.online ? others().map((n) => n.info) : []),
      send: (to, raw) => {
        const target = this.nodes.get(to);
        if (!node.online || !target?.online) return false;
        this.wire.push({ from: info.peerId, to, raw, at: this.clock.now() });
        this.clock.timers.setTimeout(() => {
          if (target.online && node.online) for (const l of target.onMessage) l(info.peerId, raw);
        }, 20);
        return true;
      },
      onMessage: (l) => {
        node.onMessage.add(l);
        return () => node.onMessage.delete(l);
      },
      onPeers: (l) => {
        node.onPeers.add(l);
        return () => node.onPeers.delete(l);
      },
      setOnline: (on) => {
        node.online = on;
        for (const n of this.nodes.values()) for (const l of n.onPeers) l();
      },
    };
  }
}

const CIRCLE = 'c1';
const ROUTE = 'builtin-rolling-loop';

function app(
  hub: Hub,
  peerId: string,
  memberId: string,
  name: string,
  catalogue: RouteCatalogueEntry[] = [],
) {
  const link = hub.link({ peerId, memberId, name, phone: false });
  const book = new ChalkBook(null, hub.clock.now());
  const sync = new ChalkSync({
    link,
    store: bookSyncStore(book, CIRCLE),
    role: 'member',
    catalogue: () => catalogue,
    timers: hub.clock.timers,
    now: hub.clock.now,
  });
  const delivered: string[] = [];
  sync.onDelivered((d) => {
    if (book.markDelivered(d.ids, d.name)) delivered.push(d.name);
  });
  const write = (text: string, atM = 100): ChalkMessage => {
    const d = draftChalk({ routeId: ROUTE, atM, text }, { name, memberId }, hub.clock.now());
    if (!d.ok) throw new Error(d.reason);
    expect(book.addOwn(CIRCLE, d.message, hub.clock.now())).toEqual({ ok: true });
    sync.poke();
    return d.message;
  };
  const texts = () =>
    book
      .forRoute(ROUTE, hub.clock.now())
      .map((e) => e.m.text)
      .sort();
  return { link, book, sync, write, texts, delivered };
}

function phone(hub: Hub, peerId: string, memberId: string, name: string) {
  const link = hub.link({ peerId, memberId, name, phone: true });
  const outbox = new ChalkOutbox(null, hub.clock.now());
  const sync = new ChalkSync({
    link,
    store: outbox.syncStore(),
    role: 'outbox',
    timers: hub.clock.timers,
    now: hub.clock.now,
  });
  const catalogues: { name: string; ids: string[] }[] = [];
  sync.onDelivered((d) => outbox.confirm(d.ids, d.memberId, d.name));
  sync.onCatalogue((c) => catalogues.push({ name: c.name, ids: c.routes.map((r) => r.id) }));
  const write = (text: string, atM = 200): ChalkMessage => {
    const d = draftChalk({ routeId: ROUTE, atM, text }, { name, memberId }, hub.clock.now());
    if (!d.ok) throw new Error(d.reason);
    outbox.add(d.message, hub.clock.now());
    sync.poke();
    return d.message;
  };
  const state = (id: string) => {
    const e = outbox.list(hub.clock.now()).find((x) => x.m.id === id);
    return e && e.confirmed.length > 0
      ? `delivered to ${e.confirmed.map((c) => c.name).join(', ')}`
      : 'waiting';
  };
  return { link, outbox, sync, write, state, catalogues };
}

describe('ChalkSync', () => {
  it('two apps reconcile both ways; the author learns who has it', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    anna.write('Auf geht’s!');
    anna.write('Allez', 300);
    ben.write('Weiter so', 500);
    anna.link.setOnline(true);
    ben.link.setOnline(true);
    clock.advance(5_000);
    expect(anna.texts()).toEqual(['Allez', 'Auf geht’s!', 'Weiter so']);
    expect(ben.texts()).toEqual(anna.texts());
    expect(
      anna.book
        .entries()
        .filter((e) => e.own)
        .map((e) => e.deliveredTo),
    ).toEqual([['Ben'], ['Ben']]);
    // In sync: afterwards only summaries go back and forth.
    const before = hub.wire.length;
    clock.advance(60_000);
    const later = hub.wire.slice(before).map((w) => JSON.parse(w.raw).t as string);
    expect(new Set(later)).toEqual(new Set(['chalk-sum']));
    expect(later.length).toBeLessThanOrEqual(8);
  });

  it('three apps: a message written while only Ben is online reaches Anna later through Ben', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    const cleo = app(hub, 'pc', 'cleo000001', 'Cleo');
    cleo.link.setOnline(true);
    ben.link.setOnline(true);
    cleo.write('Hallo Ben');
    clock.advance(4_000);
    expect(ben.texts()).toEqual(['Hallo Ben']);
    cleo.link.setOnline(false);
    clock.advance(1_000);
    anna.link.setOnline(true);
    clock.advance(4_000);
    expect(anna.texts()).toEqual(['Hallo Ben']);
    // Cleo only knows that Ben has it (Anna got it from Ben).
    expect(cleo.book.entries()[0]!.deliveredTo).toEqual(['Ben']);
  });

  it('a companion page keeps its outbox while nobody is online and delivers when a rider app is', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const sam = phone(hub, 'ps', 'sam0000001', 'Sam');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    sam.link.setOnline(true);
    const m = sam.write('Go Anna!');
    clock.advance(30_000);
    expect(sam.state(m.id)).toBe('waiting');
    ben.link.setOnline(true);
    clock.advance(3_000);
    expect(sam.state(m.id)).toBe('delivered to Ben');
    expect(ben.texts()).toEqual(['Go Anna!']);
    // The phone goes away; Anna meets Ben: store and forward.
    sam.link.setOnline(false);
    anna.link.setOnline(true);
    clock.advance(4_000);
    expect(anna.texts()).toEqual(['Go Anna!']);
    // The phone comes back while Anna is online: it hands its message to her directly too.
    sam.link.setOnline(true);
    clock.advance(20_000);
    expect(sam.state(m.id)).toBe('delivered to Ben, Anna');
    // Phones never receive the circle's messages.
    expect(hub.wire.some((w) => w.to === 'ps' && JSON.parse(w.raw).t === 'chalk')).toBe(false);
    expect(hub.wire.some((w) => w.to === 'ps' && JSON.parse(w.raw).t === 'chalk-sum')).toBe(false);
  });

  it('rider apps give phones their route catalogue (and only phones)', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const route: RouteCatalogueEntry = {
      id: ROUTE,
      name: 'Rolling loop',
      lengthM: 12_000,
      loop: true,
      profile: [10, 20, 30, 20],
    };
    const anna = app(hub, 'pa', 'anna000001', 'Anna', [route]);
    const ben = app(hub, 'pb', 'ben0000001', 'Ben', [route]);
    const sam = phone(hub, 'ps', 'sam0000001', 'Sam');
    for (const n of [anna, ben, sam]) n.link.setOnline(true);
    clock.advance(2_000);
    expect(sam.catalogues).toEqual([
      { name: 'Anna', ids: [ROUTE] },
      { name: 'Ben', ids: [ROUTE] },
    ]);
    expect(
      hub.wire.filter((w) => JSON.parse(w.raw).t === 'routes').every((w) => w.to === 'ps'),
    ).toBe(true);
  });

  it('a large set converges within the rate limits (≤ 4 messages a second per peer)', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    // 600 messages of 20 authors on 20 routes, held by Anna only.
    for (let i = 0; i < 600; i++) {
      const d = draftChalk(
        { routeId: `route-r${String(i % 20).padStart(4, '0')}`, atM: i, text: `Nachricht ${i}` },
        { name: `R${i % 20}`, memberId: `rider${String(i % 20).padStart(5, '0')}` },
        clock.now(),
      );
      if (d.ok) anna.book.accept(CIRCLE, d.message, clock.now());
    }
    anna.link.setOnline(true);
    ben.link.setOnline(true);
    clock.advance(60_000);
    expect(ben.book.size).toBe(600);
    const fromAnna = hub.wire.filter((w) => w.from === 'pa');
    // Never more than the burst (8) plus 4 in any one second; 4 a second over a longer stretch.
    for (const w of fromAnna) {
      expect(fromAnna.filter((x) => x.at > w.at - 1000 && x.at <= w.at).length).toBeLessThanOrEqual(
        12,
      );
      expect(
        fromAnna.filter((x) => x.at > w.at - 10_000 && x.at <= w.at).length,
      ).toBeLessThanOrEqual(48);
    }
  });

  it('a flood from a peer is dropped beyond its limit; junk is ignored', () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const eve = hub.link({ peerId: 'pe', memberId: 'eve0000001', name: 'Eve', phone: false });
    anna.link.setOnline(true);
    eve.setOnline(true);
    clock.advance(500);
    let n = 0;
    for (let i = 0; i < 100; i++) {
      const d = draftChalk(
        { routeId: ROUTE, atM: i, text: `spam ${i}` },
        { name: 'Eve', memberId: 'eve0000001' },
        clock.now(),
      );
      if (d.ok) eve.send('pa', `{"v":1,"t":"chalk","m":[${JSON.stringify(d.message)}]}`);
      eve.send('pa', '{"v":1,"t":"chalk","m":[{"v":1,"id":"<script>"}]}');
      n++;
    }
    clock.advance(100);
    // Burst of 16 messages, half of them junk; and at most 30 per author and route anyway.
    expect(anna.book.size).toBeLessThanOrEqual(16);
    expect(anna.sync.stats.dropped).toBeGreaterThan(150);
    expect(n).toBe(100);
  });
});
