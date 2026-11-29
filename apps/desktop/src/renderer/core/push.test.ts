import { p256PublicKey, toBase64Url, type LivePushSubscription } from '@freilauf/p2p';
import { describe, expect, it } from 'vitest';
import {
  agoText,
  phoneRows,
  pushDue,
  PushStore,
  pushTargets,
  PUSH_STORAGE_KEY,
  RidePushTrigger,
} from './push';

const T0 = Date.UTC(2026, 10, 29, 18);

function sub(id: string, name: string, updatedAt = T0): LivePushSubscription {
  const d = new Uint8Array(32);
  d[0] = 1;
  d[31] = id.length;
  return {
    id,
    name,
    updatedAt,
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    p256dh: toBase64Url(p256PublicKey(d)),
    auth: toBase64Url(new Uint8Array(16).fill(3)),
  };
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe('RidePushTrigger', () => {
  it('fires once after 60 s of riding; pauses do not count; nothing without a new ride', () => {
    const t = new RidePushTrigger();
    let now = T0;
    const run = (state: 'idle' | 'riding' | 'paused', s: number) => {
      let fired = 0;
      for (let i = 0; i < s * 4; i++) {
        now += 250;
        if (t.tick(state, now)) fired++;
      }
      return fired;
    };
    // Riding without rideStarted (e.g. a resumed ride after an app restart): never.
    expect(run('riding', 90)).toBe(0);
    t.rideStarted();
    expect(run('riding', 40)).toBe(0);
    expect(run('paused', 600)).toBe(0);
    expect(run('riding', 21)).toBe(1);
    expect(run('riding', 600)).toBe(0);
    // A ride that ends before a minute is never announced.
    run('idle', 1);
    t.rideStarted();
    expect(run('riding', 59)).toBe(0);
    expect(run('idle', 1)).toBe(0);
    expect(run('riding', 120)).toBe(0);
  });

  it('a long gap between ticks (a sleeping machine) counts at most 5 s', () => {
    const t = new RidePushTrigger();
    t.rideStarted();
    expect(t.tick('riding', T0)).toBe(false);
    expect(t.tick('riding', T0 + 3_600_000)).toBe(false);
  });
});

describe('rate limit and targets', () => {
  it('once per 30 minutes per circle', () => {
    expect(pushDue(0, T0)).toBe(true);
    expect(pushDue(T0 - 29 * 60_000, T0)).toBe(false);
    expect(pushDue(T0 - 30 * 60_000, T0)).toBe(true);
    // A clock that went backwards does not block it forever.
    expect(pushDue(T0 + 3_600_000, T0)).toBe(true);
  });

  it('skips the rider’s own phone (same name or member id), at most 50', () => {
    const subs = [
      sub('sam0000001', 'Sam'),
      sub('anna000002', ' ANNA '),
      sub('mine000001', 'Other'),
    ];
    expect(pushTargets(subs, 'Anna', 'mine000001').map((s) => s.name)).toEqual(['Sam']);
    const many = Array.from({ length: 60 }, (_, i) =>
      sub(`phone${String(i).padStart(4, '0')}`, `F${i}`),
    );
    expect(pushTargets(many, 'Anna', 'x0000000')).toHaveLength(50);
    const rows = phoneRows(subs, 'Anna', 'nobody00', T0 + 3 * 86_400_000);
    expect(rows.map((r) => [r.name, r.own, r.refreshed])).toEqual([
      ['Other', false, 'refreshed 3 days ago'],
      ['Sam', false, 'refreshed 3 days ago'],
      [' ANNA ', true, 'refreshed 3 days ago'],
    ]);
    expect(agoText(30_000)).toBe('just now');
    expect(agoText(12 * 60_000)).toBe('12 min ago');
    expect(agoText(3 * 3_600_000)).toBe('3 h ago');
  });
});

describe('PushStore', () => {
  it('persists the switch, the last send and the phones per circle; ignores junk', () => {
    const storage = new MemoryStorage();
    const a = new PushStore(storage, T0);
    expect(a.notifying()).toEqual([]);
    a.setNotify('circle01', true);
    a.circle('circle01').subs.merge(sub('sam0000001', 'Sam'), T0);
    a.circle('circle01').lastSentAt = T0;
    a.save();
    const b = new PushStore(storage, T0 + 1000);
    expect(b.notifying()).toEqual(['circle01']);
    expect(
      b
        .circle('circle01')
        .subs.live(T0)
        .map((s) => s.name),
    ).toEqual(['Sam']);
    expect(b.circle('circle01').lastSentAt).toBe(T0);
    b.forget('circle01');
    expect(new PushStore(storage, T0).has('circle01')).toBe(false);
    storage.setItem(
      PUSH_STORAGE_KEY,
      '{"circles":{"BAD ID":{},"ok01":{"notify":"yes","subs":[{"x":1}]}}}',
    );
    const c = new PushStore(storage, T0);
    expect(c.has('BAD ID')).toBe(false);
    expect(c.circle('ok01').notify).toBe(false);
    expect(c.circle('ok01').subs.all(T0)).toEqual([]);
    storage.setItem(PUSH_STORAGE_KEY, 'not json');
    expect(new PushStore(storage, T0).notifying()).toEqual([]);
  });
});
