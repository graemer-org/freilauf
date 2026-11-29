import type { GroupRider, MeetingPointMember } from '@freilauf/p2p';
import { describe, expect, it } from 'vitest';
import { cleanName, cooldownText, liveModel, memberCards, minutes } from './model';

const now = 50_000_000;
const member = (m: Partial<MeetingPointMember>): MeetingPointMember => ({
  peerId: `p-${m.id ?? 'x'}`,
  id: 'id00000001',
  name: 'Anna',
  state: 'idle',
  since: now,
  lastSeenAt: now,
  ...m,
});

const rider = (r: Partial<GroupRider>): GroupRider => ({
  peerId: 'peer-a',
  name: 'Anna',
  distanceM: 5000,
  speedMps: 9,
  powerW: 230,
  cadenceRpm: 90,
  heartRateBpm: 150,
  gear: 12,
  gapM: 0,
  stale: false,
  ...r,
});

describe('meeting point cards', () => {
  it('riders first (longest ride first), then online members, phones last', () => {
    const cards = memberCards(
      [
        member({ id: 'phone00001', name: 'Sam', phone: true }),
        member({ id: 'ben0000001', name: 'Ben' }),
        member({
          id: 'cleo000001',
          name: 'Cleo',
          state: 'riding',
          since: now - 5 * 60_000,
          watch: true,
        }),
        member({
          id: 'anna000001',
          name: 'Anna',
          state: 'riding',
          since: now - 40 * 60_000,
          mode: 'route',
          route: { name: 'Alpe', lengthM: 13_800 },
          invite: 'freilauf://join/X',
        }),
      ],
      now,
    );
    expect(cards.map((c) => c.name)).toEqual(['Anna', 'Cleo', 'Ben', 'Sam']);
    expect(cards[0]).toMatchObject({
      status: 'Riding for 40 min',
      detail: 'Route · Alpe 13.8 km',
      watchable: true,
    });
    expect(cards[1]).toMatchObject({ watchable: true, detail: '' });
    expect(cards[2]).toMatchObject({ status: 'Online', watchable: false });
    expect(cards[3]).toMatchObject({ status: 'On a phone', watchable: false });
  });

  it('a rider who does not let friends watch has no Watch button', () => {
    expect(memberCards([member({ state: 'riding' })], now)[0]!.watchable).toBe(false);
  });

  it('formats minutes and hours', () => {
    expect(minutes(0)).toBe('0 min');
    expect(minutes(125 * 60_000)).toBe('2 h 05 min');
  });
});

describe('live view', () => {
  it('shows the tapped friend in big numbers and the others with gaps to them', () => {
    const riders = [
      rider({ peerId: 'peer-b', name: 'Ben', gapM: 250, powerW: 300 }),
      rider({ peerId: 'peer-a', name: 'Anna', gapM: 100, route: { id: 'alpe', m: 6900 } }),
      rider({
        peerId: 'peer-c',
        name: 'Cleo',
        gapM: -1400,
        items: { v: 3, hit: { kind: 'bottle', s: 3 } },
      }),
    ];
    const m = liveModel(riders, null, { name: 'Anna', route: { name: 'Alpe', lengthM: 13_800 } });
    expect(m.focus).toMatchObject({
      name: 'Anna',
      power: '230',
      speed: '32.4',
      distance: '5.00',
      heartRate: '150',
    });
    expect(m.progress).toEqual({ fraction: 0.5, label: '6.9 of 13.8 km · Alpe' });
    expect(m.rows.map((r) => [r.name, r.gap, r.focus])).toEqual([
      ['Ben', '+150 m', false],
      ['Anna', '', true],
      ['Cleo', '−1.5 km', false],
    ]);
    // Tapping Cleo: her numbers, her items; no route progress (the route belongs to Anna).
    const c = liveModel(riders, 'peer-c', {
      name: 'Anna',
      route: { name: 'Alpe', lengthM: 13_800 },
    });
    expect(c.focus?.name).toBe('Cleo');
    expect(c.items).toBe('Hit: water bottle');
    expect(c.progress).toBeNull();
  });

  it('nobody there yet; missing heart rate', () => {
    expect(liveModel([], null, { name: 'Anna' })).toEqual({
      focus: null,
      focusPeerId: null,
      progress: null,
      items: null,
      rows: [],
    });
    expect(liveModel([rider({ heartRateBpm: null })], null, null).focus?.heartRate).toBe('–');
  });

  it('cooldown and names', () => {
    expect(cooldownText(4100)).toBe('Cheer again in 5 s');
    expect(cooldownText(0)).toBe('Cheer again in 1 s');
    expect(cleanName('  \u0000Sam‮  ')).toBe('Sam');
  });
});
