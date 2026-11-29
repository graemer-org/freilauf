import { describe, expect, it } from 'vitest';
import { generateCircleSecret } from './circle';
import {
  decodeMeetingPointMessage,
  encodePresence,
  MAX_PRESENCE_MESSAGE_BYTES,
  MeetingPoint,
  PRESENCE_EXPIRE_MS,
  sanitizePresence,
  type LocalPresence,
  type MeetingPointDeps,
} from './presence';
import { buildInviteLink, generateInviteSecret } from './roomCode';
import {
  FakeClock,
  FakeRtcNetwork,
  FakeTrysteroNetwork,
  InMemorySignallingHub,
  TEST_TRANSPORTS,
  type TestTransportKind,
} from './testing';
import { CIRCLE_APP_ID } from './transports/relay';

const ROOM = 'ABCDEF';
const INVITE = buildInviteLink(ROOM, generateInviteSecret(ROOM));

describe('presence wire format', () => {
  const base = { id: 'member0001', name: 'Anna', state: 'riding' as const, forS: 125 };

  it('round-trips a full record', () => {
    const p = {
      ...base,
      mode: 'route' as const,
      route: { name: 'Alpe du Zwolf', lengthM: 12_300 },
      invite: INVITE,
      join: true,
      watch: true,
    };
    const raw = encodePresence(p);
    expect(raw.length).toBeLessThanOrEqual(MAX_PRESENCE_MESSAGE_BYTES);
    expect(decodeMeetingPointMessage(raw)).toEqual({ t: 'presence', p });
  });

  it('ignores other versions, kinds and junk', () => {
    const raw = JSON.parse(encodePresence(base)) as Record<string, unknown>;
    expect(decodeMeetingPointMessage(JSON.stringify({ ...raw, v: 2 }))).toBeNull();
    expect(decodeMeetingPointMessage(JSON.stringify({ ...raw, t: 'chalk' }))).toBeNull();
    expect(decodeMeetingPointMessage('{')).toBeNull();
    expect(decodeMeetingPointMessage(42)).toBeNull();
    expect(decodeMeetingPointMessage(`{"v":1,"t":"presence","p":{"id":"x"}}`)).toBeNull();
    expect(decodeMeetingPointMessage(`{"v":1,"t":"watch-req"}`)).toEqual({ t: 'watch-req' });
    expect(decodeMeetingPointMessage(`{"v":1,"t":"auth","mac":"short"}`)).toBeNull();
    // Over the size limit: dropped unread.
    const big = JSON.stringify({ v: 1, t: 'presence', p: { ...base, pad: 'x'.repeat(1100) } });
    expect(decodeMeetingPointMessage(big)).toBeNull();
  });

  it('bounds and sanitises every field; unknown values are dropped, not trusted', () => {
    expect(
      sanitizePresence({
        id: 'member0001',
        name: '\u0000<img src=x onerror=alert(1)>‮ and a very long tail',
        state: 'flying',
        forS: 1e12,
        mode: 'teleport',
        route: { name: 'x', lengthM: -5 },
        invite: 'https://evil.example/#c=1',
        join: 'yes',
        watch: true,
        extra: { nested: true },
      }),
    ).toEqual({
      id: 'member0001',
      name: '<img src=x onerror=alert',
      state: 'idle',
      forS: 0,
      watch: true,
    });
    // Mode and route only while riding; forS rounded; invites rebuilt from their parts.
    expect(
      sanitizePresence({
        ...base,
        forS: 12.6,
        mode: 'rumble',
        route: { name: 'Loop', lengthM: 999.6 },
        invite: INVITE.toLowerCase(),
      }),
    ).toEqual({
      ...base,
      forS: 13,
      mode: 'rumble',
      route: { name: 'Loop', lengthM: 1000 },
      invite: INVITE,
    });
    expect(sanitizePresence({ ...base, state: 'idle', mode: 'route' })).toEqual({
      ...base,
      state: 'idle',
    });
    expect(sanitizePresence({ ...base, id: 'BAD ID' })).toBeNull();
    expect(sanitizePresence({ ...base, name: '\u0000' })).toBeNull();
    expect(sanitizePresence([])).toBeNull();
  });

  it('drops the optional parts rather than exceed the size limit', () => {
    const raw = encodePresence({
      ...base,
      name: 'A'.repeat(24),
      route: { name: 'R'.repeat(48), lengthM: 1 },
      invite: INVITE,
    });
    expect(raw.length).toBeLessThanOrEqual(MAX_PRESENCE_MESSAGE_BYTES);
  });
});

/** Meeting points on one fake network (relays or own server + fake WebRTC). */
function network(kind: TestTransportKind, clock: FakeClock) {
  const hub = new InMemorySignallingHub();
  const rtc = new FakeRtcNetwork({ seed: 3, timers: clock.timers });
  const relays = new FakeTrysteroNetwork({ seed: 3, timers: clock.timers, now: clock.now });
  const deps = (peerId: string): MeetingPointDeps =>
    kind === 'relays'
      ? { trystero: relays.moduleFor(peerId), timers: clock.timers, now: clock.now }
      : {
          signalling: hub.createChannel(peerId),
          createPeerConnection: rtc.createPeerConnection,
          timers: clock.timers,
          now: clock.now,
        };
  return { hub, rtc, relays, deps };
}

const idle = (since: number): LocalPresence => ({ state: 'idle', since });

describe.each(TEST_TRANSPORTS)('MeetingPoint (%s)', (kind) => {
  const secret = generateCircleSecret();
  const circle = { name: 'Crew', secret };

  async function settle(clock: FakeClock, ms = 1500) {
    // Proofs are computed with Web Crypto (real promises): let them resolve between steps.
    for (let t = 0; t < ms; t += 50) {
      await clock.advanceAsync(50);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  it('members see each other, with state, duration and invite; leaving removes them', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 1, 18));
    const net = network(kind, clock);
    const t0 = clock.now();
    const anna = await MeetingPoint.open(
      {
        circle,
        memberId: 'anna000001',
        name: 'Anna',
        presence: {
          state: 'riding',
          since: t0 - 600_000,
          mode: 'group',
          invite: INVITE,
          join: true,
          watch: true,
        },
      },
      net.deps('peer-a'),
    );
    const ben = await MeetingPoint.open(
      { circle, memberId: 'ben0000001', name: 'Ben', presence: { ...idle(t0), phone: true } },
      net.deps('peer-b'),
    );
    expect(anna.transport).toBe(kind);
    if (kind === 'relays') {
      expect(net.relays.configs.every((c) => c.config.appId === CIRCLE_APP_ID)).toBe(true);
      // The relays see neither the secret nor the circle name as room id.
      expect(net.relays.configs[0]!.roomId).toMatch(/^[0-9a-f]{32}$/);
    }
    await settle(clock);
    const seenByBen = ben.getMembers();
    expect(seenByBen).toHaveLength(1);
    expect(seenByBen[0]).toMatchObject({
      id: 'anna000001',
      name: 'Anna',
      state: 'riding',
      mode: 'group',
      invite: INVITE,
      join: true,
      watch: true,
    });
    // Riding for 10 minutes, on the receiver's clock.
    expect(Math.abs(seenByBen[0]!.since - (t0 - 600_000))).toBeLessThan(2_000);
    expect(anna.getMembers()).toMatchObject([{ id: 'ben0000001', name: 'Ben', phone: true }]);

    // A change goes out at once (within the 1 s spacing), not only with the 5 s announcement.
    ben.setPresence({ state: 'riding', since: clock.now(), mode: 'free', watch: true });
    await settle(clock, 1200);
    expect(anna.getMembers()[0]).toMatchObject({ state: 'riding', mode: 'free' });

    ben.close();
    await settle(clock, 500);
    expect(anna.getMembers()).toEqual([]);
    anna.close();
  });

  it('forgets a member that stops announcing (timeout) and relays a watch request', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 1, 18));
    const net = network(kind, clock);
    const anna = await MeetingPoint.open(
      { circle, memberId: 'anna000001', name: 'Anna', presence: idle(clock.now()) },
      net.deps('peer-a'),
    );
    const ben = await MeetingPoint.open(
      { circle, memberId: 'ben0000001', name: 'Ben', presence: idle(clock.now()) },
      net.deps('peer-b'),
    );
    await settle(clock);
    const requests: string[] = [];
    anna.onWatchRequest((r) => requests.push(`${r.name}:${r.memberId}`));
    expect(ben.requestWatch('anna000001')).toBe(true);
    expect(ben.requestWatch('nobody0001')).toBe(false);
    // A flood of requests: at most two get through (bursts of 2 per 10 s).
    for (let i = 0; i < 5; i++) ben.requestWatch('anna000001');
    await settle(clock, 300);
    expect(requests).toEqual(['Ben:ben0000001', 'Ben:ben0000001']);

    // Seen "now", expired 20 s after the last announcement.
    const last = anna.getMembers()[0]!.lastSeenAt;
    expect(anna.getMembers(last + PRESENCE_EXPIRE_MS - 1)).toHaveLength(1);
    expect(anna.getMembers(last + PRESENCE_EXPIRE_MS + 1)).toEqual([]);
    anna.close();
    ben.close();
  });

  it('a peer without the secret learns nothing', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 1, 18));
    const net = network(kind, clock);
    const anna = await MeetingPoint.open(
      {
        circle,
        memberId: 'anna000001',
        name: 'Anna',
        presence: { state: 'riding', since: clock.now(), invite: INVITE, join: true },
      },
      net.deps('peer-a'),
    );
    if (kind === 'relays') {
      // Another secret: another room (and the handshake could not be decrypted anyway).
      const eve = await MeetingPoint.open(
        {
          circle: { name: 'Crew', secret: generateCircleSecret() },
          memberId: 'eve0000001',
          name: 'Eve',
          presence: idle(clock.now()),
        },
        net.deps('peer-e'),
      );
      await settle(clock, 6000);
      expect(eve.getMembers()).toEqual([]);
      eve.close();
    } else {
      // Own server: someone who guessed the room joins it, but has no proof.
      const channel = net.hub.createChannel('peer-e');
      const { circleRooms } = await import('./circle');
      const { PeerMesh } = await import('./mesh');
      const mesh = new PeerMesh({
        signalling: channel,
        createPeerConnection: net.rtc.createPeerConnection,
        timers: clock.timers,
      });
      const got: string[] = [];
      mesh.on('message', (m) => got.push(m.data));
      mesh.on('status', ({ peerId, status }) => {
        if (status === 'connected') {
          mesh.send(peerId, JSON.stringify({ v: 1, t: 'auth', mac: 'A'.repeat(22) }));
          mesh.send(
            peerId,
            JSON.stringify({
              v: 1,
              t: 'presence',
              p: { id: 'eve0000001', name: 'Eve', state: 'idle', forS: 0 },
            }),
          );
        }
      });
      await channel.join((await circleRooms(secret)).signallingRoom, 'member');
      await settle(clock, 6000);
      expect(anna.getMembers()).toEqual([]);
      expect(got.some((m) => m.includes('"presence"'))).toBe(false);
      expect(got.some((m) => m.includes('freilauf://join'))).toBe(false);
      mesh.close();
      channel.leave();
    }
    anna.close();
  });
});

describe.each(TEST_TRANSPORTS)('chalk messages over the meeting point (%s)', (kind) => {
  const secret = generateCircleSecret();
  const circle = { name: 'Crew', secret };

  async function settle(clock: FakeClock, ms = 1500) {
    for (let t = 0; t < ms; t += 50) {
      await clock.advanceAsync(50);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  it('apps that speak it reconcile; an app without it keeps working and never gets them', async () => {
    const { ChalkBook, bookSyncStore, draftChalk } = await import('./chalk');
    const { ChalkSync, chalkBatches } = await import('./chalkSync');
    const { meetingPointChalkLink } = await import('./presence');
    const clock = new FakeClock(Date.UTC(2026, 10, 29, 18));
    const net = network(kind, clock);
    const open = (memberId: string, name: string, peer: string, chalk: boolean) =>
      MeetingPoint.open(
        { circle, memberId, name, presence: idle(clock.now()), chalk },
        net.deps(peer),
      );
    const anna = await open('anna000001', 'Anna', 'peer-a', true);
    const ben = await open('ben0000001', 'Ben', 'peer-b', true);
    const old = await open('old0000001', 'Olga', 'peer-o', false);
    const books = [new ChalkBook(null, clock.now()), new ChalkBook(null, clock.now())];
    const syncs = [anna, ben].map(
      (mp, i) =>
        new ChalkSync({
          link: meetingPointChalkLink(mp),
          store: bookSyncStore(books[i]!, 'c1'),
          role: 'member',
          timers: clock.timers,
          now: clock.now,
        }),
    );
    const d = draftChalk(
      { routeId: 'builtin-rolling-loop', atM: 250, text: 'Auf geht’s!' },
      { name: 'Anna', memberId: 'anna000001' },
      clock.now(),
    );
    if (!d.ok) throw new Error('draft');
    books[0]!.addOwn('c1', d.message, clock.now());
    syncs[0]!.poke();
    await settle(clock, 6000);
    expect(books[1]!.get(d.message.id)?.m.text).toBe('Auf geht’s!');
    // Everyone still sees everyone; the old app is just not a chalk peer.
    expect(old.getMembers().map((m) => m.name)).toEqual(['Anna', 'Ben']);
    expect(anna.getMembers().find((m) => m.name === 'Olga')?.chalk).toBeUndefined();
    expect(anna.getMembers().find((m) => m.name === 'Ben')?.chalk).toBe(1);
    expect(
      meetingPointChalkLink(anna)
        .peers()
        .map((p) => p.name),
    ).toEqual(['Ben']);
    const olga = anna.getMembers().find((m) => m.name === 'Olga')!;
    expect(anna.sendChalk(olga.peerId, chalkBatches([d.message])[0]!)).toBe(false);
    for (const s of syncs) s.close();
    for (const mp of [anna, ben, old]) mp.close();
  });
});

describe('old apps and chalk messages', () => {
  it('the meeting-point decoder of step 1 ignores every chalk message type', async () => {
    const { chalkBatches, catalogueMessages } = await import('./chalkSync');
    const record = {
      v: 1 as const,
      id: 'abcdefghij1234',
      routeId: 'builtin-rolling-loop',
      atM: 5,
      text: 'Hi',
      author: 'Anna',
      authorId: 'anna000001',
      createdAt: Date.now(),
    };
    const samples = [
      `{"v":1,"t":"chalk-sum","d":"${'0'.repeat(128)}","n":0}`,
      '{"v":1,"t":"chalk-ids","b":0,"i":0,"last":true,"ids":[]}',
      '{"v":1,"t":"chalk-ack","ids":["abcdefghij1234"]}',
      ...chalkBatches([record]),
      ...catalogueMessages([
        { id: 'builtin-rolling-loop', name: 'Loop', lengthM: 12_000, loop: true, profile: [1, 2] },
      ]),
    ];
    for (const raw of samples) expect(decodeMeetingPointMessage(raw)).toBeNull();
  });
});
