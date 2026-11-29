/**
 * "Notify me when friends ride" on the page (ADR 0015): what the page offers on which browser
 * (iPhone in Safari: install first; installed on old iOS; no push; blocked), and the controller
 * with fake browser objects: permission, subscribing with the circle's key, the record it
 * announces, refresh on a changed or lost subscription, switching off (a removal), leaving.
 */
import {
  circleVapidKeys,
  generateCircleSecret,
  p256PublicKey,
  toBase64Url,
  type Circle,
} from '@freilauf/p2p';
import { describe, expect, it } from 'vitest';
import {
  availabilityText,
  detectPushEnv,
  parseOpenFragment,
  pushAvailability,
  PushController,
  type BrowserSubscription,
  type PushDeps,
  type PushEnv,
  type RegistrationLike,
} from './push';

const T0 = Date.UTC(2026, 10, 29, 18);
const OK: PushEnv = {
  secure: true,
  serviceWorker: true,
  pushManager: true,
  notification: true,
  permission: 'default',
  ios: false,
  standalone: false,
};

describe('what the page offers', () => {
  it('per browser', () => {
    expect(pushAvailability(OK)).toBe('ok');
    // iPhone in Safari (even when Safari has the APIs): install first.
    expect(pushAvailability({ ...OK, ios: true })).toBe('ios-install');
    expect(pushAvailability({ ...OK, ios: true, pushManager: false })).toBe('ios-install');
    // Installed on an old iPhone: too old.
    expect(pushAvailability({ ...OK, ios: true, standalone: true, pushManager: false })).toBe(
      'ios-old',
    );
    expect(pushAvailability({ ...OK, ios: true, standalone: true })).toBe('ok');
    expect(pushAvailability({ ...OK, pushManager: false })).toBe('unsupported');
    expect(pushAvailability({ ...OK, serviceWorker: false })).toBe('unsupported');
    expect(pushAvailability({ ...OK, secure: false })).toBe('insecure');
    expect(pushAvailability({ ...OK, permission: 'denied' })).toBe('denied');
    expect(availabilityText('ios-install')).toMatch(/Add to Home Screen.*iOS 16\.4/);
    expect(availabilityText('ok')).toBe('');
  });

  it('detects iPhones, iPads posing as Macs, and the installed (standalone) mode', () => {
    const base = {
      isSecureContext: true,
      navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7)', serviceWorker: {} },
      matchMedia: () => ({ matches: false }),
      PushManager: function PushManager() {},
      Notification: { permission: 'default' },
    };
    expect(detectPushEnv(base)).toEqual({ ...OK });
    const iphone = {
      ...base,
      navigator: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)',
        serviceWorker: {},
      },
    };
    expect(pushAvailability(detectPushEnv(iphone))).toBe('ios-install');
    const ipad = {
      ...base,
      navigator: {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        maxTouchPoints: 5,
        serviceWorker: {},
      },
    };
    expect(detectPushEnv(ipad).ios).toBe(true);
    const installed = {
      ...iphone,
      matchMedia: (q: string) => ({ matches: q.includes('standalone') }),
    };
    expect(pushAvailability(detectPushEnv(installed))).toBe('ok');
    const oldInstalled = {
      ...installed,
      PushManager: undefined,
      navigator: { ...iphone.navigator, standalone: true },
    };
    expect(pushAvailability(detectPushEnv(oldInstalled))).toBe('ios-old');
    expect(pushAvailability(detectPushEnv({ ...base, Notification: undefined }))).toBe(
      'unsupported',
    );
  });

  it('reads the fragment a tapped notification opens', () => {
    expect(parseOpenFragment('#watch=anna000001&circle=0123456789abcdef')).toEqual({
      watch: 'anna000001',
      circle: '0123456789abcdef',
    });
    expect(parseOpenFragment('#c=ABC&n=x')).toBeNull();
    expect(parseOpenFragment('#watch=<b>&circle=0123456789abcdef')).toBeNull();
  });
});

/** A fake browser: one push manager, subscriptions with real P-256 public keys. */
function fakeBrowser(env: PushEnv = { ...OK }) {
  let n = 0;
  let current: (BrowserSubscription & { key: Uint8Array; unsubscribed: boolean }) | null = null;
  const calls: string[] = [];
  const make = (key: Uint8Array) => {
    n++;
    const d = new Uint8Array(32);
    d[0] = 5;
    d[31] = n;
    const sub = {
      endpoint: `https://fcm.googleapis.com/fcm/send/sub${n}`,
      key,
      unsubscribed: false,
      options: { applicationServerKey: key.slice().buffer as ArrayBuffer },
      toJSON: () => ({
        endpoint: sub.endpoint,
        keys: {
          p256dh: toBase64Url(p256PublicKey(d)),
          auth: toBase64Url(new Uint8Array(16).fill(n)),
        },
      }),
      unsubscribe: async () => {
        calls.push('unsubscribe');
        sub.unsubscribed = true;
        if (current === sub) current = null;
        return true;
      },
    };
    return sub;
  };
  const reg: RegistrationLike = {
    pushManager: {
      getSubscription: async () => current,
      subscribe: async (o) => {
        calls.push('subscribe');
        if (!o.userVisibleOnly) throw new Error('userVisibleOnly');
        current = make(new Uint8Array(o.applicationServerKey));
        return current;
      },
    },
  };
  const store = new Map<string, string>();
  let now = T0;
  let answer = 'granted';
  const deps: PushDeps = {
    env: () => env,
    registration: async () => reg,
    requestPermission: async () => {
      calls.push('permission');
      env.permission = answer as PushEnv['permission'];
      return answer;
    },
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    now: () => now,
  };
  return {
    env,
    deps,
    calls,
    store,
    current: () => current,
    /** The browser renewed the subscription on its own (pushsubscriptionchange). */
    renew: (key: Uint8Array) => {
      current = make(key);
    },
    lose: () => {
      current = null;
    },
    setNow: (t: number) => {
      now = t;
    },
    answer: (a: string) => {
      answer = a;
    },
  };
}

describe('PushController', () => {
  const circle: Circle = { name: 'Crew', secret: generateCircleSecret() };

  it('switching on asks for permission, subscribes with the circle key and announces the record', async () => {
    const b = fakeBrowser();
    const c = new PushController(b.deps, 'sam0000001', 'Sam');
    await c.open(circle);
    expect(c.view()).toMatchObject({ availability: 'ok', enabled: false, knownTo: [] });
    expect(c.own()).toBeNull();
    await c.enable();
    expect(b.calls).toEqual(['permission', 'subscribe']);
    const keys = await circleVapidKeys(circle.secret);
    expect([...b.current()!.key]).toEqual([...keys.publicKey]);
    const own = c.own()!;
    expect(own).toMatchObject({
      id: 'sam0000001',
      name: 'Sam',
      updatedAt: T0,
      endpoint: b.current()!.endpoint,
    });
    expect(c.view().enabled).toBe(true);
    // An app confirms; a stale confirmation is ignored.
    c.acked('anna000001', 'Anna', T0);
    c.acked('ben0000001', 'Ben', T0 - 5);
    expect(c.view().knownTo).toEqual(['Anna']);
    // Kept on the phone: a reload knows it.
    const again = new PushController(b.deps, 'sam0000001', 'Sam');
    await again.open(circle);
    expect(again.view()).toMatchObject({ enabled: true, knownTo: ['Anna'] });
    expect(again.own()).toEqual(own);
    // Another circle starts from nothing.
    const other = new PushController(b.deps, 'sam0000001', 'Sam');
    await other.open({ name: 'Other', secret: generateCircleSecret() });
    expect(other.view().enabled).toBe(false);
  });

  it('a refused or blocked permission leaves it off with a reason', async () => {
    const b = fakeBrowser();
    b.answer('default');
    const c = new PushController(b.deps, 'sam0000001', 'Sam');
    await c.open(circle);
    await c.enable();
    expect(c.view()).toMatchObject({ enabled: false });
    expect(c.view().error).toMatch(/not allowed/);
    b.answer('denied');
    await c.enable();
    expect(c.view().availability).toBe('denied');
    expect(b.calls.filter((x) => x === 'subscribe')).toEqual([]);
  });

  it('on an iPhone in the browser nothing is asked: the page explains how to install', async () => {
    const b = fakeBrowser({ ...OK, ios: true });
    const c = new PushController(b.deps, 'sam0000001', 'Sam');
    await c.open(circle);
    await c.enable();
    expect(b.calls).toEqual([]);
    expect(c.view()).toMatchObject({ availability: 'ios-install', enabled: false });
  });

  it('re-announces a renewed or lost subscription, a new name, and once a day', async () => {
    const b = fakeBrowser();
    const c = new PushController(b.deps, 'sam0000001', 'Sam');
    await c.open(circle);
    await c.enable();
    const first = c.own()!;
    b.setNow(T0 + 60_000);
    await c.refresh();
    expect(c.own()).toEqual(first);
    // The browser renewed it with the same key.
    const keys = await circleVapidKeys(circle.secret);
    b.renew(keys.publicKey);
    await c.refresh();
    expect(c.own()!.endpoint).not.toBe(first.endpoint);
    expect(c.own()!.updatedAt).toBe(T0 + 60_000);
    // A subscription for some other key (an old build): replaced.
    b.renew(new Uint8Array(65).fill(4));
    await c.refresh();
    expect([...b.current()!.key]).toEqual([...keys.publicKey]);
    // Lost entirely: subscribed again.
    b.lose();
    await c.refresh();
    expect(b.current()).not.toBeNull();
    const before = c.own()!;
    c.rename('Sammy');
    expect(c.own()).toMatchObject({ name: 'Sammy', endpoint: before.endpoint });
    b.setNow(T0 + 2 * 86_400_000);
    await c.refresh();
    expect(c.own()!.updatedAt).toBe(T0 + 2 * 86_400_000);
  });

  it('switching off unsubscribes and announces a removal; leaving forgets everything', async () => {
    const b = fakeBrowser();
    const c = new PushController(b.deps, 'sam0000001', 'Sam');
    await c.open(circle);
    await c.enable();
    c.acked('anna000001', 'Anna', T0);
    b.setNow(T0 + 1000);
    await c.disable();
    expect(b.current()).toBeNull();
    expect(c.own()).toEqual({ id: 'sam0000001', name: 'Sam', updatedAt: T0 + 1000, removed: true });
    expect(c.view()).toMatchObject({ enabled: false, knownTo: [] });
    await c.enable();
    expect(c.own()?.removed).toBeUndefined();
    await c.forget();
    expect(b.current()).toBeNull();
    expect(b.store.size).toBe(0);
    expect(c.own()).toBeNull();
  });
});
