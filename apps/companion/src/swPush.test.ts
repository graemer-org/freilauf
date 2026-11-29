/**
 * The service worker's push handlers (ADR 0015) with a mock `self`: a push shows "Anna is
 * riding" tagged per rider (a repeat replaces it), an unreadable push still shows something
 * (userVisibleOnly), a tap focuses an open page and tells it whom to watch or opens the page at
 * that rider, and a renewed subscription keeps the circle's key. Also checks that the build
 * turns this file into plain JavaScript inside sw.js.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { encodeRidingPush } from '@freilauf/p2p';
import { transformWithOxc } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  installPushHandlers,
  openUrl,
  parseRidingPush,
  ridingNotification,
  type ServiceWorkerLike,
} from './swPush';

const SCOPE = 'https://example.org/freilauf/companion/';
const payload = encodeRidingPush({
  name: 'Anna',
  mode: 'route',
  route: 'Isar valley',
  since: Date.UTC(2026, 10, 29, 18),
  c: '0123456789abcdef',
  r: 'anna000001',
  watch: true,
});

function mockSelf(clients: { url: string }[] = []) {
  const handlers = new Map<string, (e: unknown) => void>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const posted: unknown[] = [];
  const focused: string[] = [];
  const opened: string[] = [];
  const subscribed: unknown[] = [];
  const sw = {
    registration: {
      scope: SCOPE,
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
      pushManager: {
        subscribe: async (o: unknown) => {
          subscribed.push(o);
          return {};
        },
      },
    },
    clients: {
      matchAll: async () =>
        clients.map((c) => ({
          url: c.url,
          focus: async () => void focused.push(c.url),
          postMessage: (m: unknown) => void posted.push(m),
        })),
      openWindow: async (url: string) => void opened.push(url),
    },
    addEventListener: (type: string, fn: (e: unknown) => void) => void handlers.set(type, fn),
  };
  installPushHandlers(sw as unknown as ServiceWorkerLike);
  const fire = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    return waits.length;
  };
  return { fire, shown, posted, focused, opened, subscribed };
}

describe('the push handler', () => {
  it('shows "Anna is riding" with the route, tagged per circle and rider', async () => {
    const m = mockSelf();
    expect(await m.fire('push', { data: { text: () => payload } })).toBe(1);
    expect(m.shown).toEqual([
      {
        title: 'Anna is riding',
        options: expect.objectContaining({
          body: 'Isar valley · tap to watch',
          tag: 'ride-0123456789abcdef-anna000001',
          data: { c: '0123456789abcdef', r: 'anna000001', watch: true },
        }),
      },
    ]);
    // The same rider again: the same tag (the browser replaces the old notification).
    await m.fire('push', { data: { text: () => payload } });
    expect(m.shown[1]!.options['tag']).toBe(m.shown[0]!.options['tag']);
  });

  it('without a route says the kind of ride; without watching, "tap to open"', () => {
    const n = parseRidingPush(
      encodeRidingPush({
        name: 'Ben',
        mode: 'workout',
        since: 1,
        c: '0123456789abcdef',
        r: 'ben0000001',
      }),
    );
    expect(ridingNotification(n)).toMatchObject({
      title: 'Ben is riding',
      options: { body: 'Workout · tap to open' },
    });
  });

  it('an unreadable push still shows a plain notification (userVisibleOnly)', async () => {
    const m = mockSelf();
    await m.fire('push', { data: { text: () => 'garbage' } });
    await m.fire('push', { data: null });
    await m.fire('push', {
      data: {
        text: () => {
          throw new Error('not text');
        },
      },
    });
    expect(m.shown.map((s) => [s.title, s.options['body']])).toEqual([
      ['Freilauf', 'A friend of your circle is riding.'],
      ['Freilauf', 'A friend of your circle is riding.'],
      ['Freilauf', 'A friend of your circle is riding.'],
    ]);
  });

  it('cleans names: no control or direction characters, cut to length', () => {
    const n = parseRidingPush(
      JSON.stringify({
        v: 1,
        type: 'riding',
        name: `An‮na\u0007${'x'.repeat(40)}`,
        mode: 'nap',
        c: '0123456789abcdef',
        r: 'anna000001',
      }),
    );
    expect(n?.name).toBe(`Anna${'x'.repeat(20)}`);
    expect(n?.mode).toBe('free');
    expect(
      parseRidingPush(
        JSON.stringify({ v: 1, type: 'riding', name: 'A', c: 'zz', r: 'anna000001' }),
      ),
    ).toBeNull();
    expect(parseRidingPush(JSON.stringify({ v: 2, type: 'riding' }))).toBeNull();
  });
});

describe('the notificationclick handler', () => {
  const tap = (data: unknown) => {
    let closed = false;
    return {
      event: { notification: { data, close: () => void (closed = true) } },
      closed: () => closed,
    };
  };

  it('focuses an open page and tells it whom to watch', async () => {
    const m = mockSelf([{ url: 'https://other.example/' }, { url: `${SCOPE}#` }]);
    const t = tap({ c: '0123456789abcdef', r: 'anna000001', watch: true });
    await m.fire('notificationclick', t.event);
    expect(t.closed()).toBe(true);
    expect(m.focused).toEqual([`${SCOPE}#`]);
    expect(m.posted).toEqual([
      { type: 'freilauf-open', watch: 'anna000001', circle: '0123456789abcdef' },
    ]);
    expect(m.opened).toEqual([]);
  });

  it('opens the page at the rider when none is open (fragment only, never a query)', async () => {
    const m = mockSelf();
    await m.fire('notificationclick', tap({ c: '0123456789abcdef', r: 'anna000001' }).event);
    expect(m.opened).toEqual([`${SCOPE}#watch=anna000001&circle=0123456789abcdef`]);
    const plain = mockSelf();
    await plain.fire('notificationclick', tap({ c: '<script>', r: 'x' }).event);
    expect(plain.opened).toEqual([SCOPE]);
    expect(openUrl(SCOPE, null)).toBe(SCOPE);
  });
});

describe('pushsubscriptionchange', () => {
  it('subscribes again with the old key', async () => {
    const m = mockSelf();
    const key = new Uint8Array(65).fill(4).buffer;
    await m.fire('pushsubscriptionchange', {
      oldSubscription: { options: { applicationServerKey: key } },
    });
    expect(m.subscribed).toEqual([{ userVisibleOnly: true, applicationServerKey: key }]);
    expect(await m.fire('pushsubscriptionchange', { oldSubscription: null })).toBe(0);
  });
});

describe('the build', () => {
  it('this module becomes plain JavaScript that installs itself (as vite.config.ts does it)', async () => {
    const file = path.join(import.meta.dirname, 'swPush.ts');
    const { code } = await transformWithOxc(readFileSync(file, 'utf8'), file, { lang: 'ts' });
    const js = `${code.replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, '').replace(/^export\s*\{[^}]*\};?\s*$/gm, '')}\ninstallPushHandlers(self);\n`;
    expect(js).not.toMatch(/^\s*(export|import)\b/m);
    expect(js).not.toMatch(/:\s*(string|boolean|unknown)\b[,)=]/);
    const handlers: string[] = [];
    const self = {
      addEventListener: (t: string) => void handlers.push(t),
      registration: {},
      clients: {},
    };
    new Function('self', js)(self);
    expect(handlers).toEqual(['push', 'notificationclick', 'pushsubscriptionchange']);
  });
});
