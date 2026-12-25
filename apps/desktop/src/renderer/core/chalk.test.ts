import { ChalkBook, draftChalk, type ChalkMessage } from '@freilauf/p2p';
import { getBuiltinRoute } from '@freilauf/routes';
import { describe, expect, it } from 'vitest';
import {
  CHALK_PILL_MS,
  CHALK_VIEW_AHEAD_M,
  CHALK_VIEW_BEHIND_M,
  ChalkFeed,
  ChalkPassTracker,
  chalkInView,
  chalkPillText,
  chalkReadableSeconds,
  chalkRows,
  chalkSummary,
  nextOccurrence,
  roadChalk,
  routeCatalogue,
} from './chalk';

const NOW = Date.UTC(2026, 10, 29, 12);
function message(
  atM: number,
  text: string,
  author = 'Anna',
  memberId = 'anna000001',
): ChalkMessage {
  const d = draftChalk(
    { routeId: 'builtin-rolling-loop', atM, text },
    { name: author, memberId },
    NOW,
  );
  if (!d.ok) throw new Error(d.reason);
  return d.message;
}

function book(...msgs: ChalkMessage[]): ChalkBook {
  const b = new ChalkBook(null, NOW);
  for (const m of msgs) b.accept('c1', m, NOW);
  return b;
}

const P2P = { lengthM: 2000, loop: false };
const LOOP = { lengthM: 1000, loop: true };

describe('route catalogue for phones', () => {
  it('shareable routes only, the selected one first, ≤ 30, profiles ≤ 200 points', () => {
    const track = getBuiltinRoute('builtin-rolling-loop')!;
    const routes = [
      {
        id: 'custom-route',
        name: 'No identity',
        totalDistanceM: 1000,
        loop: false,
        profile: [1, 2],
      },
      {
        id: track.id,
        name: track.name,
        totalDistanceM: track.totalDistanceM,
        loop: true,
        profile: track.elevationM,
      },
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `route-abcd${String(i).padStart(4, '0')}`,
        name: `R${i}`,
        totalDistanceM: 5000,
        loop: false,
        profile: [1, 2, 3],
      })),
    ];
    const cat = routeCatalogue(routes, 'route-abcd0007');
    expect(cat).toHaveLength(30);
    expect(cat[0]!.id).toBe('route-abcd0007');
    expect(cat.some((r) => r.id === 'custom-route')).toBe(false);
    expect(cat.find((r) => r.id === track.id)!.profile.length).toBeLessThanOrEqual(200);
    // A resampled copy shared in a group ride is the same road.
    expect(routeCatalogue([{ ...routes[1]!, id: `${track.id}-20m` }], null)[0]!.id).toBe(track.id);
  });
});

describe('on the road: when a message is visible and when it is passed', () => {
  const items = roadChalk(
    book(message(500, 'Auf geht’s!')).forRoute('builtin-rolling-loop', NOW),
    P2P,
  );

  it('appears 70 m ahead, fully visible from 55 m, stays until it is under the camera', () => {
    expect(chalkInView(items, 500 - CHALK_VIEW_AHEAD_M - 1, P2P)).toEqual([]);
    const far = chalkInView(items, 500 - 69, P2P)[0]!;
    expect(far.alpha).toBeGreaterThan(0);
    expect(far.alpha).toBeLessThan(0.2);
    expect(chalkInView(items, 500 - 50, P2P)[0]!.alpha).toBe(1);
    expect(chalkInView(items, 503, P2P)[0]!.aheadM).toBeCloseTo(-3, 6);
    // A long text is still on the road beside the rider: only gone when wholly passed.
    expect(chalkInView(items, 500 + CHALK_VIEW_BEHIND_M + 1, P2P)).toEqual([]);
  });

  it('readable for 3–4 s at a typical 30–40 km/h', () => {
    expect(chalkReadableSeconds(30 / 3.6)).toBeGreaterThan(3.5);
    expect(chalkReadableSeconds(40 / 3.6)).toBeGreaterThan(3);
    expect(chalkReadableSeconds(0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('passing: once when ridden over; never across a jump; every lap on a loop', () => {
    const t = new ChalkPassTracker();
    const passed = (d: number, route = P2P, list = items) =>
      t.update('r', d, list, route).map((i) => i.text);
    expect(passed(480)).toEqual([]); // first sample: nothing to compare with
    expect(passed(490)).toEqual([]);
    expect(passed(499.9)).toEqual([]);
    expect(passed(502)).toEqual(['Auf geht’s!']);
    expect(passed(510)).toEqual([]);
    // A jump back before it, then riding over it again: passed again.
    expect(passed(100)).toEqual([]);
    expect(passed(495)).toEqual([]); // a jump forward (395 m in one step) passes nothing
    expect(passed(501)).toEqual(['Auf geht’s!']);
    // Jumping over it passes nothing.
    t.reset();
    expect(passed(400)).toEqual([]);
    expect(passed(800)).toEqual([]);
    // A loop: passed on every lap (unwrapped distance).
    const loopItems = roadChalk(
      book(message(200, 'Lap')).forRoute('builtin-rolling-loop', NOW),
      LOOP,
    );
    const l = new ChalkPassTracker();
    const laps: string[] = [];
    for (let d = 0; d < 3000; d += 8)
      laps.push(...l.update('r', d, loopItems, LOOP).map((i) => i.text));
    expect(laps).toEqual(['Lap', 'Lap', 'Lap']);
    expect(nextOccurrence(200, 1300, 1000, true)).toBe(2200);
    expect(nextOccurrence(200, 1100, 1000, true)).toBe(1200);
  });

  it('crowded spots are spaced; the pill and the tally', () => {
    const b = book(message(300, 'A'), message(305, 'B', 'Ben', 'ben0000001'), message(306, 'C'));
    const spots = roadChalk(b.forRoute('builtin-rolling-loop', NOW), P2P);
    expect(spots.map((s) => s.atM)).toEqual([300, 315, 330]);
    const feed = new ChalkFeed();
    feed.passed(spots[0]!, NOW);
    feed.passed(spots[1]!, NOW + 1000);
    feed.passed(spots[1]!, NOW + 2000); // the same message again (a lap): counted once
    expect(chalkPillText(feed.pill!)).toBe('✎ Ben: B');
    expect(feed.tick(NOW + 2000 + CHALK_PILL_MS - 1)).not.toBeNull();
    expect(feed.tick(NOW + 2000 + CHALK_PILL_MS)).toBeNull();
    expect(feed.tally).toEqual({ count: 2, names: ['Anna', 'Ben'] });
    expect(chalkSummary(feed.tally)).toBe('2 messages on the road from Anna, Ben');
    expect(chalkSummary({ count: 1, names: ['Anna'] })).toBe('1 message on the road from Anna');
    expect(chalkSummary({ count: 0, names: [] })).toBeNull();
    expect(chalkPillText({ from: 'Anna', text: 'Hi', more: 2 })).toBe('✎ Anna: Hi (+2 more)');
  });
});

describe('Messages on this route', () => {
  it('rows with delivery, expiry, hidden and pinned state; hide, delete and block', () => {
    const b = new ChalkBook(null, NOW);
    const own = message(100, 'Mine', 'Me', 'mine000001');
    b.addOwn('c1', own, NOW);
    const anna = message(200, 'From Anna');
    b.accept('c1', anna, NOW);
    let rows = chalkRows(b, 'builtin-rolling-loop', NOW);
    expect(rows.map((r) => [r.text, r.own, r.delivery, r.expiry])).toEqual([
      ['Mine', true, 'Waiting to be delivered', 'Expires in 90 days'],
      ['From Anna', false, '', 'Expires in 90 days'],
    ]);
    b.markDelivered([own.id], 'Ben');
    b.setPinned(anna.id, true);
    b.setHidden(anna.id, true);
    rows = chalkRows(b, 'builtin-rolling-loop', NOW);
    expect(rows[0]!.delivery).toBe('Delivered to Ben');
    expect(rows[1]).toMatchObject({ hidden: true, pinned: true, expiry: 'Pinned — kept' });
    // Hidden ones are listed but not on the road.
    expect(roadChalk(b.forRoute('builtin-rolling-loop', NOW), P2P).map((s) => s.text)).toEqual([
      'Mine',
    ]);
    b.blockAuthor('c1', 'anna000001', 'Anna');
    expect(chalkRows(b, 'builtin-rolling-loop', NOW).map((r) => r.text)).toEqual(['Mine']);
  });
});
