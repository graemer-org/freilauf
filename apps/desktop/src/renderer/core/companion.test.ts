import { generateCircleSecret, type MeetingPointMember } from '@freilauf/p2p';
import { describe, expect, it } from 'vitest';
import {
  CHEER_BUBBLE_MS,
  CHEER_DISPLAY_GAP_MS,
  CheerFeed,
  cheerSummary,
  COMPANION_STORAGE_KEY,
  CompanionStore,
  formatSince,
  meetingPointRows,
  newCircle,
  parseCompanionData,
  presenceFor,
  watchingLabel,
} from './companion';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('stored circles', () => {
  it('keeps a stable member id, adds, switches and leaves circles', () => {
    const storage = new MemoryStorage();
    const store = new CompanionStore(storage);
    const memberId = store.data.memberId;
    expect(memberId).toMatch(/^[a-z0-9]{16}$/);
    expect(store.data.prefs).toEqual({
      presence: false,
      allowWatch: false,
      muteCheers: false,
      showChalk: true,
    });
    const a = store.add({ name: 'Crew', secret: generateCircleSecret() }, 1);
    const b = store.add({ name: 'Club', secret: generateCircleSecret() }, 2);
    if (a === 'too-many' || b === 'too-many') throw new Error('unexpected');
    expect(store.active?.id).toBe(b.id);
    // The same secret again: no duplicate, just active.
    expect(store.add({ name: 'Other name', secret: a.secret }, 3)).toEqual(a);
    expect(store.active?.id).toBe(a.id);
    store.setPrefs({ presence: true, allowWatch: true });
    // A second instance reads the same.
    const again = new CompanionStore(storage);
    expect(again.data.memberId).toBe(memberId);
    expect(again.data.circles.map((c) => c.name)).toEqual(['Crew', 'Club']);
    expect(again.data.prefs.presence).toBe(true);
    again.remove(a.id);
    expect(again.active?.id).toBe(b.id);
    again.remove(b.id);
    // Without any circle the meeting point is off.
    expect(again.data.prefs.presence).toBe(false);
    expect(again.active).toBeNull();
  });

  it('never trusts what is stored', () => {
    const good = generateCircleSecret();
    const data = parseCompanionData(
      JSON.stringify({
        memberId: 'NOT VALID',
        circles: [
          { id: 'abcd1234', name: 'Ok', secret: good, signallingUrl: 'javascript:x' },
          { id: 'zz', name: 'Bad id', secret: good },
          { id: 'abcd5678', name: 'Bad secret', secret: 'AAAA' },
          { id: 'abcd9999', name: 'Duplicate', secret: good },
          'junk',
        ],
        activeId: 'nope',
        prefs: { presence: 'yes', muteCheers: true },
      }),
    );
    expect(data.memberId).toMatch(/^[a-z0-9]{16}$/);
    expect(data.circles.map((c) => c.name)).toEqual(['Ok']);
    expect(data.circles[0]!.signallingUrl).toBeUndefined();
    expect(data.activeId).toBe('abcd1234');
    expect(data.prefs).toEqual({
      presence: false,
      allowWatch: false,
      muteCheers: true,
      showChalk: true,
    });
    expect(parseCompanionData('{').circles).toEqual([]);
    expect(COMPANION_STORAGE_KEY).toBe('freilauf.companion.v1');
  });

  it('a new circle takes the own server and custom relays from Settings → Group', () => {
    const defaults = ['wss://a.example', 'wss://b.example'];
    const plain = newCircle(
      '  Tuesday crew ',
      { useOwnServer: false, signallingUrl: 'wss://x', relayUrls: defaults },
      defaults,
    );
    expect(plain).toMatchObject({ name: 'Tuesday crew' });
    expect(plain.relayUrls).toBeUndefined();
    expect(plain.signallingUrl).toBeUndefined();
    const own = newCircle(
      '',
      { useOwnServer: true, signallingUrl: 'ws://127.0.0.1:8787', relayUrls: ['wss://c.example'] },
      defaults,
    );
    expect(own).toMatchObject({
      name: 'Friends',
      signallingUrl: 'ws://127.0.0.1:8787',
      relayUrls: ['wss://c.example'],
    });
  });
});

describe('presence the app announces', () => {
  const base = {
    since: 1000,
    mode: 'route' as const,
    route: { name: 'Alpe', lengthM: 13_800 },
    groupInvite: null,
    watchInvite: null,
    allowWatch: false,
  };

  it('idle: no mode, no route, no invite', () => {
    expect(presenceFor({ ...base, riding: false })).toEqual({ state: 'idle', since: 1000 });
  });

  it('riding alone: watchable only when allowed; the watch room once open', () => {
    expect(presenceFor({ ...base, riding: true })).toEqual({
      state: 'riding',
      since: 1000,
      mode: 'route',
      route: { name: 'Alpe', lengthM: 13_800 },
    });
    expect(
      presenceFor({ ...base, riding: true, allowWatch: true, watchInvite: 'freilauf://join/X' }),
    ).toMatchObject({
      invite: 'freilauf://join/X',
      watch: true,
    });
    expect(
      presenceFor({ ...base, riding: true, allowWatch: true, watchInvite: 'freilauf://join/X' })
        .join,
    ).toBeUndefined();
  });

  it('in a group ride: its invite lets friends ride along — only when allowed', () => {
    const g = { ...base, riding: false, mode: 'group' as const, groupInvite: 'freilauf://join/G' };
    expect(presenceFor(g).invite).toBeUndefined();
    expect(presenceFor({ ...g, allowWatch: true })).toMatchObject({
      invite: 'freilauf://join/G',
      join: true,
      watch: true,
    });
  });
});

describe('meeting point rows', () => {
  const now = 10_000_000;
  const member = (m: Partial<MeetingPointMember>): MeetingPointMember => ({
    peerId: 'p',
    id: 'id00000001',
    name: 'Anna',
    state: 'idle',
    since: now,
    lastSeenAt: now,
    ...m,
  });

  it('says who rides how long and what, and offers Join / Watch', () => {
    const [row] = meetingPointRows(
      [
        member({
          state: 'riding',
          since: now - 23 * 60_000,
          mode: 'group',
          route: { name: 'Alpe', lengthM: 13_800 },
          invite: 'freilauf://join/X',
          join: true,
          watch: true,
        }),
      ],
      now,
      { riding: false, inGroup: false },
    );
    expect(row).toMatchObject({
      status: 'Riding · 23 min',
      detail: 'Group ride · Alpe 13.8 km',
      canJoin: true,
      canWatch: true,
    });
    // While riding oneself or already in a group: neither.
    const [busy] = meetingPointRows(
      [member({ state: 'riding', invite: 'freilauf://join/X', join: true, watch: true })],
      now,
      {
        riding: true,
        inGroup: true,
      },
    );
    expect(busy).toMatchObject({ canJoin: false, canWatch: false });
    const [phone] = meetingPointRows([member({ phone: true })], now, {
      riding: false,
      inGroup: false,
    });
    expect(phone).toMatchObject({ status: 'Online on a phone', canJoin: false, canWatch: false });
  });

  it('formats durations', () => {
    expect(formatSince(59_000)).toBe('0 min');
    expect(formatSince(65 * 60_000)).toBe('1 h 05 min');
  });
});

describe('cheers: display throttle and tally', () => {
  it('shows one at a time, at most one new bubble per gap, and counts every cheer', () => {
    const feed = new CheerFeed();
    let t = 0;
    feed.push({ kind: 'clap', fromName: 'Anna' }, t);
    expect(feed.current).toMatchObject({ from: 'Anna', emoji: '👏', count: 1 });
    feed.push({ kind: 'allez', fromName: 'Ben' }, t + 10);
    // Still Anna: Ben waits for the display gap.
    expect(feed.tick(t + 100)?.from).toBe('Anna');
    t += CHEER_DISPLAY_GAP_MS;
    expect(feed.tick(t)?.from).toBe('Ben');
    expect(feed.tick(t + CHEER_BUBBLE_MS)).toBeNull();
    expect(feed.tally).toEqual({ count: 2, names: ['Anna', 'Ben'] });
  });

  it('merges a flood into the last waiting bubble instead of queueing forever', () => {
    const feed = new CheerFeed();
    for (let i = 0; i < 10; i++) feed.push({ kind: 'flame', fromName: 'Cleo' }, 0);
    const shown: number[] = [];
    for (let t = 0; t < 20_000; t += 250) {
      const b = feed.tick(t);
      if (b && shown.at(-1) !== b.id) shown.push(b.id);
    }
    expect(shown.length).toBeLessThanOrEqual(4);
    expect(feed.tally.count).toBe(10);
  });

  it('muted: nothing shown, still counted; unknown kinds ignored; names sanitised', () => {
    const feed = new CheerFeed();
    feed.muted = true;
    feed.push({ kind: 'clap', fromName: 'Anna' }, 0);
    expect(feed.tick(0)).toBeNull();
    feed.push({ kind: 'confetti', fromName: 'Eve' }, 0);
    feed.muted = false;
    feed.push({ kind: 'bell', fromName: '‮<b>Ben</b>\u0000' }, 0);
    expect(feed.current?.from).toBe('<b>Ben</b>');
    expect(feed.tally).toEqual({ count: 2, names: ['Anna', '<b>Ben</b>'] });
    feed.reset();
    expect(feed.tally.count).toBe(0);
  });

  it('summary and watching lines', () => {
    expect(cheerSummary({ count: 0, names: [] })).toBeNull();
    expect(cheerSummary({ count: 1, names: ['Anna'] })).toBe('1 cheer from Anna');
    expect(cheerSummary({ count: 7, names: ['Anna', 'Ben'] })).toBe('7 cheers from Anna, Ben');
    expect(cheerSummary({ count: 12, names: ['A', 'B', 'C', 'D', 'E'] })).toBe(
      '12 cheers from A, B, C and 2 more',
    );
    expect(watchingLabel([])).toBeNull();
    expect(watchingLabel(['Sam'])).toBe('Sam is watching');
    expect(watchingLabel(['Sam', 'Kim'])).toBe('2 watching');
  });
});
