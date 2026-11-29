/**
 * The desktop app as a Web Push application server (ADR 0015):
 *
 * - RFC 8291 Appendix A: the encryption reproduces the RFC's body byte for byte, and an
 *   independent Web Crypto decryption recovers its plaintext;
 * - ES256 signatures: DER ↔ raw conversion, checked against Node's ieee-p1363 encoding;
 * - RFC 8292: the VAPID JWT's structure and a signature that Web Crypto verifies with the
 *   circle's public key; the key derivation recomputed with Node's own HKDF and ECDH;
 * - PushSender against a fake local push service that checks VAPID and decrypts the body with
 *   the test subscription's keys; 404/410, 429/5xx, timeouts, the endpoint allowlist.
 */
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { circlePushTag, circleVapidKeys, generateCircleSecret } from '@freilauf/p2p';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decryptPushBody,
  makeTestSubscription,
  startFakePushService,
  verifyVapid,
  type FakePushService,
} from '../../e2e/fakePushService';
import {
  derToRawSignature,
  encryptPushPayload,
  isAllowedPushTarget,
  PushSender,
  rawToDerSignature,
  vapidAuthorization,
  vapidJwt,
  vapidKeyObject,
} from './webPush';

const b = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));

// RFC 8291 Appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

function uaJwk(): JsonWebKey {
  const pub = b(RFC.uaPublic);
  return {
    kty: 'EC',
    crv: 'P-256',
    d: RFC.uaPrivate,
    x: Buffer.from(pub.subarray(1, 33)).toString('base64url'),
    y: Buffer.from(pub.subarray(33)).toString('base64url'),
  };
}

describe('RFC 8291 message encryption', () => {
  it('reproduces the Appendix A body byte for byte', () => {
    const body = encryptPushPayload(
      Buffer.from(RFC.plaintext),
      { p256dh: RFC.uaPublic, auth: RFC.auth },
      {
        salt: b(RFC.salt),
        serverKeys: { privateKey: b(RFC.asPrivate), publicKey: b(RFC.asPublic) },
      },
    );
    expect(body.toString('base64url')).toBe(RFC.body);
  });

  it('the Appendix A body decrypts with Web Crypto (the browser side)', async () => {
    expect(
      await decryptPushBody(b(RFC.body), {
        p256dh: RFC.uaPublic,
        auth: RFC.auth,
        privateJwk: uaJwk(),
      }),
    ).toBe(RFC.plaintext);
  });

  it('fresh keys and salt per message, decryptable by the subscriber only', async () => {
    const sub = await makeTestSubscription('http://127.0.0.1/push/x', 'phone0001');
    const a = encryptPushPayload(Buffer.from('{"hi":1}'), sub);
    const c = encryptPushPayload(Buffer.from('{"hi":1}'), sub);
    expect(a.subarray(0, 16).equals(c.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(c.subarray(21, 86))).toBe(false);
    expect(await decryptPushBody(a, sub)).toBe('{"hi":1}');
    const other = await makeTestSubscription('http://127.0.0.1/push/y', 'phone0002');
    await expect(decryptPushBody(a, { ...other, p256dh: sub.p256dh })).rejects.toThrow();
    expect(() => encryptPushPayload(Buffer.alloc(4000), sub)).toThrow(/too large/);
    expect(() => encryptPushPayload(Buffer.from('x'), { ...sub, auth: 'AAAA' })).toThrow();
  });
});

describe('ES256 signatures', () => {
  it('DER ↔ raw match Node’s ieee-p1363 encoding (including short r and s)', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    let sawShort = false;
    for (let i = 0; i < 3000; i++) {
      const data = Buffer.from(`message ${i}`);
      const der = crypto.sign('sha256', data, privateKey);
      const raw = derToRawSignature(der);
      expect(raw.length).toBe(64);
      expect(rawToDerSignature(raw).equals(der)).toBe(true);
      expect(
        crypto.verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw),
      ).toBe(true);
      if (raw[0] === 0 || raw[32] === 0 || der.length < 70) sawShort = true;
    }
    expect(sawShort).toBe(true);
  });

  it('refuses malformed DER', () => {
    expect(() => derToRawSignature(Buffer.from([0x31, 0]))).toThrow();
    expect(() => derToRawSignature(Buffer.from([0x30, 3, 2, 1, 1]))).toThrow();
    const long = rawToDerSignature(Buffer.alloc(64, 0xff));
    expect(() => derToRawSignature(Buffer.concat([long, Buffer.from([0])]))).toThrow();
  });
});

describe('RFC 8292 VAPID', () => {
  it('derives the circle key as defined (Node HKDF + ECDH agree with @freilauf/p2p)', async () => {
    const secret = 'AFMSX49EKRW38DJQV27CHPU7';
    const d = Buffer.from(
      crypto.hkdfSync(
        'sha256',
        Buffer.from(secret),
        Buffer.from('freilauf/push-vapid/v1'),
        Buffer.from('p256 0'),
        32,
      ),
    );
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    const keys = await circleVapidKeys(secret);
    expect(Buffer.from(keys.privateKey).equals(d)).toBe(true);
    expect(Buffer.from(keys.publicKey).equals(ecdh.getPublicKey())).toBe(true);
    const tag = crypto
      .createHash('sha256')
      .update(`freilauf/push-circle/v1:${secret}`)
      .digest('hex')
      .slice(0, 16);
    expect(await circlePushTag(secret)).toBe(tag);
  });

  it('a JWT with aud, exp ≤ 24 h and a generic sub, verifiable with the circle public key', async () => {
    const keys = await circleVapidKeys(generateCircleSecret());
    const now = Date.UTC(2026, 10, 29, 18);
    const jwt = vapidJwt('https://fcm.googleapis.com', keys, now);
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    expect(JSON.parse(Buffer.from(c!, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: now / 1000 + 12 * 3600,
      sub: 'https://github.com/graemer-org/freilauf',
    });
    expect(Buffer.from(s!, 'base64url').length).toBe(64);
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, now);
    const k = Buffer.from(keys.publicKey).toString('base64url');
    const check = await verifyVapid(header, 'https://fcm.googleapis.com', k, now);
    expect(check.key).toBe(k);
    // Another circle's key does not verify it.
    const other = await circleVapidKeys(generateCircleSecret());
    const forged = header.replace(k, Buffer.from(other.publicKey).toString('base64url'));
    await expect(verifyVapid(forged, 'https://fcm.googleapis.com', null, now)).rejects.toThrow(
      /signature/,
    );
    // The Node key object is the same key (x, y from the derivation).
    const jwk = vapidKeyObject(keys).export({ format: 'jwk' });
    expect(jwk.x).toBe(Buffer.from(keys.publicKey.subarray(1, 33)).toString('base64url'));
  });
});

describe('the endpoint allowlist in main', () => {
  it('only https on known push services, or the exact test origin', () => {
    expect(isAllowedPushTarget('https://fcm.googleapis.com/fcm/send/x')).toBe(true);
    expect(isAllowedPushTarget('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushTarget('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isAllowedPushTarget('https://db5p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isAllowedPushTarget('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushTarget('https://fcm.googleapis.com:444/x')).toBe(false);
    expect(isAllowedPushTarget('https://example.com/x')).toBe(false);
    expect(isAllowedPushTarget('http://127.0.0.1:5555/push/x')).toBe(false);
    expect(isAllowedPushTarget('http://127.0.0.1:5555/push/x', 'http://127.0.0.1:5555')).toBe(true);
    expect(isAllowedPushTarget('http://127.0.0.1:5556/push/x', 'http://127.0.0.1:5555')).toBe(
      false,
    );
  });
});

describe('PushSender against a fake push service', () => {
  let svc: FakePushService | null = null;
  afterEach(async () => {
    await svc?.close();
    svc = null;
  });

  const payload = {
    name: 'Anna',
    mode: 'route' as const,
    route: 'Isar valley',
    since: Date.UTC(2026, 10, 29, 18),
    r: 'anna000001',
    watch: true as const,
  };

  async function setup(n = 1) {
    svc = await startFakePushService();
    const secret = generateCircleSecret();
    const keys = await circleVapidKeys(secret);
    svc.expectKey(Buffer.from(keys.publicKey).toString('base64url'));
    const subs = [];
    for (let i = 0; i < n; i++) {
      const s = await makeTestSubscription(svc.endpoint(`p${i}`), `phone000${i}`);
      svc.add({ ...s, id: `p${i}` });
      subs.push(s);
    }
    const records = subs.map((s, i) => ({
      id: s.id,
      name: `Friend ${i}`,
      updatedAt: Date.now(),
      endpoint: s.endpoint,
      p256dh: s.p256dh,
      auth: s.auth,
    }));
    const logs: string[] = [];
    const sender = new PushSender({
      fetch: (url, init) => fetch(url, init),
      log: (m) => logs.push(m),
      testOrigin: svc.origin,
    });
    return { secret, subs, records, sender, logs, svc };
  }

  it('delivers a VAPID-signed push the phone can decrypt, with the right content and headers', async () => {
    const { secret, records, sender, svc: s } = await setup(2);
    const results = await sender.send({ circleSecret: secret, subscriptions: records, payload });
    expect(results).toEqual([
      { id: 'phone0000', outcome: 'sent', status: 201 },
      { id: 'phone0001', outcome: 'sent', status: 201 },
    ]);
    expect(s.received.map((r) => [r.ok, r.error])).toEqual([
      [true, undefined],
      [true, undefined],
    ]);
    const got = s.received[0]!;
    expect(got.payload).toEqual({
      v: 1,
      type: 'riding',
      ...payload,
      c: await circlePushTag(secret),
    });
    expect(got.headers['ttl']).toBe('1200');
    expect(got.headers['urgency']).toBe('normal');
    expect(got.headers['topic']).toBe('anna000001');
    expect(got.headers['content-type']).toBe('application/octet-stream');
    expect(got.vapid?.claims.aud).toBe(s.origin);
    expect(got.bodyBytes).toBeLessThan(400);
  });

  it('404/410 → gone; 429 → backs off that service with Retry-After; 5xx too; nothing retried', async () => {
    const { secret, records, sender, svc: s } = await setup(3);
    s.respond('p0', 410);
    s.respond('p1', 404);
    s.respond('p2', 429, { 'Retry-After': '120' });
    const first = await sender.send({ circleSecret: secret, subscriptions: records, payload });
    expect(first.map((r) => [r.outcome, r.status])).toEqual([
      ['gone', 410],
      ['gone', 404],
      ['backoff', 429],
    ]);
    // The same service is left alone now: no request at all.
    const before = s.received.length;
    const second = await sender.send({
      circleSecret: secret,
      subscriptions: [records[2]],
      payload,
    });
    expect(second).toEqual([{ id: 'phone0002', outcome: 'backoff' }]);
    expect(s.received.length).toBe(before);
  });

  it('5xx backs off, a timeout fails, one request at a time', async () => {
    const slow = createServer(() => undefined); // never answers
    await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
    const addr = slow.address();
    const origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    const sub = await makeTestSubscription(`${origin}/push/x`, 'phone0001');
    const sender = new PushSender({
      fetch: (u, i) => fetch(u, i),
      testOrigin: origin,
      timeoutMs: 300,
    });
    const rec = {
      id: sub.id,
      name: 'Sam',
      updatedAt: Date.now(),
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
    };
    const res = await sender.send({
      circleSecret: generateCircleSecret(),
      subscriptions: [rec],
      payload,
    });
    expect(res).toEqual([{ id: 'phone0001', outcome: 'failed' }]);
    slow.closeAllConnections();
    await new Promise((r) => slow.close(r));

    let active = 0;
    let maxActive = 0;
    const calls: number[] = [];
    const fake = new PushSender({
      fetch: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        calls.push(Date.now());
        await new Promise((r) => setTimeout(r, 20));
        active--;
        return { status: 503, headers: { get: () => null } };
      },
    });
    const real = { ...rec, endpoint: 'https://fcm.googleapis.com/fcm/send/abc' };
    const real2 = {
      ...rec,
      id: 'phone0002',
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x',
    };
    const [a, c] = await Promise.all([
      fake.send({ circleSecret: generateCircleSecret(), subscriptions: [real, real2], payload }),
      fake.send({ circleSecret: generateCircleSecret(), subscriptions: [real], payload }),
    ]);
    expect(maxActive).toBe(1);
    expect(a.map((r) => r.outcome)).toEqual(['backoff', 'backoff']);
    expect(c).toEqual([{ id: 'phone0001', outcome: 'backoff' }]);
    expect(calls).toHaveLength(2);
  });

  it('refuses endpoints off the allowlist without any request, and malformed requests', async () => {
    const calls: string[] = [];
    const sender = new PushSender({
      fetch: async (url) => {
        calls.push(url);
        return { status: 201, headers: { get: () => null } };
      },
    });
    const sub = await makeTestSubscription('http://127.0.0.1:9/push/x', 'phone0001');
    const rec = {
      id: sub.id,
      name: 'Sam',
      updatedAt: Date.now(),
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
    };
    const res = await sender.send({
      circleSecret: generateCircleSecret(),
      subscriptions: [
        rec,
        { ...rec, id: 'phone0002', endpoint: 'https://evil.example/x' },
        { junk: true },
      ],
      payload,
    });
    expect(res.map((r) => r.outcome)).toEqual(['refused', 'refused', 'refused']);
    expect(calls).toEqual([]);
    await expect(
      sender.send({ circleSecret: 'nope', subscriptions: [], payload }),
    ).rejects.toThrow();
    await expect(
      sender.send({
        circleSecret: generateCircleSecret(),
        subscriptions: new Array(51).fill(rec),
        payload,
      }),
    ).rejects.toThrow();
    await expect(
      sender.send({
        circleSecret: generateCircleSecret(),
        subscriptions: [],
        payload: { ...payload, mode: 'x' },
      }),
    ).rejects.toThrow();
    // A failed request does not block the queue.
    expect(
      await sender.send({ circleSecret: generateCircleSecret(), subscriptions: [], payload }),
    ).toEqual([]);
  });
});
