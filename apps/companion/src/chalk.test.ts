import { ChalkOutbox, draftChalk, type RouteCatalogueEntry } from '@freilauf/p2p';
import { describe, expect, it } from 'vitest';
import {
  MAX_KNOWN_ROUTES,
  RouteCache,
  deliveryState,
  outboxRows,
  pointLabel,
  profileGeometry,
  routeCards,
} from './chalk';

const NOW = Date.UTC(2026, 10, 29, 12);
const route = (id: string, name = 'Rolling loop'): RouteCatalogueEntry => ({
  id,
  name,
  lengthM: 12_000,
  loop: true,
  profile: [100, 140, 120, 160],
});

describe('routes known in the circle', () => {
  it('merges riders’ catalogues by id, remembers who has a route, stays bounded', () => {
    const cache = new RouteCache();
    expect(cache.merge('Anna', [route('builtin-rolling-loop')], NOW)).toBe(true);
    expect(cache.merge('Anna', [route('builtin-rolling-loop')], NOW + 1)).toBe(false);
    expect(cache.merge('Ben', [route('builtin-rolling-loop')], NOW + 2)).toBe(true);
    expect(cache.get('builtin-rolling-loop')!.by).toEqual(['Anna', 'Ben']);
    for (let i = 0; i < MAX_KNOWN_ROUTES + 10; i++) {
      cache.merge('Cleo', [route(`route-abc${String(i).padStart(4, '0')}`, `R${i}`)], NOW + 10 + i);
    }
    expect(cache.list()).toHaveLength(MAX_KNOWN_ROUTES);
    // Survives a reload (as JSON, like localStorage), junk dropped.
    const back = new RouteCache([...JSON.parse(JSON.stringify(cache)), { r: { id: 'x' } }, 7]);
    expect(back.list()).toHaveLength(MAX_KNOWN_ROUTES);
    expect(routeCards(back, [])[0]!.detail).toMatch(/^12\.0 km · loop · Cleo$/);
  });
});

describe('the outbox as the phone shows it', () => {
  it('waiting until an app confirmed it, then "delivered to" exactly those apps', () => {
    const box = new ChalkOutbox(null, NOW);
    const d = draftChalk(
      { routeId: 'builtin-rolling-loop', atM: 3210, text: 'Go Anna!' },
      { name: 'Sam', memberId: 'sam0000001' },
      NOW,
    );
    if (!d.ok) throw new Error('draft');
    box.add(d.message, NOW);
    const cache = new RouteCache();
    cache.merge('Anna', [route('builtin-rolling-loop')], NOW);
    expect(outboxRows(box.list(NOW), cache)).toEqual([
      {
        id: d.message.id,
        text: 'Go Anna!',
        where: 'Rolling loop · km 3.2',
        delivered: false,
        state: 'Waiting to be delivered',
      },
    ]);
    box.confirm([d.message.id], 'anna000001', 'Anna');
    box.confirm([d.message.id], 'ben0000001', 'Ben');
    expect(deliveryState(box.list(NOW)[0]!)).toEqual({
      delivered: true,
      text: 'Delivered to Anna, Ben',
    });
    expect(routeCards(cache, box.list(NOW))[0]!.mine).toBe(1);
  });
});

describe('tapping the profile', () => {
  it('maps a tap to a point with distance and elevation', () => {
    const r = route('builtin-rolling-loop');
    const g = profileGeometry(r.profile, 300, 100);
    expect(g.line.startsWith('M0.0 ')).toBe(true);
    expect(g.yAt(1)).toBeLessThan(g.yAt(0)); // higher at the end
    expect(pointLabel(r, 0.5)).toBe('km 6.0 · 130 m');
    expect(pointLabel(r, 2)).toBe('km 12.0 · 160 m');
  });
});
