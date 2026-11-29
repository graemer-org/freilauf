/**
 * A small fake Nostr relay for tests (the sandbox cannot reach public relays): a WebSocket
 * server speaking NIP-01 (`EVENT` → `OK`, `REQ` → stored events + `EOSE`, then live ones,
 * `CLOSE`), with NIP-01 storage rules (regular, replaceable, ephemeral, addressable) and NIP-40
 * expiration.
 *
 * It checks every event with its **own** BIP-340 implementation (plain BigInt arithmetic below,
 * written from the BIP's reference code, not the library the app uses) and Node's SHA-256, so a
 * round trip through it proves the app's ids and signatures are what any relay expects.
 *
 * Self-contained on purpose (only `ws` and Node built-ins): the e2e tests start it as a script,
 *
 *   node packages/p2p/src/testing/fakeNostrRelay.ts [--port 0] [--log] [--seed '{"el":600,…}']
 *
 * which prints `fake-nostr-relay listening ws://127.0.0.1:<port>`; with `--log`, `event <json>`
 * for every accepted event; with `--seed` it keeps one signed "Riding now" heartbeat (content
 * merged into a default) fresh, and prints `cheer <kind> <pubkey>` for every cheer addressed to
 * it.
 */
import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';

// ─────────────────────────── BIP-340, independently ───────────────────────────

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

type Jac = [bigint, bigint, bigint]; // (X, Y, Z), infinity: Z = 0
type Aff = [bigint, bigint] | null;

const mod = (a: bigint, m = P): bigint => ((a % m) + m) % m;

function inv(a: bigint, m = P): bigint {
  let [lo, hi, x0, x1] = [mod(a, m), m, 1n, 0n];
  while (lo > 1n) {
    const q = hi / lo;
    [hi, lo] = [lo, hi - q * lo];
    [x1, x0] = [x0, x1 - q * x0];
  }
  return mod(x0, m);
}

function pow(b: bigint, e: bigint, m = P): bigint {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}

function jDouble([x, y, z]: Jac): Jac {
  if (z === 0n || y === 0n) return [0n, 1n, 0n];
  const ys = (y * y) % P;
  const s = (4n * x * ys) % P;
  const m = (3n * x * x) % P;
  const nx = mod(m * m - 2n * s);
  const ny = mod(m * (s - nx) - 8n * ys * ys);
  const nz = (2n * y * z) % P;
  return [nx, ny, nz];
}

function jAdd(a: Jac, b: Jac): Jac {
  if (a[2] === 0n) return b;
  if (b[2] === 0n) return a;
  const z1s = (a[2] * a[2]) % P;
  const z2s = (b[2] * b[2]) % P;
  const u1 = (a[0] * z2s) % P;
  const u2 = (b[0] * z1s) % P;
  const s1 = (a[1] * z2s * b[2]) % P;
  const s2 = (b[1] * z1s * a[2]) % P;
  if (u1 === u2) return s1 === s2 ? jDouble(a) : [0n, 1n, 0n];
  const h = mod(u2 - u1);
  const r = mod(s2 - s1);
  const h2 = (h * h) % P;
  const h3 = (h * h2) % P;
  const nx = mod(r * r - h3 - 2n * u1 * h2);
  const ny = mod(r * (u1 * h2 - nx) - s1 * h3);
  const nz = (h * a[2] * b[2]) % P;
  return [nx, ny, nz];
}

function toAff([x, y, z]: Jac): Aff {
  if (z === 0n) return null;
  const zi = inv(z);
  const zi2 = (zi * zi) % P;
  return [(x * zi2) % P, (y * zi2 * zi) % P];
}

function mul(pt: Aff, k: bigint): Aff {
  if (!pt) return null;
  let r: Jac = [0n, 1n, 0n];
  let a: Jac = [pt[0], pt[1], 1n];
  while (k > 0n) {
    if (k & 1n) r = jAdd(r, a);
    a = jDouble(a);
    k >>= 1n;
  }
  return toAff(r);
}

function add(a: Aff, b: Aff): Aff {
  if (!a) return b;
  if (!b) return a;
  return toAff(jAdd([a[0], a[1], 1n], [b[0], b[1], 1n]));
}

const G: Aff = [GX, GY];

const hexToBig = (h: string): bigint => BigInt(`0x${h || '0'}`);
const bigToBytes = (v: bigint): Buffer => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
const bytesToBig = (b: Uint8Array): bigint => hexToBig(Buffer.from(b).toString('hex'));

function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
}

function taggedHash(tag: string, ...parts: Uint8Array[]): Buffer {
  const t = sha256(Buffer.from(tag, 'utf8'));
  return sha256(t, t, ...parts);
}

function liftX(x: bigint): Aff {
  if (x >= P) return null;
  const c = mod(x * x * x + 7n);
  const y = pow(c, (P + 1n) / 4n);
  if ((y * y) % P !== c) return null;
  return [x, y % 2n === 0n ? y : P - y];
}

/** BIP-340 verification (any message length). */
export function bip340Verify(pubkeyHex: string, msg: Uint8Array, sigHex: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(pubkeyHex) || !/^[0-9a-fA-F]{128}$/.test(sigHex)) return false;
  const pk = liftX(hexToBig(pubkeyHex));
  if (!pk) return false;
  const r = hexToBig(sigHex.slice(0, 64));
  const s = hexToBig(sigHex.slice(64));
  if (r >= P || s >= N) return false;
  const e = mod(
    bytesToBig(taggedHash('BIP0340/challenge', bigToBytes(r), bigToBytes(pk[0]), msg)),
    N,
  );
  const R = add(mul(G, s), mul(pk, N - e));
  if (!R || R[1] % 2n !== 0n || R[0] !== r) return false;
  return true;
}

/** BIP-340 signing (the reference algorithm). Returns hex. */
export function bip340Sign(secretHex: string, msg: Uint8Array, auxHex: string): string {
  const d0 = hexToBig(secretHex);
  if (d0 <= 0n || d0 >= N) throw new Error('bad secret key');
  const Pt = mul(G, d0)!;
  const d = Pt[1] % 2n === 0n ? d0 : N - d0;
  const aux = Buffer.from(auxHex, 'hex');
  const tHash = taggedHash('BIP0340/aux', aux);
  const t = bigToBytes(d ^ bytesToBig(tHash));
  const k0 = mod(bytesToBig(taggedHash('BIP0340/nonce', t, bigToBytes(Pt[0]), msg)), N);
  if (k0 === 0n) throw new Error('bad nonce');
  const R = mul(G, k0)!;
  const k = R[1] % 2n === 0n ? k0 : N - k0;
  const e = mod(
    bytesToBig(taggedHash('BIP0340/challenge', bigToBytes(R[0]), bigToBytes(Pt[0]), msg)),
    N,
  );
  return Buffer.concat([bigToBytes(R[0]), bigToBytes(mod(k + e * d, N))]).toString('hex');
}

export function bip340PublicKey(secretHex: string): string {
  return bigToBytes(mul(G, hexToBig(secretHex))![0]).toString('hex');
}

// ─────────────────────────── NIP-01 events ───────────────────────────

export interface RelayEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export function nip01Id(ev: Omit<RelayEvent, 'id' | 'sig'>): string {
  const text = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
  return sha256(Buffer.from(text, 'utf8')).toString('hex');
}

export function signRelayEvent(
  secretHex: string,
  t: { kind: number; created_at: number; tags: string[][]; content: string },
): RelayEvent {
  const pubkey = bip340PublicKey(secretHex);
  const id = nip01Id({ ...t, pubkey });
  const sig = bip340Sign(secretHex, Buffer.from(id, 'hex'), randomBytes(32).toString('hex'));
  return { ...t, pubkey, id, sig };
}

function checkEvent(v: unknown): { ok: true; ev: RelayEvent } | { ok: false; reason: string } {
  if (typeof v !== 'object' || v === null) return { ok: false, reason: 'invalid: not an object' };
  const e = v as Record<string, unknown>;
  const hex = (x: unknown, n: number) =>
    typeof x === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(x);
  if (!hex(e['id'], 64) || !hex(e['pubkey'], 64) || !hex(e['sig'], 128))
    return { ok: false, reason: 'invalid: bad id, pubkey or sig' };
  if (!Number.isInteger(e['created_at']) || !Number.isInteger(e['kind']))
    return { ok: false, reason: 'invalid: bad created_at or kind' };
  if (typeof e['content'] !== 'string') return { ok: false, reason: 'invalid: bad content' };
  const tags = e['tags'];
  if (
    !Array.isArray(tags) ||
    !tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'))
  )
    return { ok: false, reason: 'invalid: bad tags' };
  const ev = e as unknown as RelayEvent;
  if (nip01Id(ev) !== ev.id) return { ok: false, reason: 'invalid: event id does not match' };
  if (!bip340Verify(ev.pubkey, Buffer.from(ev.id, 'hex'), ev.sig))
    return { ok: false, reason: 'invalid: bad signature' };
  return { ok: true, ev };
}

type Filter = Record<string, unknown>;

function matches(ev: RelayEvent, f: Filter): boolean {
  const list = (k: string) => (Array.isArray(f[k]) ? (f[k] as unknown[]) : null);
  const ids = list('ids');
  if (ids && !ids.includes(ev.id)) return false;
  const authors = list('authors');
  if (authors && !authors.includes(ev.pubkey)) return false;
  const kinds = list('kinds');
  if (kinds && !kinds.includes(ev.kind)) return false;
  if (typeof f['since'] === 'number' && ev.created_at < f['since']) return false;
  if (typeof f['until'] === 'number' && ev.created_at > f['until']) return false;
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('#') || !Array.isArray(v)) continue;
    if (!ev.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1]))) return false;
  }
  return true;
}

function expiration(ev: RelayEvent): number | null {
  const t = ev.tags.find((x) => x[0] === 'expiration');
  return t && /^\d+$/.test(t[1] ?? '') ? Number(t[1]) : null;
}

// ─────────────────────────── the relay ───────────────────────────

export interface FakeNostrRelayOptions {
  port?: number;
  host?: string;
  /** Kinds this relay refuses (`OK false "blocked: …"`), to test redundancy. */
  rejectKinds?: number[];
  /** Seconds clock (default: real time). */
  nowS?: () => number;
  /** Called for every accepted event (the script's `--log` prints them). */
  onEvent?: (ev: RelayEvent) => void;
}

export interface FakeNostrRelay {
  url: string;
  port: number;
  /** Every accepted event, in order (ephemeral ones included). */
  accepted: RelayEvent[];
  /** Events refused, with the reason. */
  refused: { reason: string; event: unknown }[];
  /** Stored events (what a new REQ gets). */
  stored(): RelayEvent[];
  /** Sends a raw frame to every client (to test what clients accept). */
  sendRaw(frame: string): void;
  /** Sends a frame to every client that has a subscription: `["EVENT", <subId>, event]`. */
  pushEvent(event: unknown): void;
  /** Open client connections. */
  readonly clients: number;
  close(): Promise<void>;
}

export async function startFakeNostrRelay(
  options: FakeNostrRelayOptions = {},
): Promise<FakeNostrRelay> {
  const nowS = options.nowS ?? (() => Math.floor(Date.now() / 1000));
  const wss = new WebSocketServer({ port: options.port ?? 0, host: options.host ?? '127.0.0.1' });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', () => resolve());
    wss.once('error', reject);
  });
  const address = wss.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const store: RelayEvent[] = [];
  const accepted: RelayEvent[] = [];
  const refused: { reason: string; event: unknown }[] = [];
  const subs = new Map<WebSocket, Map<string, Filter[]>>();
  const reject = new Set(options.rejectKinds ?? []);

  const live = (ev: RelayEvent) => {
    const exp = expiration(ev);
    return exp === null || exp > nowS();
  };

  const storeEvent = (ev: RelayEvent) => {
    const k = ev.kind;
    if (k >= 20000 && k < 30000) return; // ephemeral
    const replaceable = k === 0 || k === 3 || (k >= 10000 && k < 20000);
    const addressable = k >= 30000 && k < 40000;
    if (replaceable || addressable) {
      const d = addressable ? (ev.tags.find((t) => t[0] === 'd')?.[1] ?? '') : '';
      const i = store.findIndex(
        (x) =>
          x.kind === k &&
          x.pubkey === ev.pubkey &&
          (!addressable || (x.tags.find((t) => t[0] === 'd')?.[1] ?? '') === d),
      );
      if (i >= 0) {
        if (store[i]!.created_at > ev.created_at) return;
        store.splice(i, 1);
      }
    }
    store.push(ev);
  };

  const send = (ws: WebSocket, msg: unknown) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    ws.on('close', () => subs.delete(ws));
    ws.on('message', (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        send(ws, ['NOTICE', 'error: not JSON']);
        return;
      }
      if (!Array.isArray(msg)) return;
      if (msg[0] === 'EVENT') {
        const r = checkEvent(msg[1]);
        const id = (msg[1] as { id?: unknown })?.id;
        if (!r.ok) {
          refused.push({ reason: r.reason, event: msg[1] });
          send(ws, ['OK', typeof id === 'string' ? id : '', false, r.reason]);
          return;
        }
        const ev = r.ev;
        if (reject.has(ev.kind)) {
          refused.push({ reason: 'blocked', event: ev });
          send(ws, ['OK', ev.id, false, 'blocked: kind not accepted here']);
          return;
        }
        if (!live(ev)) {
          refused.push({ reason: 'expired', event: ev });
          send(ws, ['OK', ev.id, false, 'invalid: event is expired']);
          return;
        }
        accepted.push(ev);
        options.onEvent?.(ev);
        storeEvent(ev);
        send(ws, ['OK', ev.id, true, '']);
        for (const [client, s] of subs) {
          for (const [subId, filters] of s) {
            if (filters.some((f) => matches(ev, f))) send(client, ['EVENT', subId, ev]);
          }
        }
        return;
      }
      if (msg[0] === 'REQ' && typeof msg[1] === 'string') {
        const filters = msg
          .slice(2)
          .filter((f): f is Filter => typeof f === 'object' && f !== null);
        subs.get(ws)?.set(msg[1], filters);
        const out = new Set<RelayEvent>();
        for (const f of filters) {
          const hits = store
            .filter((ev) => live(ev) && matches(ev, f))
            .sort((a, b) => b.created_at - a.created_at);
          const limit = typeof f['limit'] === 'number' ? f['limit'] : hits.length;
          for (const ev of hits.slice(0, limit)) out.add(ev);
        }
        for (const ev of out) send(ws, ['EVENT', msg[1], ev]);
        send(ws, ['EOSE', msg[1]]);
        return;
      }
      if (msg[0] === 'CLOSE' && typeof msg[1] === 'string') {
        subs.get(ws)?.delete(msg[1]);
      }
    });
  });

  return {
    url: `ws://127.0.0.1:${port}`,
    port,
    accepted,
    refused,
    stored: () => store.filter(live),
    sendRaw(frame) {
      for (const ws of subs.keys()) if (ws.readyState === ws.OPEN) ws.send(frame);
    },
    pushEvent(event) {
      for (const [ws, s] of subs) for (const subId of s.keys()) send(ws, ['EVENT', subId, event]);
    },
    get clients() {
      return subs.size;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of subs.keys()) ws.terminate();
        wss.close(() => resolve());
      }),
  };
}

// ─────────────────────────── as a script (e2e) ───────────────────────────

const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('testing/fakeNostrRelay.ts');

if (isMain) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const log = process.argv.includes('--log');
  const relay = await startFakeNostrRelay({
    port: Number(arg('--port') ?? 0),
    ...(log
      ? { onEvent: (ev: RelayEvent) => process.stdout.write(`event ${JSON.stringify(ev)}\n`) }
      : {}),
  });
  const seed = arg('--seed');
  if (seed) {
    // One synthetic rider on the board, re-announced every 20 s, who accepts cheers.
    const secret = randomBytes(32).toString('hex');
    const pubkey = bip340PublicKey(secret);
    const rideId = randomBytes(8).toString('hex');
    const started = Math.floor(Date.now() / 1000);
    const extra = JSON.parse(seed) as Record<string, unknown>;
    const beat = () => {
      const now = Math.floor(Date.now() / 1000);
      const base = typeof extra['el'] === 'number' ? extra['el'] : 600;
      const content = {
        v: 1,
        mode: 'route',
        km: 8.4,
        up: 120,
        cheers: 1,
        ...extra,
        el: base + now - started,
      };
      const ev = signRelayEvent(secret, {
        kind: 30078,
        created_at: now,
        tags: [
          ['d', rideId],
          ['t', 'freilauf-riding-v1'],
          ['expiration', String(now + 150)],
        ],
        content: JSON.stringify(content),
      });
      storeAndPush(ev);
    };
    const storeAndPush = (ev: RelayEvent) => {
      // Through the same path as a client's EVENT (stored, then sent to matching REQs).
      const client = new (
        globalThis as unknown as {
          WebSocket: new (u: string) => {
            onopen: (() => void) | null;
            send(s: string): void;
            close(): void;
          };
        }
      ).WebSocket(relay.url);
      client.onopen = () => {
        client.send(JSON.stringify(['EVENT', ev]));
        setTimeout(() => client.close(), 200);
      };
    };
    beat();
    setInterval(beat, 20_000);
    setInterval(() => {
      for (const ev of relay.accepted.splice(0)) {
        const p = ev.tags.find((t) => t[0] === 'p')?.[1];
        if (ev.kind === 21078 && p === pubkey) {
          try {
            const kind = (JSON.parse(ev.content) as { kind?: string }).kind;
            process.stdout.write(`cheer ${kind} ${ev.pubkey}\n`);
          } catch {
            // not ours
          }
        }
      }
    }, 200);
  }
  process.stdout.write(`fake-nostr-relay listening ${relay.url}\n`);
}
