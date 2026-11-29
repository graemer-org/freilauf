import { createHash } from 'node:crypto';
import { schnorr } from '@noble/secp256k1';
import { afterEach, describe, expect, it } from 'vitest';
import {
  eventId,
  fromHex,
  generateNostrKey,
  isNostrEventShape,
  matchesFilter,
  NostrPool,
  nostrKeyFrom,
  serializeEvent,
  signEvent,
  toHex,
  verifyEvent,
  type NostrEvent,
} from './nostr';
import { BIP340_VECTORS } from './testing/bip340Vectors';
import {
  bip340Sign,
  bip340Verify,
  nip01Id,
  signRelayEvent,
  startFakeNostrRelay,
  type FakeNostrRelay,
} from './testing/fakeNostrRelay';
import { wsFactory } from './testing/wsTestUtils';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('BIP-340 (official test vectors)', () => {
  it.each(BIP340_VECTORS.map((v) => [v.index, v] as const))(
    'vector %i: the library signs and verifies as the BIP says',
    async (_i, v) => {
      const msg = fromHex(v.message);
      let ok: boolean;
      try {
        ok = await schnorr.verifyAsync(fromHex(v.signature), msg, fromHex(v.publicKey));
      } catch {
        ok = false;
      }
      expect(ok).toBe(v.valid);
      if (v.secretKey) {
        const sk = fromHex(v.secretKey);
        expect(toHex(schnorr.getPublicKey(sk))).toBe(v.publicKey.toLowerCase());
        const sig = await schnorr.signAsync(msg, sk, fromHex(v.auxRand));
        expect(toHex(sig)).toBe(v.signature.toLowerCase());
      }
    },
  );

  it.each(BIP340_VECTORS.map((v) => [v.index, v] as const))(
    'vector %i: the fake relay’s own implementation agrees',
    (_i, v) => {
      expect(bip340Verify(v.publicKey, fromHex(v.message), v.signature)).toBe(v.valid);
      if (v.secretKey) {
        expect(bip340Sign(v.secretKey, fromHex(v.message), v.auxRand)).toBe(
          v.signature.toLowerCase(),
        );
      }
    },
  );
});

describe('NIP-01 events', () => {
  const key = nostrKeyFrom(fromHex(BIP340_VECTORS[1]!.secretKey));
  const template = {
    kind: 30078,
    created_at: 1_700_000_000,
    tags: [
      ['d', '0123456789abcdef'],
      ['t', 'freilauf-riding-v1'],
    ],
    content: 'a "quoted" \\ line\nnext',
  };

  it('serialises as [0,pubkey,created_at,kind,tags,content] without whitespace', () => {
    expect(serializeEvent(key.pubkey, template)).toBe(
      `[0,"${key.pubkey}",1700000000,30078,[["d","0123456789abcdef"],["t","freilauf-riding-v1"]],"a \\"quoted\\" \\\\ line\\nnext"]`,
    );
  });

  it('the id is SHA-256 of that serialisation (checked with Node and the fake relay)', async () => {
    const id = await eventId(key.pubkey, template);
    const node = createHash('sha256')
      .update(serializeEvent(key.pubkey, template), 'utf8')
      .digest('hex');
    expect(id).toBe(node);
    expect(nip01Id({ ...template, pubkey: key.pubkey })).toBe(id);
  });

  it('signs events any relay accepts; tampering breaks them', async () => {
    const ev = await signEvent(template, key);
    expect(isNostrEventShape(ev)).toBe(true);
    expect(await verifyEvent(ev)).toBe(true);
    expect(bip340Verify(ev.pubkey, fromHex(ev.id), ev.sig)).toBe(true);
    expect(await verifyEvent({ ...ev, content: 'other' })).toBe(false);
    expect(await verifyEvent({ ...ev, created_at: ev.created_at + 1 })).toBe(false);
    const other = generateNostrKey();
    expect(await verifyEvent({ ...ev, pubkey: other.pubkey })).toBe(false);
    expect(await verifyEvent({ ...ev, sig: '0'.repeat(128) })).toBe(false);
  });

  it('verifies events signed by the independent implementation', async () => {
    const ev = signRelayEvent(BIP340_VECTORS[2]!.secretKey.toLowerCase(), template);
    expect(await verifyEvent(ev)).toBe(true);
  });

  it('rejects malformed shapes cheaply', () => {
    const ok = {
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      sig: 'c'.repeat(128),
      created_at: 1,
      kind: 1,
      tags: [],
      content: '',
    };
    expect(isNostrEventShape(ok)).toBe(true);
    expect(isNostrEventShape({ ...ok, id: 'A'.repeat(64) })).toBe(false);
    expect(isNostrEventShape({ ...ok, kind: 1.5 })).toBe(false);
    expect(isNostrEventShape({ ...ok, tags: [[1]] })).toBe(false);
    expect(isNostrEventShape({ ...ok, tags: Array.from({ length: 40 }, () => ['t', 'x']) })).toBe(
      false,
    );
    expect(isNostrEventShape({ ...ok, content: 'x'.repeat(5000) })).toBe(false);
    expect(isNostrEventShape(null)).toBe(false);
  });

  it('matches filters like NIP-01', () => {
    const ev = { ...template, id: 'a'.repeat(64), pubkey: key.pubkey, sig: '' } as NostrEvent;
    expect(matchesFilter(ev, { kinds: [30078], '#t': ['freilauf-riding-v1'] })).toBe(true);
    expect(matchesFilter(ev, { kinds: [1] })).toBe(false);
    expect(matchesFilter(ev, { '#t': ['other'] })).toBe(false);
    expect(matchesFilter(ev, { since: 1_700_000_001 })).toBe(false);
    expect(matchesFilter(ev, { since: 1_700_000_001 }, false)).toBe(true);
    expect(matchesFilter(ev, { authors: [key.pubkey], until: 1_700_000_000 })).toBe(true);
  });
});

describe('NostrPool against fake relays', () => {
  const relays: FakeNostrRelay[] = [];
  const pools: NostrPool[] = [];
  afterEach(async () => {
    for (const p of pools.splice(0)) p.close();
    for (const r of relays.splice(0)) await r.close();
  });

  async function relay(options: Parameters<typeof startFakeNostrRelay>[0] = {}) {
    const r = await startFakeNostrRelay(options);
    relays.push(r);
    return r;
  }
  function pool(urls: string[]) {
    const p = new NostrPool({ urls, createWebSocket: wsFactory(), reconnectMs: 50 });
    pools.push(p);
    return p;
  }
  const now = () => Math.floor(Date.now() / 1000);
  const tmpl = (content: string) => ({
    kind: 30078,
    created_at: now(),
    tags: [['t', 'pool-test']],
    content,
  });

  it('publishes to every relay and delivers what others publish, once across relays', async () => {
    const a = await relay();
    const b = await relay();
    const sender = pool([a.url, b.url]);
    const reader = pool([a.url, b.url]);
    const got: { ev: NostrEvent; relay: string }[] = [];
    reader.subscribe({
      filters: [{ kinds: [30078], '#t': ['pool-test'] }],
      onEvent: (ev, r) => got.push({ ev, relay: r }),
    });
    await until(() => sender.openCount === 2 && reader.openCount === 2);
    await until(() => a.clients === 2 && b.clients === 2);
    await new Promise((r) => setTimeout(r, 50)); // the REQs reach the relays
    const ev = await signEvent(tmpl('hello'), generateNostrKey());
    expect(sender.publish(ev)).toBe(2);
    await until(() => a.accepted.length === 1 && b.accepted.length === 1);
    await until(() => got.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toHaveLength(1);
    expect(got[0]!.ev.id).toBe(ev.id);
  });

  it('gets stored events on subscribe and re-sends REQs and retained events on reconnect', async () => {
    const a = await relay();
    const sender = pool([a.url]);
    await until(() => sender.openCount === 1);
    const first = await signEvent(tmpl('stored'), generateNostrKey());
    sender.publish(first, 'beat');
    await until(() => a.stored().length === 1);
    const reader = pool([a.url]);
    const got: string[] = [];
    reader.subscribe({
      filters: () => [{ kinds: [30078], '#t': ['pool-test'], since: now() - 60 }],
      onEvent: (ev) => got.push(ev.content),
    });
    await until(() => got.includes('stored'));
    // The relay goes away and comes back on the same port, empty.
    const port = a.port;
    await a.close();
    relays.splice(relays.indexOf(a), 1);
    const back = await relay({ port });
    await until(() => back.clients === 2, 5000);
    // The sender's retained event arrives again; the reader's REQ was re-sent.
    await until(() => back.stored().some((e) => e.id === first.id), 5000);
    const second = await signEvent(tmpl('after'), generateNostrKey());
    sender.publish(second);
    await until(() => got.includes('after'), 5000);
  });

  it('never delivers forged, unasked-for, oversized or pre-rejected events', async () => {
    const a = await relay();
    const reader = pool([a.url]);
    const got: string[] = [];
    reader.subscribe({
      filters: [{ kinds: [30078], '#t': ['pool-test'] }],
      accept: (ev) => ev.content !== 'gate',
      onEvent: (ev) => got.push(ev.content),
    });
    await until(() => a.clients === 1);
    await new Promise((r) => setTimeout(r, 50));
    const key = generateNostrKey();
    const good = await signEvent(tmpl('good'), key);
    const forged = { ...(await signEvent(tmpl('x'), key)), content: 'forged' };
    const otherKind = await signEvent({ ...tmpl('kind'), kind: 1 }, key);
    const gated = await signEvent(tmpl('gate'), key);
    const big = await signEvent(tmpl('y'.repeat(1900)), key);
    a.pushEvent(forged);
    a.pushEvent(otherKind);
    a.pushEvent(gated);
    a.sendRaw(JSON.stringify(['EVENT', 'fl1', big, 'x'.repeat(8000)]));
    a.sendRaw('not json');
    a.sendRaw(JSON.stringify(['EVENT', 'unknown-sub', good]));
    a.pushEvent(good);
    await until(() => got.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual(['good']);
  });

  it('caps how many frames one relay may send per second', async () => {
    const a = await relay();
    const p = new NostrPool({
      urls: [a.url],
      createWebSocket: wsFactory(),
      maxFramesPerSecond: 5,
    });
    pools.push(p);
    const got: string[] = [];
    p.subscribe({ filters: [{ kinds: [30078] }], onEvent: (ev) => got.push(ev.id) });
    await until(() => a.clients === 1);
    await new Promise((r) => setTimeout(r, 50));
    const key = generateNostrKey();
    for (let i = 0; i < 40; i++) a.pushEvent(await signEvent(tmpl(`n${i}`), key));
    await new Promise((r) => setTimeout(r, 300));
    // Bursts of twice the rate pass, the rest is dropped.
    expect(got.length).toBeGreaterThanOrEqual(5);
    expect(got.length).toBeLessThanOrEqual(14);
  });

  it('logs a relay that refuses the kind, and the others still carry it', async () => {
    const strict = await relay({ rejectKinds: [30078] });
    const open = await relay();
    const p = pool([strict.url, open.url]);
    const logs: string[] = [];
    p.on('log', (l) => logs.push(l.message));
    await until(() => p.openCount === 2);
    p.publish(await signEvent(tmpl('x'), generateNostrKey()));
    await until(() => open.accepted.length === 1 && strict.refused.length === 1);
    await until(() => logs.includes('relay rejected an event'));
  });
});
