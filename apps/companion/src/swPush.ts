/**
 * The service worker's part of "Notify me when friends ride" (ADR 0015). The browser receives the
 * push from its push service and decrypts it (RFC 8291) — this code only gets the plaintext:
 *
 *   {"v":1,"type":"riding","name":"Anna","mode":"route","route":"Isar valley","since":…,
 *    "c":"<circle tag>","r":"<rider id>","watch":true}
 *
 * - `push`: shows "Anna is riding" / "Isar valley · tap to watch", tagged per circle and rider so a
 *   repeat replaces the old one. A push must always show something (`userVisibleOnly`), so an
 *   unreadable one shows a plain "A friend of your circle is riding".
 * - `notificationclick`: focuses an open companion page and tells it which circle and rider
 *   (`postMessage`), or opens the page at `./#watch=<rider>&circle=<tag>`; the page watches the
 *   rider if they are still riding.
 * - `pushsubscriptionchange`: subscribes again with the same key; the page notices the new
 *   subscription the next time it opens and announces it.
 *
 * Self-contained on purpose (no imports): vite.config.ts strips the types and appends it to the
 * generated sw.js. Text from the payload only ever goes into notification text.
 */

export interface RidingNotice {
  name: string;
  mode: string;
  route: string;
  c: string;
  r: string;
  watch: boolean;
}

const MODES: Record<string, string> = {
  free: 'Free ride',
  route: 'Route',
  workout: 'Workout',
  rumble: 'Freilauf Rumble',
  group: 'Group ride',
};

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // No control or bidi-override characters; one line.
  const s = value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return [...s].slice(0, max).join('');
}

/** The decrypted payload, validated; null when it is not a riding notification. */
export function parseRidingPush(text: string): RidingNotice | null {
  if (text.length > 3000) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o['v'] !== 1 || o['type'] !== 'riding') return null;
  const name = clean(o['name'], 24);
  const c = typeof o['c'] === 'string' && /^[0-9a-f]{16}$/.test(o['c']) ? o['c'] : '';
  const r = typeof o['r'] === 'string' && /^[a-z0-9]{8,24}$/.test(o['r']) ? o['r'] : '';
  if (!name || !c || !r) return null;
  const mode =
    typeof o['mode'] === 'string' && Object.prototype.hasOwnProperty.call(MODES, o['mode'])
      ? o['mode']
      : 'free';
  return { name, mode, route: clean(o['route'], 48), c, r, watch: o['watch'] === true };
}

export interface NotificationSpec {
  title: string;
  options: {
    body: string;
    tag: string;
    icon: string;
    badge: string;
    lang: string;
    data: { c: string; r: string; watch: boolean } | null;
  };
}

/** "Anna is riding" · "Isar valley · tap to watch". */
export function ridingNotification(n: RidingNotice | null): NotificationSpec {
  const base = { icon: './icon-192.png', badge: './icon-192.png', lang: 'en' };
  if (!n) {
    return {
      title: 'Freilauf',
      options: {
        ...base,
        body: 'A friend of your circle is riding.',
        tag: 'freilauf-riding',
        data: null,
      },
    };
  }
  const what = n.route || MODES[n.mode] || 'Riding';
  return {
    title: `${n.name} is riding`,
    options: {
      ...base,
      body: `${what} · ${n.watch ? 'tap to watch' : 'tap to open'}`,
      tag: `ride-${n.c}-${n.r}`,
      data: { c: n.c, r: n.r, watch: n.watch },
    },
  };
}

/** Where a tap leads: the page with the circle and rider in the fragment (never sent to a server). */
export function openUrl(scope: string, data: { c: string; r: string } | null): string {
  if (!data) return scope;
  return new URL(`./#watch=${data.r}&circle=${data.c}`, scope).href;
}

// ─────────────────────────── the handlers ───────────────────────────

interface ExtendableEventLike {
  waitUntil(p: Promise<unknown>): void;
}

interface PushEventLike extends ExtendableEventLike {
  data: { text(): string } | null;
}

interface NotificationEventLike extends ExtendableEventLike {
  notification: { data: unknown; close(): void };
}

interface SubscriptionChangeEventLike extends ExtendableEventLike {
  oldSubscription?: { options?: { applicationServerKey?: ArrayBuffer | null } } | null;
}

interface WindowClientLike {
  url: string;
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

export interface ServiceWorkerLike {
  registration: {
    scope: string;
    showNotification(title: string, options: NotificationSpec['options']): Promise<void>;
    pushManager?: {
      subscribe(options: {
        userVisibleOnly: true;
        applicationServerKey: ArrayBuffer;
      }): Promise<unknown>;
    };
  };
  clients: {
    matchAll(options: {
      type: 'window';
      includeUncontrolled: true;
    }): Promise<readonly WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(type: 'push', fn: (e: PushEventLike) => void): void;
  addEventListener(type: 'notificationclick', fn: (e: NotificationEventLike) => void): void;
  addEventListener(
    type: 'pushsubscriptionchange',
    fn: (e: SubscriptionChangeEventLike) => void,
  ): void;
}

function noticeData(value: unknown): { c: string; r: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const d = value as Record<string, unknown>;
  return typeof d['c'] === 'string' &&
    /^[0-9a-f]{16}$/.test(d['c']) &&
    typeof d['r'] === 'string' &&
    /^[a-z0-9]{8,24}$/.test(d['r'])
    ? { c: d['c'], r: d['r'] }
    : null;
}

export function installPushHandlers(sw: ServiceWorkerLike): void {
  sw.addEventListener('push', (e) => {
    let text = '';
    try {
      text = e.data?.text() ?? '';
    } catch {
      text = '';
    }
    const spec = ridingNotification(parseRidingPush(text));
    e.waitUntil(sw.registration.showNotification(spec.title, spec.options));
  });

  sw.addEventListener('notificationclick', (e) => {
    e.notification.close();
    const data = noticeData(e.notification.data);
    const scope = sw.registration.scope;
    e.waitUntil(
      sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
        const open = list.find((c) => c.url.startsWith(scope));
        if (open) {
          if (data) open.postMessage({ type: 'freilauf-open', watch: data.r, circle: data.c });
          return open.focus();
        }
        return sw.clients.openWindow(openUrl(scope, data));
      }),
    );
  });

  sw.addEventListener('pushsubscriptionchange', (e) => {
    const key = e.oldSubscription?.options?.applicationServerKey;
    const pm = sw.registration.pushManager;
    if (!key || !pm) return;
    e.waitUntil(
      pm.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => undefined),
    );
  });
}
