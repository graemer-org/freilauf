/**
 * "Tell friends' phones when I start riding" end to end on fake relays (ADR 0015): a phone's
 * subscription reaches Anna's app over the meeting point, Ben's app learns it from Anna's,
 * Anna's ride is announced once after a minute of riding (not for a short spin, not on resume,
 * not twice within 30 min), the rider's own phone is skipped, a gone subscription is forgotten
 * and the removal reaches Ben. The send itself is the main process's (webPush.test.ts); here it
 * is a recording fake.
 */
import {
  circleVapidKeys,
  MeetingPoint,
  meetingPointPushLink,
  p256PublicKey,
  parseCircleLink,
  PushSync,
  toBase64Url,
  type PushSubscriptionRecord,
} from '@freilauf/p2p';
import { FakeClock, FakeTrysteroNetwork } from '@freilauf/p2p/testing';
import { describe, expect, it } from 'vitest';
import type { LiveState, PushSendRequest, PushSendResult } from '../../shared/contract';
import {
  CompanionService,
  PUSH_UNAVAILABLE_IN_BROWSER,
  type CompanionContext,
  type CompanionNetwork,
} from './companionService';

const T0 = Date.UTC(2026, 10, 29, 18);

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

function world() {
  const clock = new FakeClock(T0);
  const relays = new FakeTrysteroNetwork({ seed: 21, timers: clock.timers, now: clock.now });
  const network = (who: string): CompanionNetwork => ({
    openMeetingPoint: (o) =>
      MeetingPoint.open(o, {
        trystero: relays.moduleFor(`${who}-mp`),
        now: clock.now,
        timers: clock.timers,
      }),
    openWatchRoom: () => Promise.reject(new Error('not in this test')),
    spectate: () => Promise.reject(new Error('not in this test')),
  });
  const settle = async (ms: number, each?: () => void) => {
    for (let t = 0; t < ms; t += 50) {
      await clock.advanceAsync(50);
      await new Promise((r) => setTimeout(r, 0));
      each?.();
    }
  };
  return { clock, relays, network, settle };
}

function live(state: 'idle' | 'riding' | 'paused'): LiveState {
  return {
    ride: {
      state,
      elapsedS: 0,
      distanceM: 0,
      speedMps: 8,
      powerW: 210,
      power3sW: 210,
      displayPowerW: 210,
      avgPowerW: 200,
      wattsPerKg: 3,
      cadenceRpm: 88,
      heartRateBpm: 140,
      gear: 12,
      gearCount: 24,
      gradePercent: 0,
    },
    devices: { trainer: null, heartRate: null, controller: null },
    group: null,
    localName: 'Anna',
  };
}

function ctx(name: string, state: 'idle' | 'riding' | 'paused'): CompanionContext {
  return {
    name,
    rideState: state,
    mode: 'route',
    route: { name: 'Isar valley', lengthM: 23_400 },
    group: null,
    live: state === 'idle' ? null : live(state),
  };
}

function record(id: string, name: string, at: number, seed: number): PushSubscriptionRecord {
  const d = new Uint8Array(32);
  d[0] = 9;
  d[31] = seed;
  return {
    id,
    name,
    updatedAt: at,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    p256dh: toBase64Url(p256PublicKey(d)),
    auth: toBase64Url(new Uint8Array(16).fill(seed)),
  };
}

function recorder(
  answer: (r: PushSendRequest) => PushSendResult[] = (r) =>
    r.subscriptions.map((s) => ({
      id: (s as { id: string }).id,
      outcome: 'sent' as const,
      status: 201,
    })),
) {
  const sent: PushSendRequest[] = [];
  return {
    sent,
    send: (r: PushSendRequest) => {
      sent.push(structuredClone(r));
      return Promise.resolve(answer(r));
    },
  };
}

describe('telling friends’ phones', () => {
  it(
    'a phone’s subscription reaches Anna and Ben; Anna’s ride is told once, after a minute',
    { timeout: 60_000 },
    async () => {
      const { clock, relays, network, settle } = world();
      const annaPush = recorder();
      const anna = new CompanionService({
        storage: new MemoryStorage(),
        network: network('anna'),
        companionUrl: 'https://example.org/companion/',
        defaultRelays: [],
        now: clock.now,
        timers: clock.timers,
        onChange: () => {},
        push: annaPush.send,
      });
      anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
      const link = anna.view.circles[0]!.link;
      anna.setPrefs({ presence: true, allowWatch: true });
      anna.setNotifyPhones(true);
      const ben = new CompanionService({
        storage: new MemoryStorage(),
        network: network('ben'),
        companionUrl: 'https://example.org/companion/',
        defaultRelays: [],
        now: clock.now,
        timers: clock.timers,
        onChange: () => {},
        push: recorder().send,
      });
      ben.joinCircle(link);
      ben.setPrefs({ presence: true });
      const circle = parseCircleLink(link);
      if (!circle.ok) throw new Error('link');

      // Sam's phone (the companion page's engine) and Anna's own phone, both on the meeting point.
      const sam = await MeetingPoint.open(
        {
          circle: circle.circle,
          memberId: 'sam0000001',
          name: 'Sam',
          presence: { state: 'idle', since: clock.now(), phone: true },
          push: true,
        },
        { trystero: relays.moduleFor('sam'), now: clock.now, timers: clock.timers },
      );
      const annasPhone = await MeetingPoint.open(
        {
          circle: circle.circle,
          memberId: 'annaphone1',
          name: 'anna',
          presence: { state: 'idle', since: clock.now(), phone: true },
          push: true,
        },
        { trystero: relays.moduleFor('annaphone'), now: clock.now, timers: clock.timers },
      );
      const phones = [
        new PushSync({
          link: meetingPointPushLink(sam),
          role: 'phone',
          own: () => record('sam0000001', 'Sam', T0, 1),
          timers: clock.timers,
          now: clock.now,
        }),
        new PushSync({
          link: meetingPointPushLink(annasPhone),
          role: 'phone',
          own: () => record('annaphone1', 'anna', T0, 2),
          timers: clock.timers,
          now: clock.now,
        }),
      ];
      // Ben's app is closed while the phones are around.
      await settle(8_000, () => anna.update(ctx('Anna', 'idle')));
      expect(anna.view.push.phones.map((p) => [p.name, p.own])).toEqual([
        ['Sam', false],
        ['anna', true],
      ]);
      for (const p of phones) p.close();
      sam.close();
      annasPhone.close();
      await settle(25_000, () => {
        anna.update(ctx('Anna', 'idle'));
        ben.update(ctx('Ben', 'idle'));
      });
      // Ben never met Sam's phone, yet his app knows it.
      expect(ben.view.push.phones.map((p) => p.name).sort()).toEqual(['Sam', 'anna']);
      expect(ben.view.push.notify).toBe(false);

      // A short spin (30 s) is not announced.
      anna.rideStarted();
      await settle(30_000, () => anna.update(ctx('Anna', 'riding')));
      anna.update(ctx('Anna', 'idle'));
      expect(annaPush.sent).toHaveLength(0);

      // A real ride: after a minute of riding (a pause does not count), one notification.
      anna.rideStarted();
      await settle(40_000, () => anna.update(ctx('Anna', 'riding')));
      await settle(30_000, () => anna.update(ctx('Anna', 'paused')));
      expect(annaPush.sent).toHaveLength(0);
      await settle(25_000, () => anna.update(ctx('Anna', 'riding')));
      expect(annaPush.sent).toHaveLength(1);
      const req = annaPush.sent[0]!;
      expect(req.circleSecret).toBe(circle.circle.secret);
      expect(req.subscriptions.map((s) => (s as { name: string }).name)).toEqual(['Sam']);
      expect(req.payload).toMatchObject({
        name: 'Anna',
        mode: 'route',
        route: 'Isar valley',
        watch: true,
      });
      expect(req.payload.r).toMatch(/^[a-z0-9]{8,24}$/);
      await settle(200, () => anna.update(ctx('Anna', 'riding')));
      expect(anna.view.push.note).toBe('Sent to 1 phone.');
      expect(anna.view.push.lastSent).toBe('just now');
      // Resume after a pause, and a long ride: nothing more.
      await settle(5_000, () => anna.update(ctx('Anna', 'paused')));
      await settle(70_000, () => anna.update(ctx('Anna', 'riding')));
      anna.update(ctx('Anna', 'idle'));
      // A second ride within 30 minutes is not announced again.
      anna.rideStarted();
      await settle(70_000, () => anna.update(ctx('Anna', 'riding')));
      expect(annaPush.sent).toHaveLength(1);
      expect(anna.view.push.note).toMatch(/less than 30 minutes/);
      // The VAPID key every member derives is the one phones subscribe with.
      const keys = await circleVapidKeys(circle.circle.secret);
      expect(keys.publicKey.length).toBe(65);
      anna.dispose();
      ben.dispose();
    },
  );

  it(
    'a gone subscription (410) is forgotten here and the removal reaches the other app',
    { timeout: 60_000 },
    async () => {
      const { clock, relays, network, settle } = world();
      const push = recorder((r) =>
        r.subscriptions.map((s) => ({
          id: (s as { id: string }).id,
          outcome: 'gone' as const,
          status: 410,
        })),
      );
      const storage = new MemoryStorage();
      const make = (
        who: string,
        store: MemoryStorage,
        send?: (r: PushSendRequest) => Promise<PushSendResult[]>,
      ) =>
        new CompanionService({
          storage: store,
          network: network(who),
          companionUrl: 'https://example.org/companion/',
          defaultRelays: [],
          now: clock.now,
          timers: clock.timers,
          onChange: () => {},
          push: send ?? null,
        });
      const anna = make('anna', storage, push.send);
      anna.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
      const link = anna.view.circles[0]!.link;
      anna.setPrefs({ presence: true });
      anna.setNotifyPhones(true);
      const ben = make('ben', new MemoryStorage(), recorder().send);
      ben.joinCircle(link);
      ben.setPrefs({ presence: true });
      const circle = parseCircleLink(link);
      if (!circle.ok) throw new Error('link');
      const sam = await MeetingPoint.open(
        {
          circle: circle.circle,
          memberId: 'sam0000001',
          name: 'Sam',
          presence: { state: 'idle', since: clock.now(), phone: true },
          push: true,
        },
        { trystero: relays.moduleFor('sam'), now: clock.now, timers: clock.timers },
      );
      const phone = new PushSync({
        link: meetingPointPushLink(sam),
        role: 'phone',
        own: () => record('sam0000001', 'Sam', T0, 1),
        timers: clock.timers,
        now: clock.now,
      });
      const both = () => {
        anna.update(ctx('Anna', 'riding'));
        ben.update(ctx('Ben', 'idle'));
      };
      await settle(10_000, both);
      phone.close();
      sam.close();
      expect(ben.view.push.phones.map((p) => p.name)).toEqual(['Sam']);
      anna.rideStarted();
      await settle(65_000, both);
      expect(push.sent).toHaveLength(1);
      await settle(35_000, both);
      expect(anna.view.push.phones).toEqual([]);
      expect(anna.view.push.note).toMatch(/Could not reach/);
      expect(ben.view.push.phones).toEqual([]);
      // Persisted: a restarted app still knows (it is a removal now, not a phone).
      anna.dispose();
      const again = make('anna2', storage, push.send);
      expect(again.view.push.phones).toEqual([]);
      expect(again.view.push.notify).toBe(true);
      again.dispose();
      ben.dispose();
    },
  );

  it('the browser version cannot send: the switch is unavailable with a reason', () => {
    const clock = new FakeClock(T0);
    const s = new CompanionService({
      storage: new MemoryStorage(),
      network: world().network('x'),
      companionUrl: 'https://example.org/companion/',
      defaultRelays: [],
      now: clock.now,
      onChange: () => {},
    });
    s.createCircle('Crew', { useOwnServer: false, signallingUrl: '', relayUrls: [] });
    expect(s.view.push).toMatchObject({
      available: false,
      unavailable: PUSH_UNAVAILABLE_IN_BROWSER,
    });
    s.dispose();
  });
});
