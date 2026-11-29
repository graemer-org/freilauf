import { describe, expect, it } from 'vitest';
import {
  CHALK_MAX_PER_AUTHOR_ROUTE,
  CHALK_MAX_PER_ROUTE,
  CHALK_MAX_STORED,
  CHALK_TTL_MS,
  ChalkBook,
  ChalkOutbox,
  chalkDigest,
  chalkRouteId,
  decodeCatalogueRoute,
  differingBuckets,
  downsampleProfile,
  draftChalk,
  encodeCatalogueRoute,
  layoutChalk,
  parseChalkBook,
  sanitizeChalk,
  sanitizeChalkText,
  type ChalkMessage,
} from './chalk';
import {
  catalogueMessages,
  CHALK_MAX_WIRE_BYTES,
  chalkBatches,
  decodeChalkWire,
} from './chalkSync';

const NOW = Date.UTC(2026, 10, 29, 12);
let seq = 0;
function msg(over: Partial<ChalkMessage> = {}): ChalkMessage {
  seq++;
  return {
    v: 1,
    id: `m${String(seq).padStart(11, '0')}`,
    routeId: 'builtin-rolling-loop',
    atM: 100,
    text: 'Auf geht’s!',
    author: 'Anna',
    authorId: 'anna000001',
    createdAt: NOW - 1000,
    ...over,
  };
}

describe('chalk text and records', () => {
  it('sanitises: one line, no control or bidi characters, trimmed, ≤ 40 code points', () => {
    expect(sanitizeChalkText('  Auf\ngeht’s!\t\u0007 ')).toBe('Auf geht’s!');
    expect(sanitizeChalkText('a‮evil⁦b')).toBe('a evil b');
    expect(sanitizeChalkText('x'.repeat(60))).toHaveLength(40);
    // 40 code points, not UTF-16 units; emoji sequences keep their joiner.
    expect([...sanitizeChalkText('🚴'.repeat(45))]).toHaveLength(40);
    expect(sanitizeChalkText('👩‍👩‍👧 go')).toBe('👩‍👩‍👧 go');
    expect(sanitizeChalkText('  ')).toBe('');
    expect(sanitizeChalkText(42)).toBe('');
  });

  it('validates every field and refuses what it cannot trust', () => {
    const good = msg({ style: 'yellow' });
    expect(sanitizeChalk(good, NOW)).toEqual(good);
    expect(sanitizeChalk({ ...good, v: 2 }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, id: 'short' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, authorId: 'BAD ID' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, routeId: 'https://x' }, NOW)).toBeNull();
    // A resampled copy's id is not the canonical one: senders use the base id.
    expect(sanitizeChalk({ ...good, routeId: 'builtin-rolling-loop-20m' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, atM: -1 }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, atM: Number.NaN }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, text: 'two\nlines' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, text: 'x'.repeat(41) }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, text: '' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, author: '\u0000' }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, createdAt: 1.5 }, NOW)).toBeNull();
    // Too far in the future (a wrong clock), or expired.
    expect(sanitizeChalk({ ...good, createdAt: NOW + 2 * 24 * 3600e3 }, NOW)).toBeNull();
    expect(sanitizeChalk({ ...good, createdAt: NOW - CHALK_TTL_MS - 1 }, NOW)).toBeNull();
    // Unknown style: shown in the default colour; unknown fields dropped.
    const { style: _s, ...plain } = good;
    expect(sanitizeChalk({ ...good, style: 'neon', extra: 1 }, NOW)).toEqual(plain);
    expect(sanitizeChalk([], NOW)).toBeNull();
  });

  it('drafts: sanitised text, shareable route ids only (resampled copies map to the original)', () => {
    const author = { name: ' Anna ', memberId: 'anna000001' };
    const d = draftChalk(
      { routeId: 'route-abc123def-20m', atM: 12.345, text: ' Hi\nthere ' },
      author,
      NOW,
    );
    expect(d).toMatchObject({
      ok: true,
      message: { routeId: 'route-abc123def', atM: 12.3, text: 'Hi there', author: 'Anna' },
    });
    expect(draftChalk({ routeId: 'builtin-x', atM: 1, text: '   ' }, author, NOW)).toEqual({
      ok: false,
      reason: 'empty',
    });
    expect(draftChalk({ routeId: 'my-own', atM: 1, text: 'x' }, author, NOW)).toEqual({
      ok: false,
      reason: 'route',
    });
    expect(chalkRouteId('builtin-steady-climb')).toBe('builtin-steady-climb');
    expect(chalkRouteId('route-1a2b3c4d5e')).toBe('route-1a2b3c4d5e');
    expect(chalkRouteId('')).toBeNull();
  });
});

describe('ChalkBook: bounds, expiry, pins, hiding and blocking', () => {
  it('keeps ≤ 30 per author and route, ≤ 200 per route, ≤ 2000 in total — the newest win', () => {
    const book = new ChalkBook(null, NOW);
    for (let i = 0; i < CHALK_MAX_PER_AUTHOR_ROUTE + 5; i++) {
      expect(book.accept('c1', msg({ createdAt: NOW - 100_000 + i }), NOW)).not.toBe('refused');
    }
    expect(book.countBy('c1', 'anna000001', 'builtin-rolling-loop')).toBe(30);
    // An older one than all kept: refused (the bound keeps the newest).
    expect(book.accept('c1', msg({ createdAt: NOW - 200_000 }), NOW)).toBe('refused');

    // Many authors on one route: 200 at most.
    const route = new ChalkBook(null, NOW);
    for (let i = 0; i < 260; i++) {
      route.accept(
        'c1',
        msg({ authorId: `author${String(i % 20).padStart(4, '0')}`, createdAt: NOW - 1e6 + i }),
        NOW,
      );
    }
    expect(route.forRoute('builtin-rolling-loop', NOW)).toHaveLength(CHALK_MAX_PER_ROUTE);

    // In total: 2000.
    const all = new ChalkBook(null, NOW);
    for (let i = 0; i < CHALK_MAX_STORED + 50; i++) {
      all.accept(
        'c1',
        msg({
          authorId: `author${String(i % 40).padStart(4, '0')}`,
          routeId: `route-r${String(Math.floor(i / 150)).padStart(4, '0')}`,
          createdAt: NOW - 1e7 + i,
        }),
        NOW,
      );
    }
    expect(all.size).toBe(CHALK_MAX_STORED);
  });

  it('the writer is told about the limit instead of losing an older message', () => {
    const book = new ChalkBook(null, NOW);
    for (let i = 0; i < 30; i++) expect(book.addOwn('c1', msg(), NOW)).toEqual({ ok: true });
    expect(book.addOwn('c1', msg(), NOW)).toEqual({ ok: false, reason: 'limit' });
  });

  it('expires after 90 days unless pinned; pinned ones survive a reload', () => {
    const book = new ChalkBook(null, NOW);
    const a = msg();
    const b = msg();
    book.accept('c1', a, NOW);
    book.accept('c1', b, NOW);
    expect(book.setPinned(a.id, true)).toBe(true);
    const later = NOW + CHALK_TTL_MS + 10_000;
    expect(book.forRoute(a.routeId, later).map((e) => e.m.id)).toEqual([a.id]);
    book.prune(later);
    expect(book.size).toBe(1);
    // Not offered to others once expired (they would refuse it).
    expect(book.relayable('c1', later)).toEqual([]);
    const reloaded = parseChalkBook(JSON.stringify(book), later);
    expect(reloaded.get(a.id)?.pinned).toBe(true);
    book.setPinned(a.id, false);
    book.prune(later);
    expect(book.size).toBe(0);
  });

  it('hide keeps it (and relays it), delete forgets it for good, blocking an author too', () => {
    const book = new ChalkBook(null, NOW);
    const a = msg();
    const b = msg({ authorId: 'ben0000001', author: 'Ben' });
    const c = msg({ authorId: 'ben0000001', author: 'Ben' });
    for (const m of [a, b, c]) book.accept('c1', m, NOW);
    book.setHidden(a.id, true);
    expect(book.forRoute(a.routeId, NOW).map((e) => e.m.id)).toEqual([b.id, c.id]);
    expect(book.relayable('c1', NOW)).toHaveLength(3);
    expect(book.remove(b.id)).toBe(true);
    // Relayed back by someone else: refused, and known (so it is not sent again).
    expect(book.accept('c1', b, NOW)).toBe('refused');
    expect(book.knownIds('c1', NOW)).toContain(b.id);
    book.blockAuthor('c1', 'ben0000001', 'Ben');
    expect(book.get(c.id)).toBeNull();
    expect(book.accept('c1', msg({ authorId: 'ben0000001', author: 'Ben' }), NOW)).toBe('refused');
    // Only in that circle.
    expect(book.accept('c2', msg({ authorId: 'ben0000001', author: 'Ben' }), NOW)).toBe('added');
    book.unblockAuthor('c1', 'ben0000001');
    expect(book.accept('c1', msg({ authorId: 'ben0000001', author: 'Ben' }), NOW)).toBe('added');
    expect(book.accept('c1', c, NOW)).toBe('refused'); // deleted ones stay deleted
  });

  it('a stored book that was tampered with loads what is valid', () => {
    const good = msg();
    const raw = JSON.stringify({
      v: 1,
      entries: [
        { m: good, circle: 'c1', receivedAt: NOW },
        { m: { ...good, id: 'x' }, circle: 'c1' },
        7,
      ],
      gone: [{ id: 'nope' }],
      blocked: [{ circle: 'c1', authorId: 'BAD' }],
    });
    const book = parseChalkBook(raw, NOW);
    expect(book.size).toBe(1);
    expect(book.blocked).toEqual([]);
    expect(parseChalkBook('{', NOW).size).toBe(0);
  });
});

describe('spacing on the road', () => {
  const at = (id: string, atM: number, createdAt = 0) => ({ id, atM, createdAt });

  it('moves texts apart to 15 m, merges when that would move one more than 45 m', () => {
    const placed = layoutChalk(
      [at('a', 100), at('b', 105), at('c', 106), at('d', 300), at('e', 108), at('f', 109)],
      { lengthM: 1000, loop: false },
    );
    expect(placed.map((p) => [p.atM, p.items.map((i) => i.id).join('')])).toEqual([
      [100, 'a'],
      [115, 'b'],
      [130, 'c'],
      [145, 'ef'],
      [300, 'd'],
    ]);
  });

  it('never past the end of a point-to-point route; across the start line of a loop', () => {
    const p2p = layoutChalk([at('a', 990), at('b', 995)], { lengthM: 1000, loop: false });
    expect(p2p).toHaveLength(1);
    expect(p2p[0]!.items).toHaveLength(2);
    const loop = layoutChalk([at('a', 5), at('b', 500), at('c', 995)], {
      lengthM: 1000,
      loop: true,
    });
    expect(loop.map((p) => p.items.map((i) => i.id).join(''))).toEqual(['ac', 'b']);
    expect(layoutChalk([at('x', -1), at('y', 2000)], { lengthM: 1000, loop: false })).toEqual([]);
  });
});

describe('digests and wire messages', () => {
  it('digests are order-independent and show which buckets differ', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `id${String(i).padStart(10, '0')}`);
    expect(chalkDigest(ids)).toBe(chalkDigest([...ids].reverse()));
    expect(chalkDigest(ids)).toHaveLength(128);
    const diff = differingBuckets(chalkDigest(ids), chalkDigest(ids.slice(1)));
    expect(diff).toHaveLength(1);
  });

  it('batches stay within 40 records and 8 KiB', () => {
    const many = Array.from({ length: 130 }, () => msg({ text: '🚴'.repeat(40) }));
    const batches = chalkBatches(many);
    expect(batches.length).toBeGreaterThan(3);
    let n = 0;
    for (const b of batches) {
      expect(new TextEncoder().encode(b).length).toBeLessThanOrEqual(CHALK_MAX_WIRE_BYTES);
      const w = decodeChalkWire(b);
      expect(w?.t).toBe('chalk');
      n += w && w.t === 'chalk' ? w.m.length : 0;
    }
    expect(n).toBe(130);
  });

  it('decodes only well-formed chalk messages', () => {
    expect(decodeChalkWire('{"v":1,"t":"chalk-ack","ids":["abcdefghij12"]}')).toEqual({
      t: 'chalk-ack',
      ids: ['abcdefghij12'],
    });
    expect(decodeChalkWire('{"v":2,"t":"chalk-ack","ids":["abcdefghij12"]}')).toBeNull();
    expect(decodeChalkWire('{"v":1,"t":"chalk-ack","ids":["<b>"]}')).toBeNull();
    expect(decodeChalkWire('{"v":1,"t":"chalk-sum","d":"zz","n":1}')).toBeNull();
    expect(decodeChalkWire('{"v":1,"t":"chalk-ids","b":99,"i":0,"ids":[]}')).toBeNull();
    expect(decodeChalkWire('{"v":1,"t":"chalk","m":[]}')).toBeNull();
    expect(decodeChalkWire(`{"v":1,"t":"chalk","m":[${'1,'.repeat(5000)}1]}`)).toBeNull();
    expect(decodeChalkWire('{"v":1,"t":"presence"}')).toBeNull();
    expect(decodeChalkWire(42)).toBeNull();
  });
});

describe('route catalogue', () => {
  const profile = Array.from({ length: 1201 }, (_, i) => 120 + 40 * Math.sin(i / 90));

  it('≤ 200 points, 12 bits each, within the quantisation step', () => {
    expect(downsampleProfile(profile)).toHaveLength(200);
    const wire = encodeCatalogueRoute({
      id: 'builtin-rolling-loop',
      name: 'Rolling loop',
      lengthM: 12_000,
      loop: true,
      profile,
    })!;
    expect(wire.p).toHaveLength(400);
    const back = decodeCatalogueRoute(JSON.parse(JSON.stringify(wire)))!;
    expect(back).toMatchObject({
      id: 'builtin-rolling-loop',
      name: 'Rolling loop',
      lengthM: 12_000,
      loop: true,
    });
    const down = downsampleProfile(profile);
    back.profile.forEach((e, i) => expect(Math.abs(e - down[i]!)).toBeLessThanOrEqual(0.2));
  });

  it('only routes with a shareable identity; ≤ 30 routes; ≤ 8 KiB per message', () => {
    expect(
      encodeCatalogueRoute({ id: 'mine', name: 'x', lengthM: 10, loop: false, profile }),
    ).toBeNull();
    const routes = Array.from({ length: 45 }, (_, i) => ({
      id: `route-abc${String(i).padStart(4, '0')}`,
      name: `Route number ${i} with a long name to fill bytes`,
      lengthM: 10_000 + i,
      loop: false,
      profile,
    }));
    const msgs = catalogueMessages(routes);
    let n = 0;
    for (const m of msgs) {
      expect(m.length).toBeLessThanOrEqual(CHALK_MAX_WIRE_BYTES);
      const w = decodeChalkWire(m);
      n += w && w.t === 'routes' ? w.r.length : 0;
    }
    expect(n).toBe(30);
    expect(
      decodeCatalogueRoute({ id: 'builtin-x', n: 'x', l: 5, e0: 0, es: 1, p: '!!!!' }),
    ).toBeNull();
  });
});

describe('ChalkOutbox (companion page)', () => {
  it('keeps its own messages, records who confirmed them, never accepts others', () => {
    const box = new ChalkOutbox(null, NOW);
    const a = msg({ authorId: 'sam0000001', author: 'Sam' });
    expect(box.add(a, NOW)).toEqual({ ok: true });
    const store = box.syncStore();
    expect(store.accept()).toBe('refused');
    expect(store.relayable(NOW)).toEqual([a]);
    expect(box.confirm([a.id], 'ben0000001', 'Ben')).toBe(true);
    expect(box.confirm([a.id], 'ben0000001', 'Ben')).toBe(false);
    expect(store.confirmedBy(a.id)).toEqual(['ben0000001']);
    const reloaded = new ChalkOutbox(JSON.parse(JSON.stringify(box)), NOW);
    expect(reloaded.list(NOW)[0]!.confirmed).toEqual([{ memberId: 'ben0000001', name: 'Ben' }]);
    expect(reloaded.list(NOW + CHALK_TTL_MS + 1)).toEqual([]);
  });
});
