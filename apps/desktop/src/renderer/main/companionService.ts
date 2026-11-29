/**
 * Friends' circles in the app (docs/companion.md, ADR 0013): the stored circles and switches, the
 * circle's meeting point while the app is open, a room friends can watch a solo ride in (opened
 * when one of them asks), watching a friend from the app, and the cheers that arrive.
 *
 * None of this reaches the ride: cheers and spectators never touch the ride controller, the
 * recording or the trainer (companionService.test.ts checks it with a real RideController).
 */
import {
  buildCircleAppLink,
  buildCircleLink,
  parseCircleLink,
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
import type { LiveSocial, LiveState } from '../../shared/contract';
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
  spectate: SpectateView | null;
}

export interface CompanionDeps {
  storage: KeyValueStorage | null;
  network: CompanionNetwork;
  /** The companion page's address (circle links point there). */
  companionUrl: string;
  defaultRelays: readonly string[];
  now?: () => number;
  log?: ScopedLog;
  onChange: (view: CompanionView) => void;
}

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

  constructor(deps: CompanionDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#store = new CompanionStore(deps.storage);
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

  /** A new ride started: the cheer count starts over. */
  rideStarted(): void {
    this.#feed.reset();
    this.#refresh();
  }

  /** Cheers of the ride so far (for the summary). */
  get tally(): CheerTally {
    return this.#feed.tally;
  }

  /** What the overlay shows (watching, the current cheer). Null when there is nothing. */
  social(): LiveSocial | null {
    const v = this.#view;
    if (v.watching.length === 0 && !v.bubble) return null;
    return {
      watching: v.watching.length,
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
    this.#feed.tick(this.#now());
    if (this.#mp && !this.#mp.closed) this.#mp.setPresence(this.#presence(ctx), ctx.name);
    this.#refresh();
  }

  dispose(): void {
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
      spectate: this.#spectateView(),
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
