/**
 * A fake Web Push service for tests (the sandbox reaches no real push service): an HTTP server
 * that accepts `POST /push/<id>` like FCM, Mozilla or Apple would, and checks what a real one
 * checks — and what the phone's browser does after it:
 *
 * - the VAPID header (RFC 8292): `vapid t=<JWT>, k=<key>`, `k` equal to the circle's public key,
 *   the ES256 signature valid for that key, `aud` = this server's origin, `exp` in the next 24 h,
 *   `sub` an https: or mailto: URI;
 * - the body (RFC 8291 / 8188 aes128gcm) decrypted with the test subscription's private key and
 *   auth secret, the padding delimiter checked;
 * - TTL, Urgency and Content-Encoding headers.
 *
 * Everything here uses Web Crypto (HKDF, ECDH, ECDSA, AES-GCM), independently of the
 * implementation under test (Node's createECDH/createHmac/createCipheriv/sign), so a passing test
 * shows the two interoperate in both directions. Used by the main-process unit test and the e2e
 * test.
 */
import http from 'node:http';

const subtle = globalThis.crypto.subtle;

const b64u = (bytes: ArrayBuffer | Uint8Array): string =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url');
const unb64u = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(s, 'base64url'));

/** What a browser holds for one subscription: its keys, and the JSON it would hand to the page. */
export interface TestSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  privateJwk: JsonWebKey;
}

/** A fresh browser-side key pair and auth secret, as `pushManager.subscribe` would create. */
export async function makeTestSubscription(
  endpoint: string,
  id: string,
): Promise<TestSubscription> {
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const raw = await subtle.exportKey('raw', pair.publicKey);
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return {
    id,
    endpoint,
    p256dh: b64u(raw),
    auth: b64u(auth),
    privateJwk: await subtle.exportKey('jwk', pair.privateKey),
  };
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8),
  );
}

const text = (s: string) => new TextEncoder().encode(s);
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** Decrypts an aes128gcm Web Push body (RFC 8291 §3.4) as the receiving browser would. */
export async function decryptPushBody(
  body: Uint8Array,
  sub: { p256dh: string; auth: string; privateJwk: JsonWebKey },
): Promise<string> {
  if (body.length < 21 + 65 + 17) throw new Error('body too short');
  const salt = new Uint8Array(body.subarray(0, 16));
  const rs = Buffer.from(body.subarray(16, 20)).readUInt32BE(0);
  const idlen = body[20]!;
  if (idlen !== 65) throw new Error(`keyid length ${idlen}`);
  const asPublic = new Uint8Array(body.subarray(21, 21 + idlen));
  const ciphertext = new Uint8Array(body.subarray(21 + idlen));
  if (ciphertext.length > rs) throw new Error('more than one record');
  const uaPublic = unb64u(sub.p256dh);
  const priv = await subtle.importKey(
    'jwk',
    sub.privateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  const pub = await subtle.importKey(
    'raw',
    asPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
  const ikm = await hkdf(
    unb64u(sub.auth),
    ecdh,
    concat(text('WebPush: info\0'), uaPublic, asPublic),
    32,
  );
  const cek = await hkdf(salt, ikm, text('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, text('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, ciphertext),
  );
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  if (end < 0 || plain[end] !== 2)
    throw new Error('bad padding delimiter (expected the last record)');
  return new TextDecoder().decode(plain.subarray(0, end));
}

export interface VapidCheck {
  header: { typ?: string; alg?: string };
  claims: { aud?: string; exp?: number; sub?: string };
  key: string;
}

/** Verifies `Authorization: vapid t=…, k=…` (RFC 8292) for `origin`; throws when anything is off. */
export async function verifyVapid(
  authorization: string | undefined,
  origin: string,
  expectedKey: string | null,
  nowMs = Date.now(),
): Promise<VapidCheck> {
  const m = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(
    authorization ?? '',
  );
  if (!m) throw new Error(`malformed Authorization: ${authorization}`);
  const [jwt, key] = [m[1]!, m[2]!];
  if (expectedKey !== null && key !== expectedKey) throw new Error('k is not the circle key');
  const [h, c, s] = jwt.split('.') as [string, string, string];
  const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as VapidCheck['header'];
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as VapidCheck['claims'];
  if (header.typ !== 'JWT' || header.alg !== 'ES256') throw new Error('bad JWT header');
  if (claims.aud !== origin) throw new Error(`aud ${claims.aud} is not ${origin}`);
  const exp = claims.exp ?? 0;
  if (exp * 1000 <= nowMs || exp * 1000 > nowMs + 24 * 3600 * 1000) throw new Error('bad exp');
  if (!/^(https:|mailto:)/.test(claims.sub ?? '')) throw new Error('bad sub');
  const pub = await subtle.importKey(
    'raw',
    unb64u(key),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const sig = unb64u(s);
  if (sig.length !== 64) throw new Error('signature is not raw r‖s');
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, text(`${h}.${c}`));
  if (!ok) throw new Error('bad VAPID signature');
  return { header, claims, key };
}

export interface ReceivedPush {
  id: string;
  ok: boolean;
  error?: string;
  payload?: unknown;
  vapid?: VapidCheck;
  headers: http.IncomingHttpHeaders;
  bodyBytes: number;
}

export interface FakePushService {
  origin: string;
  endpoint(id: string): string;
  /** Subscriptions whose pushes can be decrypted (others are refused with 404). */
  add(sub: TestSubscription): void;
  /** Answer this subscription with a status (e.g. 410, 429) instead of 201. */
  respond(id: string, status: number, headers?: Record<string, string>): void;
  /** The circle's expected VAPID public key (base64url); null: accept any key that verifies. */
  expectKey(key: string | null): void;
  received: ReceivedPush[];
  /** Resolves with the next push for `id` (or rejects after `timeoutMs`). */
  next(id: string, timeoutMs?: number): Promise<ReceivedPush>;
  close(): Promise<void>;
}

export async function startFakePushService(): Promise<FakePushService> {
  const subs = new Map<string, TestSubscription>();
  const statuses = new Map<string, { status: number; headers: Record<string, string> }>();
  const received: ReceivedPush[] = [];
  const waiters: { id: string; resolve: (r: ReceivedPush) => void }[] = [];
  let expected: string | null = null;
  let origin = '';
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void (async () => {
        const id = /^\/push\/([^/?#]+)$/.exec(req.url ?? '')?.[1] ?? '';
        const body = new Uint8Array(Buffer.concat(chunks));
        const entry: ReceivedPush = { id, ok: false, headers: req.headers, bodyBytes: body.length };
        try {
          if (req.method !== 'POST') throw new Error(`method ${req.method}`);
          const sub = subs.get(id);
          if (!sub) {
            entry.error = 'unknown subscription';
            res.writeHead(404).end();
            return;
          }
          if (req.headers['content-encoding'] !== 'aes128gcm') throw new Error('Content-Encoding');
          const ttl = Number(req.headers['ttl']);
          if (!Number.isInteger(ttl) || ttl < 0) throw new Error('TTL missing');
          if (!['very-low', 'low', 'normal', 'high'].includes(String(req.headers['urgency'])))
            throw new Error('Urgency');
          entry.vapid = await verifyVapid(req.headers['authorization'], origin, expected);
          entry.payload = JSON.parse(await decryptPushBody(body, sub)) as unknown;
          entry.ok = true;
          const forced = statuses.get(id);
          res.writeHead(forced?.status ?? 201, forced?.headers ?? {}).end();
        } catch (e) {
          entry.error = e instanceof Error ? e.message : String(e);
          res.writeHead(400).end(entry.error);
        } finally {
          received.push(entry);
          for (const w of waiters.filter((w) => w.id === id)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(entry);
          }
        }
      })();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  return {
    origin,
    endpoint: (id) => `${origin}/push/${id}`,
    add: (sub) => void subs.set(sub.id, sub),
    respond: (id, status, headers = {}) => void statuses.set(id, { status, headers }),
    expectKey: (key) => {
      expected = key;
    },
    received,
    next: (id, timeoutMs = 10_000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`no push for ${id} within ${timeoutMs} ms`)),
          timeoutMs,
        );
        waiters.push({
          id,
          resolve: (r) => {
            clearTimeout(timer);
            resolve(r);
          },
        });
      }),
    close: () => new Promise((r) => server.close(() => r())),
  };
}
