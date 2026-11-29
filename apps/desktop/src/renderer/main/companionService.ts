/**
 * Friends' circles in the app (docs/companion.md, ADR 0013): the stored circles and switches, the
 * circle's meeting point while the app is open, a room friends can watch a solo ride in (opened
 * when one of them asks), watching a friend from the app, and the cheers that arrive.
 *
 * It also keeps the circle's phones for "Tell friends' phones when I start riding" (ADR 0015):
 * subscriptions arrive over the meeting point (PushSync) and the main process sends the
 * notification once a new ride has lasted a minute.
 *
 * None of this reaches the ride: cheers and spectators never touch the ride controller, the
 * recording or the trainer (companionService.test.ts checks it with a real RideController).
 */
import {
  bookSyncStore,
  buildCircleAppLink,
  buildCircleLink,
  CHALK_PROTOCOL,
  ChalkSync,
  chalkRouteId,
  draftChalk,
  parseChalkBook,
  parseCircleLink,
  PUSH_PROTOCOL,
  PushSync,
  type ChalkBook,
  type PushLink,
  type ChalkLink,
  type ChalkStyle,
  type RouteCatalogueEntry,
  type Timers,
  type CheerKind,
  type CheerSendResult,
  type Circle,
  type GroupRider,
  type IncomingCheer,
  type LocalPresence,
  type LocalRiderState,
  type MeetingPointMember,
  type MeetingPointOptions,
  type PresenceRideMode,
} from '@freilauf/p2p';
import { routeBaseId } from '@freilauf/routes';
import type { LiveSocial, LiveState, PushSendRequest, PushSendResult } from '../../shared/contract';
import {
  CHALK_STORAGE_KEY,
  ChalkFeed,
  ChalkPassTracker,
  chalkPillText,
  chalkRows,
  roadChalk,
  type ChalkPill,
  type ChalkRow,
  type ChalkTally,
  type RoadChalk,
} from '../core/chalk';
import {
  CheerFeed,
  CompanionStore,
  meetingPointRows,
  newCircle,
  presenceFor,
  type CheerBubble,
  type CheerTally,
  type CompanionPrefs,
  type MeetingPointRow,
} from '../core/companion';
import type { ScopedLog } from '../core/logger';
import {
  agoText,
  phoneRows,
  pushDue,
  PushStore,
  pushTargets,
  RidePushTrigger,
  type PhoneRow,
} from '../core/push';
import type { KeyValueStorage } from '../core/workoutLibrary';

/** What the service needs from a meeting point (`MeetingPoint` of @freilauf/p2p). */
export interface MeetingPointLike {
  readonly closed: boolean;
  readonly state: string;
  setPresence(presence: LocalPresence, name?: string): void;
  getMembers(): MeetingPointMember[];
  requestWatch(memberId: string): boolean;
  onChange(listener: () => void): () => void;
  onWatchRequest(listener: (r: { memberId: string; name: string }) => void): () => void;
  onFailure(listener: (f: { code: string; message: string }) => void): () => void;
  onLog?(
    listener: (line: { level: 'info' | 'warn' | 'error'; message: string }) => void,
  ): () => void;
  /** Chalk messages (ADR 0014); absent on meeting points that do not carry them. */
  onChalk?(listener: (m: { peerId: string; data: string }) => void): () => void;
  sendChalk?(peerId: string, data: string): boolean;
  /** Push subscriptions (ADR 0015); absent on meeting points that do not carry them. */
  onPush?(listener: (m: { peerId: string; data: string }) => void): () => void;
  sendPush?(peerId: string, data: string): boolean;
  close(): void;
}

/** What the service needs from a ride room (`GroupRide` of @freilauf/p2p). */
export interface RideRoomLike {
  readonly joinLink: string;
  readonly hasLeft: boolean;
  setLocalState(state: LocalRiderState): boolean;
  getRiders(): GroupRider[];
  getSpectators(): { peerId: string; name: string }[];
  sendCheer(to: string, kind: CheerKind): CheerSendResult;
  onCheer(listener: (cheer: IncomingCheer) => void): () => void;
  onFailure?(listener: (f: { code: string; message: string }) => void): () => void;
  leave(): void;
}

export interface CompanionNetwork {
  openMeetingPoint(options: MeetingPointOptions): Promise<MeetingPointLike>;
  /** A new ride room (as its host) for friends to watch a solo ride in. */
  openWatchRoom(circle: Circle, name: string): Promise<RideRoomLike>;
  /** Enters a friend's ride room as a spectator. */
  spectate(invite: string, name: string, circle: Circle): Promise<RideRoomLike>;
}

/** What the app tells the service four times a second. */
export interface CompanionContext {
  name: string;
  rideState: 'idle' | 'riding' | 'paused';
  mode: PresenceRideMode;
  route: { name: string; lengthM: number } | null;
  /** The group ride the rider is in, if any. */
  group: { joinLink: string } | null;
  live: LiveState | null;
  /** The route that drives the ride (or is selected), for chalk messages on its road. */
  routeShape?: { id: string; lengthM: number; loop: boolean } | null;
  /** Routes offered to the circle's phones to write on (see routeCatalogue). */
  catalogue?: readonly RouteCatalogueEntry[];
}

/** The group ride's spectators and cheers (JoinedGroup, optional on old adapters). */
export interface CheerSource {
  onCheer?(listener: (cheer: IncomingCheer) => void): () => void;
  getSpectators?(): { peerId: string; name: string }[];
}

export interface SpectateRider {
  peerId: string;
  name: string;
  powerW: number;
  speedMps: number;
  distanceM: number;
  /** Metres ahead (+) of the watched friend. */
  gapM: number;
}

export interface SpectateView {
  memberId: string;
  name: string;
  status: 'asking' | 'connecting' | 'watching' | 'ended';
  note: string | null;
  riders: SpectateRider[];
  /** Milliseconds until the next cheer may be sent (0: now). */
  cheerWaitMs: number;
}

/** Chalk messages on the road as the ride view, the scenes and the summary show them. */
export interface ChalkView {
  /** "Show chalk messages on the road" (Settings, default on). */
  shown: boolean;
  /** Changes with every change to the stored messages (lists re-read `chalkRows`). */
  revision: number;
  /** The selected route's messages on the road (only while shown). */
  route: { routeId: string; items: RoadChalk[] } | null;
  /** "✎ Anna: Auf geht’s!" while passing a message. */
  pill: (ChalkPill & { label: string }) | null;
  /** Messages passed this ride. */
  tally: ChalkTally;
  /** A circle exists to write to. */
  canWrite: boolean;
}

/** "Tell friends' phones when I start riding" for the active circle (ADR 0015). */
export interface PushView {
  /** This app can send (the desktop app; not the browser version). */
  available: boolean;
  /** Why not, in one line (null when available). */
  unavailable: string | null;
  /** The switch, for the active circle. */
  notify: boolean;
  /** The circle's phones this app knows (own phone marked, not notified). */
  phones: PhoneRow[];
  /** "12 min ago" (null: never). */
  lastSent: string | null;
  /** What happened the last time ("Sent to 2 phones."), or why nothing was sent. */
  note: string | null;
}

export interface CompanionView {
  circles: { id: string; name: string; link: string; appLink: string; ownServer: boolean }[];
  activeId: string | null;
  prefs: CompanionPrefs;
  meetingPoint: {
    status: 'off' | 'no-circle' | 'connecting' | 'ready' | 'failed';
    note: string | null;
    members: MeetingPointRow[];
  };
  /** Who watches the local rider (group ride spectators and the watch room). */
  watching: string[];
  /** The cheer to show now (null when none, or muted). */
  bubble: CheerBubble | null;
  /** Cheers of the current ride. */
  tally: CheerTally;
  /** Anonymous cheers from the public board this ride (ADR 0016), counted apart. */
  publicCheers: number;
  spectate: SpectateView | null;
  chalk: ChalkView;
  push: PushView;
}

export type ChalkWriteResult = { ok: true; id: string } | { ok: false; message: string };

export interface CompanionDeps {
  storage: KeyValueStorage | null;
  network: CompanionNetwork;
  /** The companion page's address (circle links point there). */
  companionUrl: string;
  defaultRelays: readonly string[];
  now?: () => number;
  /** Timers for the chalk-message sync (tests pass a fake clock's). */
  timers?: Timers;
  log?: ScopedLog;
  onChange: (view: CompanionView) => void;
  /** Sends a riding notification through the main process (null: this host cannot). */
  push?: ((request: PushSendRequest) => Promise<PushSendResult[]>) | null;
}

/** Shown where sending is not possible (the browser version). */
export const PUSH_UNAVAILABLE_IN_BROWSER =
  'Not available in the browser version: web pages may not send to push services. Use the desktop app.';

const RETRY_MS = 30_000;
const ASK_TIMEOUT_MS = 20_000;

export type CircleJoinResult = { ok: true; name: string } | { ok: false; message: string };

export class CompanionService {
  readonly #store: CompanionStore;
  readonly #deps: CompanionDeps;
  readonly #now: () => number;
  readonly #feed = new CheerFeed();
  #view: CompanionView;
  #viewKey = '';
  #ctx: CompanionContext | null = null;
  #since = 0;
  #wasRiding = false;
  // meeting point
  #mp: MeetingPointLike | null = null;
  #mpCircleId: string | null = null;
  #mpOpening = false;
  #mpFailedAt = -Infinity;
  #mpNote: string | null = null;
  #mpOff: (() => void)[] = [];
  // watch room (solo ride)
  #watchRoom: RideRoomLike | null = null;
  #watchOpening = false;
  #watchWanted = false;
  #watchOff: (() => void)[] = [];
  // group ride cheers
  #group: CheerSource | null = null;
  #groupOff: (() => void) | null = null;
  // watching a friend
  #spectate: {
    memberId: string;
    name: string;
    status: SpectateView['status'];
    note: string | null;
    room: RideRoomLike | null;
    askedAt: number;
    lastRiderAt: number;
    off: (() => void)[];
  } | null = null;
  #disposed = false;
  // chalk messages
  readonly #book: ChalkBook;
  #bookSaved = 0;
  #bookSavedAt = 0;
  #chalkSync: ChalkSync | null = null;
  #chalkOff: (() => void)[] = [];
  readonly #chalkFeed = new ChalkFeed();
  readonly #passTracker = new ChalkPassTracker();
  #roadCache: { key: string; items: RoadChalk[] } | null = null;
  // push to friends' phones
  readonly #push: PushStore;
  readonly #pushTrigger = new RidePushTrigger();
  #pushSync: PushSync | null = null;
  #pushOff: (() => void)[] = [];
  #pushNote: string | null = null;

  constructor(deps: CompanionDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#store = new CompanionStore(deps.storage);
    let raw: string | null = null;
    try {
      raw = deps.storage?.getItem(CHALK_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    this.#book = parseChalkBook(raw, this.#now());
    this.#bookSaved = this.#book.revision;
    this.#push = new PushStore(deps.storage, this.#now());
    this.#feed.muted = this.#store.data.prefs.muteCheers;
    this.#since = this.#now();
    this.#view = this.#compute();
  }

  get view(): CompanionView {
    return this.#view;
  }

  /** The circle's members right now (for actions; the view has display rows). */
  members(): MeetingPointMember[] {
    return this.#mp && !this.#mp.closed ? this.#mp.getMembers() : [];
  }

  // ───────────── circles and switches ─────────────

  createCircle(
    name: string,
    group: { useOwnServer: boolean; signallingUrl: string; relayUrls: readonly string[] },
  ): CircleJoinResult {
    const added = this.#store.add(newCircle(name, group, this.#deps.defaultRelays), this.#now());
    if (added === 'too-many') return { ok: false, message: 'You are in too many circles already.' };
    this.#deps.log?.info('created a circle', { ownServer: added.signallingUrl !== undefined });
    this.#refresh();
    return { ok: true, name: added.name };
  }

  joinCircle(text: string): CircleJoinResult {
    const parsed = parseCircleLink(text);
    if (!parsed.ok) {
      return {
        ok: false,
        message:
          parsed.reason === 'typo'
            ? 'The circle link is damaged — copy the whole link again.'
            : 'That is not a circle link. It looks like https://…/companion/#c=…',
      };
    }
    const added = this.#store.add(parsed.circle, this.#now());
    if (added === 'too-many') return { ok: false, message: 'You are in too many circles already.' };
    this.#deps.log?.info('joined a circle', { ownServer: added.signallingUrl !== undefined });
    this.#refresh();
    return { ok: true, name: added.name };
  }

  leaveCircle(id: string): void {
    if (this.#mpCircleId === id) this.#closeMeetingPoint();
    this.#store.remove(id);
    // Its chalk messages go too (they belong to that circle).
    this.#book.forgetCircle(id);
    this.#saveBook(true);
    this.#push.forget(id);
    this.#refresh();
  }

  setActiveCircle(id: string): void {
    this.#store.setActive(id);
    this.#refresh();
  }

  setPrefs(patch: Partial<CompanionPrefs>): void {
    this.#store.setPrefs(patch);
    this.#feed.muted = this.#store.data.prefs.muteCheers;
    if (patch.presence === false) this.#closeMeetingPoint();
    if (patch.allowWatch === false) this.#closeWatchRoom();
    this.#refresh();
  }

  /** "Tell friends' phones when I start riding" for the active circle. */
  setNotifyPhones(on: boolean): void {
    const circle = this.#store.active;
    if (!circle) return;
    this.#push.setNotify(circle.id, on);
    this.#deps.log?.info('notify phones', { on });
    this.#refresh();
  }

  // ───────────── the app's group ride ─────────────

  /** The group ride the rider entered (null: left). Its cheers are shown and counted. */
  attachGroup(group: CheerSource | null): void {
    this.#groupOff?.();
    this.#groupOff = null;
    this.#group = group;
    if (group?.onCheer) this.#groupOff = group.onCheer((c) => this.#onCheer(c));
    if (group) this.#closeWatchRoom();
    this.#refresh();
  }

  /** A new ride started: the cheer count (and the chalk messages passed) start over. */
  rideStarted(): void {
    this.#feed.reset();
    this.#chalkFeed.reset();
    this.#passTracker.reset();
    this.#pushTrigger.rideStarted();
    this.#refresh();
  }

  /** Chalk messages passed this ride (for the summary). */
  get chalkTally(): ChalkTally {
    return this.#chalkFeed.tally;
  }

  // ───────────── chalk messages (ADR 0014) ─────────────

  /** Writes a message on a route, addressed to the active circle. */
  writeChalk(draft: {
    routeId: string;
    atM: number;
    text: string;
    style?: ChalkStyle;
    name: string;
  }): ChalkWriteResult {
    const circle = this.#store.active;
    if (!circle) {
      return { ok: false, message: 'Create or join a friends’ circle first — messages go to it.' };
    }
    const d = draftChalk(
      {
        routeId: draft.routeId,
        atM: draft.atM,
        text: draft.text,
        ...(draft.style ? { style: draft.style } : {}),
      },
      { name: draft.name, memberId: this.#store.data.memberId },
      this.#now(),
    );
    if (!d.ok) {
      return {
        ok: false,
        message:
          d.reason === 'empty'
            ? 'Write something first.'
            : d.reason === 'route'
              ? 'Messages can only be written on built-in routes and routes imported from a file.'
              : 'That point is not on the route.',
      };
    }
    const added = this.#book.addOwn(circle.id, d.message, this.#now());
    if (!added.ok) {
      return {
        ok: false,
        message:
          added.reason === 'limit'
            ? 'You have 30 messages on this route already — delete one first.'
            : 'That message cannot be written.',
      };
    }
    this.#deps.log?.info('wrote a chalk message', { length: d.message.text.length });
    this.#saveBook(true);
    this.#chalkSync?.poke();
    this.#refresh();
    return { ok: true, id: d.message.id };
  }

  /** "Messages on this route", hidden ones included. */
  chalkRows(routeId: string): ChalkRow[] {
    return chalkRows(this.#book, routeId, this.#now());
  }

  /** Authors hidden with "Hide everything from this person". */
  blockedAuthors(): { circle: string; authorId: string; name: string }[] {
    return [...this.#book.blocked];
  }

  pinChalk(id: string, pinned: boolean): boolean {
    const ok = this.#book.setPinned(id, pinned);
    this.#chalkChanged();
    return ok;
  }

  hideChalk(id: string, hidden: boolean): void {
    this.#book.setHidden(id, hidden);
    this.#chalkChanged();
  }

  deleteChalk(id: string): void {
    this.#book.remove(id);
    this.#chalkChanged();
  }

  hideChalkAuthor(circle: string, authorId: string, name: string): void {
    this.#book.blockAuthor(circle, authorId, name);
    this.#chalkChanged();
  }

  showChalkAuthor(circle: string, authorId: string): void {
    this.#book.unblockAuthor(circle, authorId);
    this.#chalkChanged();
  }

  #chalkChanged(): void {
    this.#roadCache = null;
    this.#saveBook(true);
    this.#refresh();
  }

  #saveBook(force = false): void {
    if (this.#book.revision === this.#bookSaved) return;
    const now = this.#now();
    if (!force && now - this.#bookSavedAt < 2_000) return;
    try {
      this.#deps.storage?.setItem(CHALK_STORAGE_KEY, JSON.stringify(this.#book));
    } catch {
      // storage full or denied: kept in memory for this session
    }
    this.#bookSaved = this.#book.revision;
    this.#bookSavedAt = now;
  }

  /** The selected route's messages on the road, spaced (cached by book revision). */
  #roadItems(): { routeId: string; items: RoadChalk[] } | null {
    const shape = this.#ctx?.routeShape;
    const routeId = shape ? chalkRouteId(shape.id) : null;
    if (!shape || !routeId || !this.#store.data.prefs.showChalk) return null;
    const key = `${this.#book.revision}|${routeId}|${shape.lengthM}|${shape.loop}|${Math.floor(this.#now() / 3_600_000)}`;
    if (this.#roadCache?.key !== key) {
      this.#roadCache = {
        key,
        items: roadChalk(this.#book.forRoute(routeId, this.#now()), shape),
      };
    }
    return { routeId, items: this.#roadCache.items };
  }

  #drivePassing(ctx: CompanionContext): void {
    const road = this.#roadItems();
    const pos = ctx.live?.route;
    const shape = ctx.routeShape;
    if (!road || !pos || !shape || pos.routeId !== shape.id || ctx.rideState === 'idle') {
      this.#passTracker.reset();
      return;
    }
    const lap = Math.max(1, Math.floor(pos.lap || 1));
    const d = shape.loop ? (lap - 1) * shape.lengthM + pos.distanceM : pos.distanceM;
    const now = this.#now();
    for (const item of this.#passTracker.update(road.routeId, d, road.items, shape)) {
      this.#chalkFeed.passed(item, now);
    }
  }

  #openChalkSync(mp: MeetingPointLike, circleId: string): void {
    this.#closeChalkSync();
    const onChalk = mp.onChalk?.bind(mp);
    const sendChalk = mp.sendChalk?.bind(mp);
    if (!onChalk || !sendChalk) return;
    const link: ChalkLink = {
      peers: () =>
        mp
          .getMembers()
          .filter((m) => (m.chalk ?? 0) >= CHALK_PROTOCOL)
          .map((m) => ({
            peerId: m.peerId,
            memberId: m.id,
            name: m.name,
            phone: m.phone === true,
          })),
      send: sendChalk,
      onMessage: (listener) => onChalk(({ peerId, data }) => listener(peerId, data)),
      onPeers: (listener) => mp.onChange(listener),
    };
    const sync = new ChalkSync({
      link,
      store: bookSyncStore(this.#book, circleId),
      role: 'member',
      catalogue: () => this.#ctx?.catalogue ?? [],
      now: this.#now,
      ...(this.#deps.timers ? { timers: this.#deps.timers } : {}),
    });
    this.#chalkSync = sync;
    this.#chalkOff = [
      sync.onReceived((r) => {
        this.#deps.log?.info('chalk messages arrived', { count: r.added.length });
        this.#roadCache = null;
        this.#saveBook();
        this.#refresh();
      }),
      sync.onDelivered((d) => {
        if (this.#book.markDelivered(d.ids, d.name)) {
          this.#saveBook();
          this.#refresh();
        }
      }),
    ];
  }

  #closeChalkSync(): void {
    for (const off of this.#chalkOff) off();
    this.#chalkOff = [];
    this.#chalkSync?.close();
    this.#chalkSync = null;
  }

  // ───────────── friends' phones (ADR 0015) ─────────────

  #openPushSync(mp: MeetingPointLike, circleId: string): void {
    this.#closePushSync();
    const onPush = mp.onPush?.bind(mp);
    const sendPush = mp.sendPush?.bind(mp);
    if (!onPush || !sendPush) return;
    const link: PushLink = {
      peers: () =>
        mp
          .getMembers()
          .filter((m) => (m.push ?? 0) >= PUSH_PROTOCOL)
          .map((m) => ({
            peerId: m.peerId,
            memberId: m.id,
            name: m.name,
            phone: m.phone === true,
          })),
      send: sendPush,
      onMessage: (listener) => onPush(({ peerId, data }) => listener(peerId, data)),
      onPeers: (listener) => mp.onChange(listener),
    };
    const sync = new PushSync({
      link,
      role: 'member',
      store: this.#push.circle(circleId).subs,
      now: this.#now,
      ...(this.#deps.timers ? { timers: this.#deps.timers } : {}),
    });
    this.#pushSync = sync;
    this.#pushOff = [
      sync.onChanged(() => {
        this.#push.save();
        this.#refresh();
      }),
    ];
  }

  #closePushSync(): void {
    for (const off of this.#pushOff) off();
    this.#pushOff = [];
    this.#pushSync?.close();
    this.#pushSync = null;
  }

  /** A new ride has lasted a minute: one notification per circle that wants it (≤ 1 per 30 min). */
  #notifyPhones(ctx: CompanionContext): void {
    const send = this.#deps.push;
    const now = this.#now();
    const memberId = this.#store.data.memberId;
    const prefs = this.#store.data.prefs;
    for (const circleId of this.#push.notifying()) {
      const circle = this.#store.data.circles.find((c) => c.id === circleId);
      if (!circle) continue;
      const cp = this.#push.circle(circleId);
      const isActive = circleId === this.#store.active?.id;
      if (!send) continue;
      if (!pushDue(cp.lastSentAt, now)) {
        this.#deps.log?.info('phones not notified: already told within 30 min');
        if (isActive) this.#pushNote = 'Friends’ phones were told less than 30 minutes ago.';
        continue;
      }
      const targets = pushTargets(cp.subs.live(now), ctx.name, memberId);
      if (targets.length === 0) {
        if (isActive) this.#pushNote = 'No friend’s phone to tell yet.';
        continue;
      }
      cp.lastSentAt = now;
      this.#push.save();
      const request: PushSendRequest = {
        circleSecret: circle.secret,
        subscriptions: targets,
        payload: {
          name: ctx.name || 'Rider',
          mode: ctx.mode,
          ...(ctx.route ? { route: ctx.route.name } : {}),
          since: this.#since,
          r: memberId,
          ...(prefs.presence && prefs.allowWatch && isActive ? { watch: true as const } : {}),
        },
      };
      this.#deps.log?.info('telling friends’ phones', { phones: targets.length });
      send(request).then(
        (results) => {
          let gone = 0;
          for (const r of results) {
            if (r.outcome === 'gone' && cp.subs.remove(r.id, this.#now())) gone++;
          }
          const sent = results.filter((r) => r.outcome === 'sent').length;
          this.#deps.log?.info('friends’ phones told', { sent, gone, total: results.length });
          if (gone > 0) {
            this.#push.save();
            if (isActive) this.#pushSync?.poke();
          }
          if (isActive) {
            this.#pushNote =
              sent > 0
                ? `Sent to ${sent} ${sent === 1 ? 'phone' : 'phones'}.`
                : 'Could not reach the phones’ push services this time.';
          }
          this.#refresh();
        },
        (err: unknown) => {
          this.#deps.log?.warn('could not tell friends’ phones', {
            error: err instanceof Error ? err.message : String(err),
          });
          if (isActive) this.#pushNote = 'Could not send to friends’ phones.';
          this.#refresh();
        },
      );
    }
    this.#refresh();
  }

  #pushView(): PushView {
    const circle = this.#store.active;
    const available = typeof this.#deps.push === 'function';
    const now = this.#now();
    const ctxName = this.#ctx?.name ?? '';
    const cp = circle && this.#push.has(circle.id) ? this.#push.circle(circle.id) : null;
    return {
      available,
      unavailable: available ? null : PUSH_UNAVAILABLE_IN_BROWSER,
      notify: cp?.notify ?? false,
      phones: cp ? phoneRows(cp.subs.live(now), ctxName, this.#store.data.memberId, now) : [],
      lastSent: cp && cp.lastSentAt > 0 ? agoText(now - cp.lastSentAt) : null,
      note: this.#pushNote,
    };
  }

  /** Cheers of the ride so far (for the summary). */
  get tally(): CheerTally {
    return this.#feed.tally;
  }

  /** Anonymous cheers from the public board this ride (for the summary). */
  get publicCheerCount(): number {
    return this.#feed.publicCount;
  }

  /**
   * An anonymous cheer from the public board (already checked and rate-limited by the board,
   * ADR 0016): shown as "Someone cheers you on" unless cheers are muted, counted apart.
   */
  publicCheer(kind: CheerKind): void {
    this.#feed.pushAnonymous(kind, this.#now());
    this.#refresh();
  }

  /** What the overlay shows (watching, the current cheer). Null when there is nothing. */
  social(): LiveSocial | null {
    const v = this.#view;
    const pill = v.chalk.pill;
    if (v.watching.length === 0 && !v.bubble && !pill) return null;
    return {
      watching: v.watching.length,
      chalk: pill ? { id: pill.id, text: pill.label } : null,
      cheer: v.bubble
        ? {
            id: v.bubble.id,
            emoji: v.bubble.emoji,
            text: v.bubble.text,
            from: v.bubble.from,
            count: v.bubble.count,
          }
        : null,
    };
  }

  // ───────────── watching a friend ─────────────

  /** Starts watching a friend from the meeting point (asks their app to open a room if needed). */
  watch(memberId: string): void {
    const member = this.members().find((m) => m.id === memberId);
    if (!member || !this.#mp) return;
    this.stopWatching();
    this.#spectate = {
      memberId,
      name: member.name,
      status: 'asking',
      note: null,
      room: null,
      askedAt: this.#now(),
      lastRiderAt: 0,
      off: [],
    };
    if (member.invite) void this.#enterAsSpectator(member.invite);
    else if (!this.#mp.requestWatch(memberId)) {
      this.#spectate.status = 'ended';
      this.#spectate.note = `${member.name} cannot be reached right now.`;
    }
    this.#refresh();
  }

  stopWatching(): void {
    const s = this.#spectate;
    if (!s) return;
    for (const off of s.off) off();
    s.room?.leave();
    this.#spectate = null;
    this.#refresh();
  }

  /** While watching: cheers a rider of that room. */
  cheer(peerId: string, kind: CheerKind): CheerSendResult {
    const room = this.#spectate?.room;
    if (!room) return { ok: false, reason: 'not-connected' };
    const result = room.sendCheer(peerId, kind);
    this.#refresh();
    return result;
  }

  /** A member's invite to ride along (meeting point "Join"), if they offer one. */
  joinInvite(memberId: string): string | null {
    const m = this.members().find((x) => x.id === memberId);
    return m?.join && m.invite ? m.invite : null;
  }

  // ───────────── the tick ─────────────

  update(ctx: CompanionContext): void {
    if (this.#disposed) return;
    const riding = ctx.rideState !== 'idle';
    if (riding !== this.#wasRiding) {
      this.#since = this.#now();
      this.#wasRiding = riding;
    }
    this.#ctx = ctx;
    this.#ensureMeetingPoint();
    this.#driveWatchRoom(ctx);
    this.#driveSpectate();
    this.#drivePassing(ctx);
    if (this.#pushTrigger.tick(ctx.rideState, this.#now())) this.#notifyPhones(ctx);
    this.#chalkFeed.tick(this.#now());
    this.#saveBook();
    this.#feed.tick(this.#now());
    if (this.#mp && !this.#mp.closed) this.#mp.setPresence(this.#presence(ctx), ctx.name);
    this.#refresh();
  }

  dispose(): void {
    this.#saveBook(true);
    this.#push.save();
    this.#closeChalkSync();
    this.#disposed = true;
    this.stopWatching();
    this.#closeWatchRoom();
    this.#closeMeetingPoint();
    this.#groupOff?.();
  }

  // ───────────── internals ─────────────

  #presence(ctx: CompanionContext): LocalPresence {
    const prefs = this.#store.data.prefs;
    return presenceFor({
      riding: ctx.rideState !== 'idle',
      since: this.#since,
      mode: ctx.mode,
      route: ctx.route,
      groupInvite: ctx.group?.joinLink ?? null,
      watchInvite: this.#watchRoom && !this.#watchRoom.hasLeft ? this.#watchRoom.joinLink : null,
      allowWatch: prefs.allowWatch,
    });
  }

  #ensureMeetingPoint(): void {
    const prefs = this.#store.data.prefs;
    const circle = this.#store.active;
    const want = prefs.presence && circle !== null;
    if (this.#mp && (this.#mp.closed || !want || this.#mpCircleId !== circle?.id)) {
      this.#closeMeetingPoint();
    }
    if (!want || this.#mp || this.#mpOpening || !circle || !this.#ctx) return;
    if (this.#now() - this.#mpFailedAt < RETRY_MS) return;
    this.#mpOpening = true;
    this.#mpNote = null;
    const circleId = circle.id;
    const ctx = this.#ctx;
    this.#deps.log?.info('opening the meeting point', {
      transport: circle.signallingUrl ? 'self-hosted' : 'relays',
    });
    this.#deps.network
      .openMeetingPoint({
        circle,
        memberId: this.#store.data.memberId,
        name: ctx.name,
        presence: this.#presence(ctx),
        chalk: true,
        push: true,
      })
      .then(
        (mp) => {
          this.#mpOpening = false;
          if (
            this.#disposed ||
            this.#store.active?.id !== circleId ||
            !this.#store.data.prefs.presence
          ) {
            mp.close();
            return;
          }
          this.#mp = mp;
          this.#mpCircleId = circleId;
          this.#openChalkSync(mp, circleId);
          this.#openPushSync(mp, circleId);
          this.#mpOff = [
            mp.onChange(() => this.#refresh()),
            mp.onWatchRequest((r) => {
              this.#deps.log?.info('a friend asked to watch');
              this.#watchWanted = true;
              if (this.#ctx) this.#driveWatchRoom(this.#ctx);
              void r;
            }),
            mp.onFailure((f) => {
              this.#deps.log?.warn('meeting point failed', { code: f.code });
              this.#mpFailedAt = this.#now();
              this.#mpNote = noteFor(f.code);
              this.#closeMeetingPoint();
            }),
            mp.onLog?.((line) =>
              this.#deps.log?.[line.level === 'error' ? 'warn' : line.level](
                `meeting point: ${line.message}`,
              ),
            ) ?? (() => {}),
          ];
          this.#refresh();
        },
        (err: unknown) => {
          this.#mpOpening = false;
          this.#mpFailedAt = this.#now();
          const code = (err as { code?: string }).code ?? 'unknown';
          this.#mpNote = noteFor(code);
          this.#deps.log?.warn('could not open the meeting point', { code });
          this.#refresh();
        },
      );
  }

  #closeMeetingPoint(): void {
    this.#closeChalkSync();
    this.#closePushSync();
    for (const off of this.#mpOff) off();
    this.#mpOff = [];
    this.#mp?.close();
    this.#mp = null;
    this.#mpCircleId = null;
  }

  #driveWatchRoom(ctx: CompanionContext): void {
    const prefs = this.#store.data.prefs;
    const riding = ctx.rideState !== 'idle';
    const allowed = prefs.presence && prefs.allowWatch && riding && !ctx.group && !this.#group;
    if (!allowed) {
      if (!riding) this.#watchWanted = false;
      this.#closeWatchRoom();
      return;
    }
    if (this.#watchRoom?.hasLeft) this.#closeWatchRoom();
    if (this.#watchWanted && !this.#watchRoom && !this.#watchOpening) {
      const circle = this.#store.active;
      if (!circle) return;
      this.#watchOpening = true;
      this.#deps.log?.info('opening a room for friends to watch');
      this.#deps.network.openWatchRoom(circle, ctx.name).then(
        (room) => {
          this.#watchOpening = false;
          if (this.#disposed || !this.#store.data.prefs.allowWatch || this.#group) {
            room.leave();
            return;
          }
          this.#watchRoom = room;
          this.#watchOff = [
            room.onCheer((c) => this.#onCheer(c)),
            room.onFailure?.(() => this.#closeWatchRoom()) ?? (() => {}),
          ];
          this.#refresh();
        },
        (err: unknown) => {
          this.#watchOpening = false;
          this.#watchWanted = false;
          this.#deps.log?.warn('could not open the watch room', {
            code: (err as { code?: string }).code ?? 'unknown',
          });
        },
      );
    }
    const room = this.#watchRoom;
    const live = ctx.live;
    if (room && live) {
      const r = live.ride;
      const route = live.route;
      room.setLocalState({
        distanceM: r.distanceM,
        speedMps: r.speedMps,
        powerW: r.powerW,
        cadenceRpm: r.cadenceRpm,
        heartRateBpm: r.heartRateBpm,
        gear: r.gear,
        ...(route && route.routeId && Number.isFinite(route.distanceM)
          ? {
              route: { id: routeBaseId(route.routeId), m: Math.max(0, route.distanceM) },
              routeShape: { lengthM: route.totalDistanceM, loop: false },
            }
          : {}),
      });
    }
  }

  #closeWatchRoom(): void {
    for (const off of this.#watchOff) off();
    this.#watchOff = [];
    this.#watchRoom?.leave();
    this.#watchRoom = null;
  }

  async #enterAsSpectator(invite: string): Promise<void> {
    const s = this.#spectate;
    const circle = this.#store.active;
    if (!s || !circle || !this.#ctx) return;
    s.status = 'connecting';
    this.#refresh();
    try {
      const room = await this.#deps.network.spectate(invite, this.#ctx.name, circle);
      if (this.#spectate !== s) {
        room.leave();
        return;
      }
      s.room = room;
      s.status = 'watching';
      s.off.push(
        room.onFailure?.(() => {
          s.status = 'ended';
          s.note = 'The ride room closed.';
          this.#refresh();
        }) ?? (() => {}),
      );
    } catch (err) {
      if (this.#spectate !== s) return;
      s.status = 'ended';
      s.note = noteFor((err as { code?: string }).code ?? 'unknown');
    }
    this.#refresh();
  }

  #driveSpectate(): void {
    const s = this.#spectate;
    if (!s) return;
    if (s.status === 'asking') {
      const m = this.members().find((x) => x.id === s.memberId);
      if (m?.invite) void this.#enterAsSpectator(m.invite);
      else if (this.#now() - s.askedAt > ASK_TIMEOUT_MS) {
        s.status = 'ended';
        s.note = `${s.name}'s app did not open a room to watch.`;
      }
    } else if (s.status === 'watching' && s.room) {
      const now = this.#now();
      if (!s.room.hasLeft && s.room.getRiders().length > 0) s.lastRiderAt = now;
      // The room outlives the ride: nobody riding in it for a few seconds means it is over.
      if (s.room.hasLeft || (s.lastRiderAt > 0 && now - s.lastRiderAt > 5_000)) {
        s.room.leave();
        s.status = 'ended';
        s.note = 'The ride has ended.';
      }
    }
  }

  #onCheer(cheer: IncomingCheer): void {
    this.#feed.push(cheer, this.#now());
    this.#refresh();
  }

  #spectateView(): SpectateView | null {
    const s = this.#spectate;
    if (!s) return null;
    const riders = s.room && !s.room.hasLeft ? s.room.getRiders() : [];
    // The watched friend is the one with that name; gaps are measured from them.
    const focus = riders.find((r) => r.name === s.name) ?? riders[0];
    return {
      memberId: s.memberId,
      name: s.name,
      status: s.status,
      note: s.note,
      riders: riders.map((r) => ({
        peerId: r.peerId,
        name: r.name,
        powerW: Math.round(r.powerW),
        speedMps: r.speedMps,
        distanceM: r.distanceM,
        gapM: focus ? Math.round(r.gapM - focus.gapM) : 0,
      })),
      cheerWaitMs: 0,
    };
  }

  #compute(): CompanionView {
    const data = this.#store.data;
    const ctx = this.#ctx;
    const mp = this.#mp && !this.#mp.closed ? this.#mp : null;
    let status: CompanionView['meetingPoint']['status'];
    if (!this.#store.active) status = 'no-circle';
    else if (!data.prefs.presence) status = 'off';
    else if (mp && mp.state === 'joined') status = 'ready';
    else if (!mp && !this.#mpOpening && this.#mpNote) status = 'failed';
    else status = 'connecting';
    const rows = mp
      ? meetingPointRows(mp.getMembers(), this.#now(), {
          riding: (ctx?.rideState ?? 'idle') !== 'idle',
          inGroup: ctx?.group !== null && ctx?.group !== undefined,
        })
      : [];
    const watching = [
      ...(this.#group?.getSpectators?.() ?? []),
      ...(this.#watchRoom && !this.#watchRoom.hasLeft ? this.#watchRoom.getSpectators() : []),
    ].map((s) => s.name);
    return {
      circles: data.circles.map((c) => ({
        id: c.id,
        name: c.name,
        link: buildCircleLink(c, this.#deps.companionUrl),
        appLink: buildCircleAppLink(c),
        ownServer: c.signallingUrl !== undefined,
      })),
      activeId: data.activeId,
      prefs: data.prefs,
      meetingPoint: { status, note: status === 'failed' ? this.#mpNote : null, members: rows },
      watching,
      bubble: this.#feed.current,
      tally: this.#feed.tally,
      publicCheers: this.#feed.publicCount,
      spectate: this.#spectateView(),
      chalk: this.#chalkView(),
      push: this.#pushView(),
    };
  }

  #chalkView(): ChalkView {
    const shown = this.#store.data.prefs.showChalk;
    const pill = shown ? this.#chalkFeed.pill : null;
    return {
      shown,
      revision: this.#book.revision,
      route: this.#roadItems(),
      pill: pill ? { ...pill, label: chalkPillText(pill) } : null,
      tally: this.#chalkFeed.tally,
      canWrite: this.#store.active !== null,
    };
  }

  /** Recomputes the view; tells the app only when something visible changed. */
  #refresh(): void {
    if (this.#disposed) return;
    const next = this.#compute();
    const key = JSON.stringify(next);
    if (key === this.#viewKey) return;
    this.#viewKey = key;
    this.#view = next;
    this.#deps.onChange(next);
  }
}

function noteFor(code: string): string {
  switch (code) {
    case 'no-relay':
      return 'No relay server reachable — the meeting point will try again in a moment.';
    case 'join-timeout':
    case 'unreachable':
      return "The circle's own server is not reachable — trying again in a moment.";
    case 'room-full':
      return 'The room is full.';
    default:
      return 'Could not reach the meeting point — trying again in a moment.';
  }
}
