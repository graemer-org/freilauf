/**
 * "Notify me when friends ride" on the companion page (ADR 0015, docs/companion.md): the
 * Notification permission, the browser's push subscription for the circle's VAPID key, and the
 * record the page announces to friends' apps over the meeting point (session.ts, PushSync).
 *
 * Feature-detected everywhere. iPhones and iPads deliver web push only to a page added to the
 * home screen and opened from there (iOS 16.4 and later): in Safari itself the page explains
 * that instead of offering the switch.
 *
 * Kept on the phone (localStorage): whether it is on, the record last announced, and which apps
 * confirmed it. Unit-tested in push.test.ts with fake browser objects.
 */
import {
  circlePushTag,
  circleVapidKeys,
  PUSH_REFRESH_EVERY_MS,
  sanitizeName,
  sanitizePushSubscription,
  type Circle,
  type PushSubscriptionRecord,
} from '@freilauf/p2p';

const KEY = 'freilauf.companion.push.v1';

/** What the page can offer on this browser. */
export type PushAvailability =
  | 'ok'
  /** iPhone/iPad in the browser: add to the home screen first. */
  | 'ios-install'
  /** Installed on an iPhone/iPad, but the system is too old (no web push before iOS 16.4). */
  | 'ios-old'
  /** No service worker / push / notifications here (or the development server). */
  | 'unsupported'
  /** Not a secure context (http on another host). */
  | 'insecure'
  /** Notifications are blocked for this page. */
  | 'denied';

export interface PushEnv {
  secure: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
  permission: 'default' | 'granted' | 'denied';
  ios: boolean;
  standalone: boolean;
}

/** Reads the environment (a window-like object; tests pass a fake). */
export function detectPushEnv(w: {
  isSecureContext?: boolean;
  navigator: {
    userAgent: string;
    maxTouchPoints?: number;
    serviceWorker?: unknown;
    standalone?: boolean;
  };
  matchMedia?: (q: string) => { matches: boolean };
  PushManager?: unknown;
  Notification?: { permission?: string };
}): PushEnv {
  const ua = w.navigator.userAgent;
  const ios =
    /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (w.navigator.maxTouchPoints ?? 0) > 1);
  const perm = w.Notification?.permission;
  return {
    secure: w.isSecureContext !== false,
    serviceWorker: !!w.navigator.serviceWorker,
    pushManager: typeof w.PushManager !== 'undefined',
    notification: typeof w.Notification !== 'undefined',
    permission: perm === 'granted' || perm === 'denied' ? perm : 'default',
    ios,
    standalone:
      w.navigator.standalone === true ||
      (w.matchMedia?.('(display-mode: standalone)').matches ?? false),
  };
}

export function pushAvailability(env: PushEnv): PushAvailability {
  if (env.ios && !env.standalone) return 'ios-install';
  if (!env.secure) return 'insecure';
  if (env.ios && (!env.pushManager || !env.notification)) return 'ios-old';
  if (!env.serviceWorker || !env.pushManager || !env.notification) return 'unsupported';
  if (env.permission === 'denied') return 'denied';
  return 'ok';
}

/** The text the page shows for each state (no third-party names beyond installing on a phone). */
export function availabilityText(a: PushAvailability): string {
  switch (a) {
    case 'ios-install':
      return 'On iPhone and iPad, notifications only work for the installed page: tap Share → “Add to Home Screen”, open Freilauf from the home screen, paste the circle link there once and switch this on (iOS 16.4 or later).';
    case 'ios-old':
      return 'This iPhone or iPad cannot show notifications from web pages yet — that needs iOS 16.4 or later.';
    case 'unsupported':
      return 'This browser cannot show notifications from web pages.';
    case 'insecure':
      return 'Notifications need the page over https.';
    case 'denied':
      return 'Notifications are blocked for this page. Allow them in the browser’s settings for this site, then switch this on again.';
    case 'ok':
      return '';
  }
}

interface Stored {
  v: 1;
  circle: string;
  enabled: boolean;
  record: PushSubscriptionRecord | null;
  /** member id → name of the apps that confirmed the current record. */
  ackedBy: Record<string, string>;
}

/** The browser objects used (structural, so tests pass fakes). */
export interface BrowserSubscription {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  unsubscribe(): Promise<boolean>;
}

export interface RegistrationLike {
  pushManager: {
    getSubscription(): Promise<BrowserSubscription | null>;
    subscribe(options: {
      userVisibleOnly: true;
      applicationServerKey: Uint8Array<ArrayBuffer>;
    }): Promise<BrowserSubscription>;
  };
}

export interface PushDeps {
  env: () => PushEnv;
  /** The service worker registration (null: none). */
  registration: () => Promise<RegistrationLike | null>;
  requestPermission: () => Promise<string>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  now?: () => number;
}

export interface PushView {
  availability: PushAvailability;
  /** The switch. */
  enabled: boolean;
  /** Subscribing or unsubscribing. */
  busy: boolean;
  /** The last thing that went wrong (null: nothing). */
  error: string | null;
  /** Names of the friends' apps that confirmed this phone. */
  knownTo: string[];
}

function sameBytes(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

export class PushController {
  readonly #deps: PushDeps;
  readonly #now: () => number;
  #state: Stored;
  #tag = '';
  #key: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  #busy = false;
  #error: string | null = null;
  #listeners = new Set<() => void>();
  #id: string;
  #name: string;

  constructor(deps: PushDeps, memberId: string, name: string) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#id = memberId;
    this.#name = name;
    this.#state = { v: 1, circle: '', enabled: false, record: null, ackedBy: {} };
  }

  /** Loads what is stored for this circle and checks the browser's subscription. */
  async open(circle: Circle): Promise<void> {
    this.#tag = await circlePushTag(circle.secret);
    this.#key = new Uint8Array((await circleVapidKeys(circle.secret)).publicKey);
    this.#state = this.#load();
    await this.refresh();
  }

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** The circle's tag (to match notifications against). */
  get circleTag(): string {
    return this.#tag;
  }

  view(): PushView {
    return {
      availability: pushAvailability(this.#deps.env()),
      enabled: this.#state.enabled,
      busy: this.#busy,
      error: this.#error,
      knownTo: Object.values(this.#state.ackedBy).sort((a, b) => a.localeCompare(b)),
    };
  }

  /** What the page announces to friends' apps (the subscription, a removal, or nothing). */
  own(): PushSubscriptionRecord | null {
    return this.#state.record;
  }

  /** An app confirmed a record. */
  acked(memberId: string, name: string, updatedAt: number): void {
    if (this.#state.record?.updatedAt !== updatedAt || this.#state.record.removed) return;
    if (this.#state.ackedBy[memberId] === name) return;
    this.#state = { ...this.#state, ackedBy: { ...this.#state.ackedBy, [memberId]: name } };
    this.#save();
    this.#emit();
  }

  /** The name changed: announce the new one. */
  rename(name: string): void {
    this.#name = name;
    const r = this.#state.record;
    const clean = sanitizeName(name) || 'Friend';
    if (r && !r.removed && r.name !== clean) {
      this.#setRecord({ ...r, name: clean, updatedAt: Math.max(this.#now(), r.updatedAt + 1) });
    }
  }

  /** Switch on: permission, subscribe with the circle's key, announce. */
  async enable(): Promise<void> {
    if (this.#busy) return;
    this.#error = null;
    if (pushAvailability(this.#deps.env()) !== 'ok') {
      this.#emit();
      return;
    }
    this.#busy = true;
    this.#emit();
    try {
      const permission = await this.#deps.requestPermission();
      if (permission !== 'granted') {
        this.#error =
          permission === 'denied'
            ? availabilityText('denied')
            : 'Notifications were not allowed. Switch this on again to be asked once more.';
        return;
      }
      const reg = await this.#deps.registration();
      if (!reg) {
        this.#error =
          'The page’s offline part is not installed yet — reload the page and try again.';
        return;
      }
      const sub = await this.#subscribe(reg);
      this.#state = { ...this.#state, enabled: true };
      this.#adopt(sub, true);
    } catch (err) {
      this.#error = `Could not switch on notifications: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.#busy = false;
      this.#emit();
    }
  }

  /** Switch off: unsubscribe here, and tell friends' apps to forget this phone. */
  async disable(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    this.#error = null;
    this.#emit();
    try {
      const reg = await this.#deps.registration().catch(() => null);
      const sub = await reg?.pushManager.getSubscription().catch(() => null);
      await sub?.unsubscribe().catch(() => false);
    } finally {
      this.#state = { ...this.#state, enabled: false };
      // Announced before: announce the removal, so friends' apps forget this phone.
      this.#setRecord(
        this.#state.record
          ? {
              id: this.#id,
              name: sanitizeName(this.#name) || 'Friend',
              updatedAt: this.#now(),
              removed: true,
            }
          : null,
      );
      this.#busy = false;
      this.#emit();
    }
  }

  /**
   * Checks the browser's subscription against what was announced (on open, and now and then):
   * a new endpoint or keys, a lost subscription (subscribed again), or a daily refresh — each
   * announces a new record.
   */
  async refresh(): Promise<void> {
    if (!this.#state.enabled || this.#busy) return;
    const env = this.#deps.env();
    if (pushAvailability(env) !== 'ok' || env.permission !== 'granted') return;
    try {
      const reg = await this.#deps.registration();
      if (!reg) return;
      let sub = await reg.pushManager.getSubscription();
      if (
        sub &&
        sub.options?.applicationServerKey &&
        !sameBytes(sub.options.applicationServerKey, this.#key)
      ) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await this.#subscribe(reg);
      this.#adopt(sub, false);
    } catch {
      // keep what was announced; the next open tries again
    }
  }

  /** Leaving the circle: unsubscribe and forget (the apps get 404/410 and forget it too). */
  async forget(): Promise<void> {
    const reg = await this.#deps.registration().catch(() => null);
    const sub = await reg?.pushManager.getSubscription().catch(() => null);
    await sub?.unsubscribe().catch(() => false);
    try {
      this.#deps.storage?.removeItem(KEY);
    } catch {
      // nothing stored
    }
    this.#state = { v: 1, circle: this.#tag, enabled: false, record: null, ackedBy: {} };
    this.#emit();
  }

  async #subscribe(reg: RegistrationLike): Promise<BrowserSubscription> {
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.#key });
  }

  #adopt(sub: BrowserSubscription, fresh: boolean): void {
    const json = sub.toJSON();
    const now = this.#now();
    const next = sanitizePushSubscription(
      {
        id: this.#id,
        name: sanitizeName(this.#name) || 'Friend',
        updatedAt: now,
        endpoint: json.endpoint ?? sub.endpoint,
        p256dh: json.keys?.p256dh,
        auth: json.keys?.auth,
      },
      now,
    );
    if (!next) throw new Error('the browser gave an unusable subscription');
    const r = this.#state.record;
    const same =
      r &&
      !r.removed &&
      r.endpoint === next.endpoint &&
      r.p256dh === next.p256dh &&
      r.auth === next.auth &&
      r.name === next.name;
    if (same && !fresh && now - r.updatedAt < PUSH_REFRESH_EVERY_MS) return;
    this.#setRecord(next);
  }

  #setRecord(record: PushSubscriptionRecord | null): void {
    this.#state = { ...this.#state, record, ackedBy: {} };
    this.#save();
    this.#emit();
  }

  #load(): Stored {
    const fresh: Stored = { v: 1, circle: this.#tag, enabled: false, record: null, ackedBy: {} };
    let raw: string | null = null;
    try {
      raw = this.#deps.storage?.getItem(KEY) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) return fresh;
    try {
      const v = JSON.parse(raw) as Partial<Stored>;
      if (v.v !== 1 || v.circle !== this.#tag) return fresh;
      const record = v.record ? sanitizePushSubscription(v.record, this.#now()) : null;
      const ackedBy: Record<string, string> = {};
      if (v.ackedBy && typeof v.ackedBy === 'object') {
        for (const [id, name] of Object.entries(v.ackedBy).slice(0, 32)) {
          if (/^[a-z0-9]{8,24}$/.test(id) && typeof name === 'string')
            ackedBy[id] = sanitizeName(name);
        }
      }
      return { v: 1, circle: this.#tag, enabled: v.enabled === true, record, ackedBy };
    } catch {
      return fresh;
    }
  }

  #save(): void {
    try {
      this.#deps.storage?.setItem(KEY, JSON.stringify(this.#state));
    } catch {
      // storage denied: works for this visit
    }
  }

  #emit(): void {
    for (const fn of this.#listeners) fn();
  }
}

/** The browser's own objects for PushDeps (feature-detected). */
export function browserPushDeps(): PushDeps {
  const w = globalThis as unknown as Window & typeof globalThis;
  let storage: PushDeps['storage'] = null;
  try {
    storage = w.localStorage;
  } catch {
    storage = null;
  }
  return {
    env: () => detectPushEnv(w as unknown as Parameters<typeof detectPushEnv>[0]),
    registration: async () => {
      if (!('serviceWorker' in navigator)) return null;
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
      ]);
      return reg ? (reg as unknown as RegistrationLike) : null;
    },
    requestPermission: async () =>
      typeof Notification === 'undefined' ? 'denied' : Notification.requestPermission(),
    storage,
  };
}

/** `#watch=<rider>&circle=<tag>` from a notification tap; null for anything else. */
export function parseOpenFragment(hash: string): { watch: string; circle: string } | null {
  const m = /^#?watch=([a-z0-9]{8,24})&circle=([0-9a-f]{16})$/.exec(hash);
  return m ? { watch: m[1]!, circle: m[2]! } : null;
}
