/**
 * Push subscriptions through a circle over a mock meeting point (a hub connecting whoever is
 * online): a phone hands its record to an app and learns who has it, apps reconcile so an app
 * that never met the phone learns it, removals travel, a phone can only speak for itself, and
 * the traffic stays bounded.
 */
import { describe, expect, it } from 'vitest';
import { p256PublicKey, PushSubscriptions, toBase64Url, type PushSubscriptionRecord } from './push';
import {
  decodePushWire,
  isPushWire,
  PushSync,
  pushSetMessages,
  pushSubMessage,
  PUSH_MAX_WIRE_BYTES,
  type PushLink,
  type PushPeer,
} from './pushSync';
import { FakeClock } from './testing';

const T0 = Date.UTC(2026, 10, 29, 18);

function keys(seed: number) {
  const d = new Uint8Array(32);
  d[0] = 3;
  d[31] = seed;
  return {
    p256dh: toBase64Url(p256PublicKey(d)),
    auth: toBase64Url(new Uint8Array(16).fill(seed)),
  };
}

function record(id: string, name: string, updatedAt: number, seed = 1): PushSubscriptionRecord {
  return {
    id,
    name,
    updatedAt,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    ...keys(seed),
  };
}

interface Node {
  info: PushPeer;
  online: boolean;
  onMessage: Set<(peerId: string, raw: string) => void>;
  onPeers: Set<() => void>;
}

class Hub {
  readonly nodes = new Map<string, Node>();
  readonly wire: { from: string; to: string; raw: string }[] = [];
  readonly clock: FakeClock;
  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  link(
    info: PushPeer,
  ): PushLink & { setOnline(on: boolean): void; inject(to: string, raw: string): void } {
    const node: Node = { info, online: false, onMessage: new Set(), onPeers: new Set() };
    this.nodes.set(info.peerId, node);
    const others = () => [...this.nodes.values()].filter((n) => n !== node && n.online);
    return {
      peers: () => (node.online ? others().map((n) => n.info) : []),
      send: (to, raw) => {
        const target = this.nodes.get(to);
        if (!node.online || !target?.online) return false;
        this.wire.push({ from: info.peerId, to, raw });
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
      inject: (to, raw) => {
        for (const l of this.nodes.get(to)!.onMessage) l(info.peerId, raw);
      },
    };
  }
}

function app(hub: Hub, peerId: string, memberId: string, name: string) {
  const link = hub.link({ peerId, memberId, name, phone: false });
  const store = new PushSubscriptions();
  const changes: string[] = [];
  const sync = new PushSync({
    link,
    role: 'member',
    store,
    timers: hub.clock.timers,
    now: hub.clock.now,
  });
  sync.onChanged((e) => changes.push(e.from));
  return { link, store, sync, changes };
}

function phone(hub: Hub, peerId: string, memberId: string, name: string) {
  const link = hub.link({ peerId, memberId, name, phone: true });
  let own: PushSubscriptionRecord | null = null;
  const acked: string[] = [];
  const sync = new PushSync({
    link,
    role: 'phone',
    own: () => own,
    timers: hub.clock.timers,
    now: hub.clock.now,
  });
  sync.onAcked((e) => acked.push(e.name));
  return {
    link,
    sync,
    acked,
    set(r: PushSubscriptionRecord | null) {
      own = r;
      sync.poke();
    },
  };
}

describe('push wire messages', () => {
  it('are recognised by prefix and validated', () => {
    const r = record('phone0001', 'Sam', T0);
    expect(isPushWire(pushSubMessage(r))).toBe(true);
    expect(decodePushWire(pushSubMessage(r))).toEqual({ t: 'push-sub', s: r });
    expect(decodePushWire('{"v":1,"t":"push-ack","id":"phone0001","u":5}')).toEqual({
      t: 'push-ack',
      id: 'phone0001',
      u: 5,
    });
    expect(decodePushWire('{"v":1,"t":"push-sum","d":"0123abcd","n":2}')).not.toBeNull();
    expect(decodePushWire('{"v":1,"t":"push-sum","d":"0123abcz","n":2}')).toBeNull();
    expect(decodePushWire('{"v":1,"t":"push-ack","id":"X","u":5}')).toBeNull();
    expect(decodePushWire('{"v":1,"t":"push-set","i":9,"last":true,"s":[]}')).toBeNull();
    expect(decodePushWire('{"v":1,"t":"push-nope"}')).toBeNull();
    expect(
      decodePushWire(`{"v":1,"t":"push-set","i":0,"s":["${'x'.repeat(PUSH_MAX_WIRE_BYTES)}"]}`),
    ).toBeNull();
    expect(decodePushWire('{"v":1,"t":"chalk-sum"}')).toBeNull();
  });

  it('pack 50 phones into messages of at most 8 KiB', () => {
    const records = Array.from({ length: 50 }, (_, i) =>
      record(`phone${String(i).padStart(4, '0')}`, `Friend ${i}`, T0, i + 1),
    );
    const msgs = pushSetMessages(records);
    expect(msgs.length).toBeGreaterThan(1);
    let n = 0;
    msgs.forEach((m, i) => {
      expect(m.length).toBeLessThanOrEqual(PUSH_MAX_WIRE_BYTES);
      const w = decodePushWire(m);
      expect(w?.t).toBe('push-set');
      if (w?.t === 'push-set') {
        expect(w.i).toBe(i);
        expect(w.last).toBe(i === msgs.length - 1);
        n += w.s.length;
      }
    });
    expect(n).toBe(50);
  });
});

describe('PushSync', () => {
  it('a phone hands its subscription to Anna; Ben learns it from Anna without meeting the phone', async () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    const sam = phone(hub, 'ps', 'sam0000001', 'Sam');
    anna.link.setOnline(true);
    sam.link.setOnline(true);
    sam.set(record('sam0000001', 'Sam', clock.now()));
    await clock.advanceAsync(2_000);
    expect(anna.store.live(clock.now()).map((r) => r.name)).toEqual(['Sam']);
    expect(sam.acked).toEqual(['Anna']);
    // The phone leaves; Ben comes online and only meets Anna.
    sam.link.setOnline(false);
    ben.link.setOnline(true);
    await clock.advanceAsync(5_000);
    expect(ben.store.live(clock.now()).map((r) => r.name)).toEqual(['Sam']);
    expect(ben.store.digest(clock.now())).toBe(anna.store.digest(clock.now()));
    expect(ben.changes).toEqual(['anna000001']);
    // Converged: only digests go back and forth now.
    const before = hub.wire.length;
    await clock.advanceAsync(65_000);
    const later = hub.wire.slice(before).map((w) => decodePushWire(w.raw)?.t);
    expect(later.every((t) => t === 'push-sum')).toBe(true);
    expect(later.length).toBeLessThanOrEqual(6);
  });

  it('a removal (toggle off) travels to every app, and an old copy does not bring it back', async () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const ben = app(hub, 'pb', 'ben0000001', 'Ben');
    const sam = phone(hub, 'ps', 'sam0000001', 'Sam');
    for (const n of [anna, ben, sam]) n.link.setOnline(true);
    sam.set(record('sam0000001', 'Sam', clock.now()));
    await clock.advanceAsync(5_000);
    expect(ben.store.live(clock.now())).toHaveLength(1);
    // Ben's app goes away holding the live record.
    ben.link.setOnline(false);
    await clock.advanceAsync(1_000);
    sam.set({ id: 'sam0000001', name: 'Sam', updatedAt: clock.now(), removed: true });
    await clock.advanceAsync(2_000);
    expect(anna.store.live(clock.now())).toEqual([]);
    sam.link.setOnline(false);
    ben.link.setOnline(true);
    await clock.advanceAsync(40_000);
    expect(ben.store.live(clock.now())).toEqual([]);
    expect(anna.store.live(clock.now())).toEqual([]);
  });

  it('re-announces when the subscription changes, and retries an unconfirmed offer only every 5 min', async () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const sam = phone(hub, 'ps', 'sam0000001', 'Sam');
    anna.link.setOnline(true);
    sam.link.setOnline(true);
    sam.set(record('sam0000001', 'Sam', clock.now(), 1));
    await clock.advanceAsync(60_000);
    const subs = () => hub.wire.filter((w) => w.from === 'ps').length;
    expect(subs()).toBe(1);
    sam.set(record('sam0000001', 'Sam', clock.now(), 2));
    await clock.advanceAsync(2_000);
    expect(subs()).toBe(2);
    expect(anna.store.get('sam0000001')?.p256dh).toBe(keys(2).p256dh);
    // An app that never answers: offers are retried, but rarely.
    anna.sync.close();
    sam.set(record('sam0000001', 'Sam', clock.now(), 3));
    await clock.advanceAsync(11 * 60_000);
    expect(subs()).toBe(3 + 2);
  });

  it('a phone can only announce its own subscription; apps ignore records from phones in sets', async () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const eve = hub.link({ peerId: 'pe', memberId: 'eve0000001', name: 'Eve', phone: true });
    anna.link.setOnline(true);
    eve.setOnline(true);
    anna.sync.tick();
    eve.inject('pa', pushSubMessage(record('sam0000001', 'Sam', clock.now())));
    eve.inject('pa', pushSetMessages([record('sam0000001', 'Sam', clock.now())])[0]!);
    await clock.advanceAsync(1_000);
    expect(anna.store.live(clock.now())).toEqual([]);
    eve.inject('pa', pushSubMessage(record('eve0000001', 'Eve', clock.now())));
    await clock.advanceAsync(1_000);
    expect(anna.store.live(clock.now()).map((r) => r.name)).toEqual(['Eve']);
  });

  it('drops floods and invalid records', async () => {
    const clock = new FakeClock(T0);
    const hub = new Hub(clock);
    const anna = app(hub, 'pa', 'anna000001', 'Anna');
    const bad = hub.link({ peerId: 'px', memberId: 'xxx0000001', name: 'X', phone: false });
    anna.link.setOnline(true);
    bad.setOnline(true);
    anna.sync.tick();
    for (let i = 0; i < 100; i++) bad.inject('pa', '{"v":1,"t":"push-sum","d":"00000000","n":0}');
    expect(anna.sync.stats.dropped).toBeGreaterThan(80);
    await clock.advanceAsync(20_000);
    const evil = {
      ...record('mal0000001', 'Mal', clock.now()),
      endpoint: 'https://evil.example/x',
    };
    bad.inject('pa', pushSetMessages([evil as PushSubscriptionRecord])[0]!);
    await clock.advanceAsync(1_000);
    expect(anna.store.all(clock.now())).toEqual([]);
  });
});

describe('push subscriptions over a real meeting point', () => {
  it('only members announcing the protocol get push messages', async () => {
    const { generateCircleSecret } = await import('./circle');
    const { MeetingPoint, meetingPointPushLink, decodeMeetingPointMessage } =
      await import('./presence');
    const { FakeTrysteroNetwork } = await import('./testing');
    const clock = new FakeClock(T0);
    const relays = new FakeTrysteroNetwork({ seed: 3, timers: clock.timers, now: clock.now });
    const circle = { name: 'Crew', secret: generateCircleSecret() };
    const open = (memberId: string, name: string, push: boolean, phoneSide = false) =>
      MeetingPoint.open(
        {
          circle,
          memberId,
          name,
          presence: { state: 'idle', since: clock.now(), ...(phoneSide ? { phone: true } : {}) },
          push,
        },
        { trystero: relays.moduleFor(memberId), timers: clock.timers, now: clock.now },
      );
    const settle = async (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        await clock.advanceAsync(50);
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    const anna = await open('anna000001', 'Anna', true);
    const ben = await open('ben0000001', 'Ben', true);
    const olga = await open('olga000001', 'Olga', false);
    const sam = await open('sam0000001', 'Sam', true, true);
    const stores = [new PushSubscriptions(), new PushSubscriptions()];
    const syncs = [anna, ben].map(
      (mp, i) =>
        new PushSync({
          link: meetingPointPushLink(mp),
          role: 'member',
          store: stores[i]!,
          timers: clock.timers,
          now: clock.now,
        }),
    );
    const acked: string[] = [];
    const phoneSync = new PushSync({
      link: meetingPointPushLink(sam),
      role: 'phone',
      own: () => record('sam0000001', 'Sam', T0),
      timers: clock.timers,
      now: clock.now,
    });
    phoneSync.onAcked((a) => acked.push(a.name));
    await settle(8_000);
    expect(stores.map((s) => s.live(clock.now()).map((r) => r.name))).toEqual([['Sam'], ['Sam']]);
    expect(acked.sort()).toEqual(['Anna', 'Ben']);
    expect(anna.getMembers().find((m) => m.name === 'Olga')?.push).toBeUndefined();
    expect(
      meetingPointPushLink(anna)
        .peers()
        .map((p) => p.name)
        .sort(),
    ).toEqual(['Ben', 'Sam']);
    const o = anna.getMembers().find((m) => m.name === 'Olga')!;
    expect(anna.sendPush(o.peerId, pushSubMessage(record('anna000001', 'Anna', T0)))).toBe(false);
    // The step-1 decoder ignores every push message type.
    for (const raw of [
      pushSubMessage(record('sam0000001', 'Sam', T0)),
      '{"v":1,"t":"push-ack","id":"sam0000001","u":1}',
      '{"v":1,"t":"push-sum","d":"00000000","n":0}',
      ...pushSetMessages([]),
    ]) {
      expect(decodeMeetingPointMessage(raw)).toBeNull();
    }
    for (const s of [...syncs, phoneSync]) s.close();
    for (const mp of [anna, ben, olga, sam]) mp.close();
  });
});
