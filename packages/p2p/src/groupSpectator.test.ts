/**
 * Spectators and cheers in ride rooms (ADR 0013), on both transports: a spectator is never a
 * rider, sees the riders, can cheer them within the limits, and clients that know nothing about
 * spectators or cheers ignore what a spectator sends.
 */
import { describe, expect, it } from 'vitest';
import {
  CHEER_BURST,
  CHEER_REFILL_MS,
  decodeSocialMessage,
  encodeCheer,
  encodeRole,
  TokenBucket,
  CheerInbox,
} from './cheers';
import { decodeDocMessage } from './documents';
import type { IncomingCheer } from './cheers';
import type { LocalRiderState } from './group';
import { decodeStateMessage } from './riderState';
import { decodeRumbleMessage } from './rumble';
import { createTestNetwork, FakeClock, TEST_TRANSPORTS } from './testing';
import * as v2 from './testing/riderStateV2';

function local(distanceM: number, speedMps = 10): LocalRiderState {
  return { distanceM, speedMps, powerW: 200, cadenceRpm: 90, heartRateBpm: null, gear: 11 };
}

describe('cheer and role messages', () => {
  it('decode strictly; unknown kinds, roles and versions are ignored', () => {
    expect(decodeSocialMessage(encodeRole())).toEqual({ v: 1, type: 'role', role: 'spectator' });
    expect(decodeSocialMessage(encodeCheer('allez', 'abc123def'))).toEqual({
      v: 1,
      type: 'cheer',
      kind: 'allez',
      id: 'abc123def',
    });
    expect(decodeSocialMessage('{"v":1,"type":"role","role":"referee"}')).toBeNull();
    expect(decodeSocialMessage('{"v":2,"type":"cheer","kind":"clap","id":"abc123def"}')).toBeNull();
    expect(decodeSocialMessage('{"v":1,"type":"cheer","kind":"<b>","id":"abc123def"}')).toBeNull();
    expect(decodeSocialMessage('{"v":1,"type":"cheer","kind":"clap","id":"x"}')).toBeNull();
    expect(
      decodeSocialMessage(
        `{"v":1,"type":"cheer","kind":"clap","id":"abc123def","x":"${'y'.repeat(300)}"}`,
      ),
    ).toBeNull();
  });

  it('old clients ignore them: no state, Rumble or document decoder accepts them', () => {
    for (const raw of [encodeRole(), encodeCheer('clap', 'abc123def')]) {
      expect(decodeStateMessage(raw)).toBeNull();
      expect(v2.decodeStateMessage(raw)).toBeNull(); // the frozen decoder of an older release
      expect(decodeRumbleMessage(raw)).toBeNull();
      expect(decodeDocMessage(raw)).toBeNull();
    }
  });

  it('token bucket: bursts of 3, then one per 5 s', () => {
    const b = new TokenBucket();
    const t = 1_000_000;
    for (let i = 0; i < CHEER_BURST; i++) expect(b.take(t)).toBe(true);
    expect(b.take(t)).toBe(false);
    expect(b.waitMs(t)).toBe(CHEER_REFILL_MS);
    expect(b.take(t + CHEER_REFILL_MS - 1)).toBe(false);
    expect(b.take(t + CHEER_REFILL_MS)).toBe(true);
    expect(b.take(t + CHEER_REFILL_MS + 10)).toBe(false);
  });

  it('inbox drops duplicates and more than the limit per sender', () => {
    const inbox = new CheerInbox();
    const t = 5_000_000;
    expect(inbox.accept('a', 'id00001', t)).toBe(true);
    expect(inbox.accept('a', 'id00001', t)).toBe(false); // duplicate
    expect(inbox.accept('a', 'id00002', t)).toBe(true);
    expect(inbox.accept('a', 'id00003', t)).toBe(true);
    expect(inbox.accept('a', 'id00004', t)).toBe(false); // over the limit
    expect(inbox.accept('b', 'id00004', t)).toBe(true); // another sender has its own
  });
});

describe.each(TEST_TRANSPORTS)('spectators in a ride room (%s)', (kind) => {
  async function setup() {
    const clock = new FakeClock(Date.UTC(2026, 10, 1, 18));
    const net = createTestNetwork(kind, { clock, seed: 5 });
    const anna = await net.create('Anna', 'peer-a');
    const ben = await net.join(anna, 'Ben', 'peer-b');
    const sam = await net.join(anna, 'Sam', 'peer-s', { role: 'spectator' });
    anna.setLocalState({
      ...local(1200),
      route: { id: 'alpe', m: 400 },
      routeShape: { lengthM: 12_000, loop: false },
    });
    ben.setLocalState(local(1100));
    await clock.advanceAsync(2500, 50);
    return { clock, net, anna, ben, sam };
  }

  it('a spectator sends no state, is never a rider, and sees the riders', async () => {
    const { anna, ben, sam, net } = await setup();
    expect(sam.role).toBe('spectator');
    expect(sam.setLocalState(local(5000))).toBe(false);
    // Riders see each other only; the spectator is listed as watching.
    expect(anna.getRiders().map((r) => r.name)).toEqual(['Ben']);
    expect(ben.getRiders().map((r) => r.name)).toEqual(['Anna']);
    expect(anna.getSpectators()).toEqual([{ peerId: 'peer-s', name: 'Sam' }]);
    expect(ben.getSpectators().map((s) => s.name)).toEqual(['Sam']);
    // Nothing the spectator sent is a rider state.
    const fromSam = net.sentMessages().filter((m) => m.includes('"role"'));
    expect(fromSam.length).toBeGreaterThan(0);
    expect(net.sentMessages().filter((m) => decodeStateMessage(m)?.name === 'Sam')).toEqual([]);
    // The spectator sees both riders, leader first, with live numbers and Anna's route place.
    const seen = sam.getRiders();
    expect(seen.map((r) => r.name)).toEqual(['Anna', 'Ben']);
    expect(seen[0]).toMatchObject({ powerW: 200, speedMps: 10 });
    expect(seen[0]!.route?.id).toBe('alpe');
    expect(seen[0]!.route!.m).toBeGreaterThan(400);
    expect(sam.getSpectators()).toEqual([]);
  });

  it('a spectator that also sends states is still not a rider', async () => {
    const { clock, net, anna, sam } = await setup();
    // A misbehaving spectator (or a bug): its states are ignored once it said it watches.
    const fake = JSON.stringify({
      v: 1,
      type: 'state',
      state: {
        name: 'Sam',
        sentAt: clock.now(),
        distanceM: 9999,
        speedMps: 20,
        powerW: 900,
        cadenceRpm: 90,
        heartRateBpm: null,
        gear: 3,
      },
    });
    if (kind === 'relays') net.inject(sam, anna, fake);
    await clock.advanceAsync(500, 50);
    expect(anna.getRiders().map((r) => r.name)).toEqual(['Ben']);
  });

  it('cheers reach the rider once, with the sender name; limits hold', async () => {
    const { clock, anna, ben, sam } = await setup();
    const got: IncomingCheer[] = [];
    anna.onCheer((c) => got.push(c));
    const benGot: IncomingCheer[] = [];
    ben.onCheer((c) => benGot.push(c));
    expect(sam.sendCheer('peer-a', 'clap')).toEqual({ ok: true });
    expect(sam.sendCheer('peer-a', 'allez')).toEqual({ ok: true });
    expect(sam.sendCheer('peer-b', 'bell')).toEqual({ ok: true });
    // The sender's burst is spent: one more only after 5 s.
    const refused = sam.sendCheer('peer-a', 'flame');
    expect(refused).toMatchObject({ ok: false, reason: 'rate-limited' });
    expect(refused.ok ? 0 : refused.retryInMs).toBeGreaterThan(0);
    // A co-rider can cheer too; nobody can cheer a spectator or themselves.
    expect(ben.sendCheer('peer-a', 'thumbs')).toEqual({ ok: true });
    expect(ben.sendCheer('peer-s', 'clap')).toMatchObject({ ok: false, reason: 'not-a-rider' });
    expect(ben.sendCheer('peer-b', 'clap')).toMatchObject({ ok: false, reason: 'not-a-rider' });
    expect(ben.sendCheer('peer-a', 'nope' as never)).toMatchObject({
      ok: false,
      reason: 'invalid-kind',
    });
    await clock.advanceAsync(500, 50);
    expect(got.map((c) => [c.fromName, c.kind, c.fromSpectator])).toEqual([
      ['Sam', 'clap', true],
      ['Sam', 'allez', true],
      ['Ben', 'thumbs', false],
    ]);
    expect(benGot.map((c) => [c.fromName, c.kind])).toEqual([['Sam', 'bell']]);
    await clock.advanceAsync(CHEER_REFILL_MS, 100);
    expect(sam.sendCheer('peer-a', 'flame')).toEqual({ ok: true });
  });

  it('the receiver enforces the limit even if a sender ignores it', async () => {
    const { clock, net, anna, sam } = await setup();
    if (kind !== 'relays') return; // inject addresses peers on the relay fake only
    const got: IncomingCheer[] = [];
    anna.onCheer((c) => got.push(c));
    for (let i = 0; i < 10; i++)
      net.inject(sam, anna, encodeCheer('clap', `flood${String(i).padStart(4, '0')}`));
    net.inject(sam, anna, encodeCheer('clap', 'flood0000')); // a duplicate
    await clock.advanceAsync(200, 50);
    expect(got).toHaveLength(CHEER_BURST);
  });

  it('when the spectator leaves, it is gone from the watching list', async () => {
    const { clock, anna, sam } = await setup();
    sam.leave();
    await clock.advanceAsync(500, 50);
    expect(anna.getSpectators()).toEqual([]);
    expect(anna.getRiders().map((r) => r.name)).toEqual(['Ben']);
  });
});
