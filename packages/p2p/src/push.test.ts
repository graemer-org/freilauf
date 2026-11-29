/**
 * The shared Web Push pieces (ADR 0015): the circle's VAPID keys, the P-256 arithmetic behind
 * them (checked against the RFC 8291 key pairs and Web Crypto), the endpoint allowlist, the
 * subscription records and their bounded set, and the "riding" payload.
 */
import { describe, expect, it } from 'vitest';
import { generateCircleSecret } from './circle';
import {
  circlePushTag,
  circleVapidKeys,
  decodeRidingPush,
  encodeRidingPush,
  fromBase64Url,
  isAcceptablePushEndpoint,
  isPushServiceHost,
  MAX_PUSH_SUBSCRIPTIONS,
  MAX_PUSH_TOMBSTONES,
  p256PublicKey,
  P256_ORDER,
  PUSH_MAX_PAYLOAD_BYTES,
  PUSH_SUBSCRIPTION_EXPIRE_MS,
  PushSubscriptions,
  pushServiceKind,
  sanitizePushSubscription,
  toBase64Url,
} from './push';

const T0 = Date.UTC(2026, 10, 29, 18);
const b64 = (s: string) => fromBase64Url(s)!;

interface JwkSubtle {
  generateKey(
    a: { name: 'ECDH'; namedCurve: 'P-256' },
    extractable: true,
    usages: string[],
  ): Promise<{ privateKey: unknown }>;
  exportKey(format: 'jwk', key: unknown): Promise<{ d: string; x: string; y: string }>;
}
const subtle = (globalThis as unknown as { crypto: { subtle: JwkSubtle } }).crypto.subtle;

/** A browser-like subscription: a real P-256 public key and a 16-byte secret. */
function fakeKeys(seed: number): { p256dh: string; auth: string } {
  const d = new Uint8Array(32);
  d[31] = seed + 1;
  d[0] = 7;
  const auth = new Uint8Array(16).fill(seed);
  return { p256dh: toBase64Url(p256PublicKey(d)), auth: toBase64Url(auth) };
}

function sub(id: string, updatedAt: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: id.slice(0, 4),
    updatedAt,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    ...fakeKeys(id.length),
    ...extra,
  };
}

describe('base64url', () => {
  it('round-trips and tolerates padding and the standard alphabet', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    }
    expect(fromBase64Url('+/8=')).toEqual(new Uint8Array([0xfb, 0xff]));
    expect(fromBase64Url('a')).toBeNull();
    expect(fromBase64Url('ab$c')).toBeNull();
  });
});

describe('P-256 public keys', () => {
  it('match the key pairs of RFC 8291 Appendix A', () => {
    expect(toBase64Url(p256PublicKey(b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw')))).toBe(
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    );
    expect(toBase64Url(p256PublicKey(b64('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94')))).toBe(
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    );
  });

  it('match Web Crypto for random keys', async () => {
    for (let i = 0; i < 5; i++) {
      const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
        'deriveBits',
      ]);
      const jwk = await subtle.exportKey('jwk', pair.privateKey);
      const pub = p256PublicKey(b64(jwk.d));
      expect(toBase64Url(pub.slice(1, 33))).toBe(jwk.x);
      expect(toBase64Url(pub.slice(33))).toBe(jwk.y);
    }
  });

  it('refuses scalars out of range', () => {
    expect(() => p256PublicKey(new Uint8Array(32))).toThrow();
    const n = new Uint8Array(32);
    let v = P256_ORDER;
    for (let i = 31; i >= 0; i--) {
      n[i] = Number(v & 255n);
      v >>= 8n;
    }
    expect(() => p256PublicKey(n)).toThrow();
    expect(() => p256PublicKey(new Uint8Array(31).fill(1))).toThrow();
  });
});

describe('the circle VAPID keys', () => {
  it('are the same for every member, differ between circles, and are valid P-256 keys', async () => {
    const secret = generateCircleSecret();
    const a = await circleVapidKeys(secret);
    const b = await circleVapidKeys(secret.toLowerCase().replace(/(.{4})/g, '$1-'));
    expect(toBase64Url(a.privateKey)).toBe(toBase64Url(b.privateKey));
    expect(a.publicKey.length).toBe(65);
    expect(a.publicKey[0]).toBe(4);
    expect(toBase64Url(a.publicKey)).toBe(toBase64Url(p256PublicKey(a.privateKey)));
    const other = await circleVapidKeys(generateCircleSecret());
    expect(toBase64Url(other.publicKey)).not.toBe(toBase64Url(a.publicKey));
  });

  it('are pinned for a fixed secret (a change would break every subscription)', async () => {
    // The main-process test recomputes these with Node's own HKDF and ECDH.
    const keys = await circleVapidKeys('AFMSX49EKRW38DJQV27CHPU7');
    expect(toBase64Url(keys.privateKey)).toBe('8cDW0hvG0hyBfmmRNtwcJFnQ0WGn6HLkUGfCjQJJMRM');
    expect(toBase64Url(keys.publicKey)).toBe(
      'BIfYyeqkKieWh5Ym9_bFA_2JWf6m7Fsgal84VRw7tpROoYYOds1y_68JD1VXtcT_YGI9pMbsOEe46lsLYKujsJ4',
    );
    expect(await circlePushTag('AFMSX49EKRW38DJQV27CHPU7')).toBe('939d219e47cef8b4');
  });
});

describe('the endpoint allowlist', () => {
  it('accepts the known push services over https only', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://web.push.apple.com/QGZ…'.replace('…', 'x'),
      'https://api.push.apple.com/3/device/x',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
      'https://wns2-par02p.notify.windows.com/w/?token=AwYAAA',
    ]) {
      expect(isAcceptablePushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://evil.example/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.example/x',
      'https://push.apple.com/x',
      'https://notpush.apple.com/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://fcm.googleapis.com/x#frag',
      'https://192.168.1.10/x',
      'ftp://fcm.googleapis.com/x',
      `https://fcm.googleapis.com/${'a'.repeat(1100)}`,
    ]) {
      expect(isAcceptablePushEndpoint(bad), bad).toBe(false);
    }
    expect(isPushServiceHost('FCM.googleapis.com')).toBe(true);
    expect(isPushServiceHost('.push.apple.com')).toBe(false);
  });

  it('accepts loopback addresses (local tests only)', () => {
    expect(isAcceptablePushEndpoint('http://127.0.0.1:4567/push/1')).toBe(true);
    expect(isAcceptablePushEndpoint('http://localhost:4567/push/1')).toBe(true);
    expect(isAcceptablePushEndpoint('http://10.0.0.1:4567/push/1')).toBe(false);
  });

  it('names the service for display', () => {
    expect(pushServiceKind('https://fcm.googleapis.com/x')).toBe('android');
    expect(pushServiceKind('https://web.push.apple.com/x')).toBe('apple');
    expect(pushServiceKind('https://updates.push.services.mozilla.com/x')).toBe('mozilla');
    expect(pushServiceKind('http://127.0.0.1:1/x')).toBe('other');
  });
});

describe('subscription records', () => {
  it('are validated field by field', () => {
    const good = sub('phone0001', T0);
    expect(sanitizePushSubscription(good, T0)).toEqual(good);
    expect(sanitizePushSubscription({ ...good, id: 'X' }, T0)).toBeNull();
    expect(sanitizePushSubscription({ ...good, name: '' }, T0)).toBeNull();
    expect(
      sanitizePushSubscription({ ...good, endpoint: 'https://evil.example/x' }, T0),
    ).toBeNull();
    expect(
      sanitizePushSubscription({ ...good, p256dh: toBase64Url(new Uint8Array(65)) }, T0),
    ).toBeNull();
    expect(
      sanitizePushSubscription({ ...good, auth: toBase64Url(new Uint8Array(8)) }, T0),
    ).toBeNull();
    expect(sanitizePushSubscription({ ...good, updatedAt: T0 + 2 * 86_400_000 }, T0)).toBeNull();
    expect(
      sanitizePushSubscription({ ...good, updatedAt: T0 - PUSH_SUBSCRIPTION_EXPIRE_MS - 1 }, T0),
    ).toBeNull();
    expect(sanitizePushSubscription({ ...good, updatedAt: 1.5 }, T0)).toBeNull();
    // Unknown fields are dropped; a long name is cut; a removal carries no endpoint.
    expect(sanitizePushSubscription({ ...good, extra: 1 }, T0)).toEqual(good);
    expect(
      sanitizePushSubscription(
        { id: 'phone0001', name: 'Sam', updatedAt: T0, removed: true, endpoint: 'x' },
        T0,
      ),
    ).toEqual({
      id: 'phone0001',
      name: 'Sam',
      updatedAt: T0,
      removed: true,
    });
  });

  it('newest per phone wins, removals travel, the digest follows the set', () => {
    const set = new PushSubscriptions();
    expect(set.merge(sub('phone0001', T0), T0)).toBe('added');
    expect(set.merge(sub('phone0001', T0), T0)).toBe('same');
    expect(set.merge(sub('phone0001', T0 - 1000), T0)).toBe('older');
    const d1 = set.digest(T0);
    expect(set.merge(sub('phone0001', T0 + 1000, { name: 'Sammy' }), T0)).toBe('updated');
    expect(set.digest(T0)).not.toBe(d1);
    expect(set.live(T0).map((r) => r.name)).toEqual(['Sammy']);
    expect(set.remove('phone0001', T0 + 2000)).toBe(true);
    expect(set.live(T0)).toEqual([]);
    expect(set.get('phone0001')?.removed).toBe(true);
    // An old copy cannot bring it back.
    expect(set.merge(sub('phone0001', T0 + 1000, { name: 'Sammy' }), T0)).toBe('older');
    // A tie between a removal and a live record: the removal wins everywhere.
    const a = new PushSubscriptions();
    const b = new PushSubscriptions();
    const live = sub('phone0002', T0);
    const gone = { id: 'phone0002', name: 'phon', updatedAt: T0, removed: true };
    a.merge(live, T0);
    a.merge(gone, T0);
    b.merge(gone, T0);
    b.merge(live, T0);
    expect(a.digest(T0)).toBe(b.digest(T0));
    expect(a.live(T0)).toEqual([]);
  });

  it('keeps at most 50 phones and 100 removals, evicting the least recently refreshed', () => {
    const set = new PushSubscriptions();
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS + 5; i++) {
      set.merge(sub(`phone${String(i).padStart(4, '0')}`, T0 - 100_000 + i), T0);
    }
    expect(set.live(T0)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(set.get('phone0000')).toBeUndefined();
    expect(set.get('phone0054')).toBeDefined();
    // One older than all of them is refused outright.
    expect(set.merge(sub('phone9999', T0 - 200_000), T0)).toBe('refused');
    for (let i = 0; i < MAX_PUSH_TOMBSTONES + 10; i++) {
      set.merge(
        {
          id: `gone${String(i).padStart(5, '0')}`,
          name: 'x',
          updatedAt: T0 - 50_000 + i,
          removed: true,
        },
        T0,
      );
    }
    expect(set.all(T0).filter((r) => r.removed)).toHaveLength(MAX_PUSH_TOMBSTONES);
    expect(set.live(T0)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
  });

  it('expire 60 days after the last refresh', () => {
    const set = new PushSubscriptions(
      [sub('phone0001', T0), sub('phone0002', T0 + 86_400_000)],
      T0,
    );
    const later = T0 + PUSH_SUBSCRIPTION_EXPIRE_MS + 1;
    expect(set.live(later).map((r) => r.id)).toEqual(['phone0002']);
    expect(set.expire(later)).toBe(true);
    expect(set.toJSON().map((r) => r.id)).toEqual(['phone0002']);
  });

  it('survive a JSON round trip', () => {
    const set = new PushSubscriptions(
      [sub('phone0001', T0), { id: 'phone0002', name: 'x', updatedAt: T0, removed: true }],
      T0,
    );
    const back = new PushSubscriptions(JSON.parse(JSON.stringify(set)) as unknown[], T0);
    expect(back.digest(T0)).toBe(set.digest(T0));
  });
});

describe('the riding payload', () => {
  const input = {
    name: 'Anna',
    mode: 'route' as const,
    route: 'Isar valley',
    since: T0,
    c: '0123456789abcdef',
    r: 'anna000001',
    watch: true as const,
  };

  it('round-trips and is small', () => {
    const raw = encodeRidingPush(input);
    expect(decodeRidingPush(raw)).toEqual({ v: 1, type: 'riding', ...input });
    expect(raw.length).toBeLessThan(300);
  });

  it('is validated: names cleaned, unknown values refused', () => {
    expect(() => encodeRidingPush({ ...input, mode: 'nap' as never })).toThrow();
    expect(() => encodeRidingPush({ ...input, c: 'nothex' })).toThrow();
    expect(decodeRidingPush(encodeRidingPush({ ...input, name: 'An‮na\n' }))?.name).toBe('Anna');
    expect(decodeRidingPush('{"v":2,"type":"riding"}')).toBeNull();
    expect(decodeRidingPush('not json')).toBeNull();
    expect(decodeRidingPush('x'.repeat(PUSH_MAX_PAYLOAD_BYTES + 1))).toBeNull();
    const noRoute = decodeRidingPush(encodeRidingPush({ ...input, route: '' }));
    expect(noRoute && 'route' in noRoute).toBe(false);
  });
});
