/**
 * The companion's network side: the circle's meeting point (announcing "on a phone", never
 * riding) and, while watching, the friend's ride room as a spectator. Same library and transports
 * as the desktop app (@freilauf/p2p); the relay library is loaded on first use.
 */
import {
  ChalkSync,
  draftChalk,
  GroupRide,
  meetingPointChalkLink,
  meetingPointPushLink,
  MeetingPoint,
  PushSync,
  type PushSubscriptionRecord,
  parseInvite,
  type ChalkStyle,
  type CheerKind,
  type CheerSendResult,
  type Circle,
  type GroupRider,
  type MeetingPointMember,
} from '@freilauf/p2p';
import { loadChalk, saveChalk, type RouteCache } from './chalk';
import type { ChalkOutbox } from '@freilauf/p2p';

const RETRY_MS = 10_000;
const ASK_TIMEOUT_MS = 20_000;
/** No rider left in a watched room for this long: the ride is over. */
const ENDED_AFTER_MS = 5_000;

export type SessionStatus = 'connecting' | 'ready' | 'retrying';

export interface SessionDeps {
  openMeetingPoint?: typeof MeetingPoint.open;
  joinRoom?: typeof GroupRide.join;
  now?: () => number;
  /** "Notify me when friends ride" (push.ts): what to announce, and who confirmed it. */
  push?: {
    own(): PushSubscriptionRecord | null;
    acked(memberId: string, name: string, updatedAt: number): void;
  } | null;
}

export class Watch {
  status: 'asking' | 'connecting' | 'watching' | 'ended' = 'asking';
  note: string | null = null;
  room: GroupRide | null = null;
  readonly memberId: string;
  readonly name: string;
  readonly askedAt: number;
  /** Local clock: when a rider was last seen in the room (the room outlives the ride). */
  lastRiderAt = 0;

  constructor(memberId: string, name: string, askedAt: number) {
    this.memberId = memberId;
    this.name = name;
    this.askedAt = askedAt;
  }

  riders(): GroupRider[] {
    return this.room && !this.room.hasLeft ? this.room.getRiders() : [];
  }

  cheer(peerId: string, kind: CheerKind): CheerSendResult {
    if (!this.room) return { ok: false, reason: 'not-connected' };
    return this.room.sendCheer(peerId, kind);
  }

  cheerWaitMs(): number {
    return this.room ? this.room.cheerWaitMs() : 0;
  }

  close(): void {
    this.room?.leave();
    this.room = null;
    this.status = 'ended';
  }
}

export class CompanionSession {
  readonly circle: Circle;
  name: string;
  readonly memberId: string;
  status: SessionStatus = 'connecting';
  #mp: MeetingPoint | null = null;
  #opening = false;
  #retryAt = 0;
  #closed = false;
  #since: number;
  #listeners = new Set<() => void>();
  #deps: Required<Omit<SessionDeps, 'push'>>;
  #pushDeps: SessionDeps['push'];
  #push: PushSync | null = null;
  watch: Watch | null = null;
  /** Chalk messages written here, kept until delivered (and expired), and the circle's routes. */
  readonly outbox: ChalkOutbox;
  readonly routes: RouteCache;
  #chalk: ChalkSync | null = null;

  constructor(circle: Circle, name: string, memberId: string, deps: SessionDeps = {}) {
    this.circle = circle;
    this.name = name;
    this.memberId = memberId;
    this.#deps = {
      openMeetingPoint: deps.openMeetingPoint ?? ((o, d) => MeetingPoint.open(o, d)),
      joinRoom: deps.joinRoom ?? ((c, n, d) => GroupRide.join(c, n, d)),
      now: deps.now ?? Date.now,
    };
    this.#pushDeps = deps.push ?? null;
    this.#since = this.#deps.now();
    const stored = loadChalk(this.#deps.now());
    this.outbox = stored.outbox;
    this.routes = stored.routes;
  }

  /** Routes of the circle are known (from a rider's app, now or earlier). */
  get canWrite(): boolean {
    return this.routes.list().length > 0;
  }

  /** Writes a chalk message into the outbox; it goes out when a rider's app is online. */
  writeChalk(
    routeId: string,
    atM: number,
    text: string,
    style: ChalkStyle,
  ): { ok: true } | { ok: false; message: string } {
    const d = draftChalk(
      { routeId, atM, text, style },
      { name: this.name || 'Friend', memberId: this.memberId },
      this.#deps.now(),
    );
    if (!d.ok)
      return {
        ok: false,
        message:
          d.reason === 'empty' ? 'Write something first.' : 'That route cannot be written on.',
      };
    const added = this.outbox.add(d.message, this.#deps.now());
    if (!added.ok) {
      return {
        ok: false,
        message:
          added.reason === 'limit'
            ? 'You have 30 messages on this route already.'
            : 'That message cannot be written.',
      };
    }
    this.#save();
    this.#chalk?.poke();
    this.#emit();
    return { ok: true };
  }

  removeChalk(id: string): void {
    this.outbox.remove(id);
    this.#save();
    this.#emit();
  }

  #save(): void {
    saveChalk({ outbox: this.outbox, routes: this.routes });
  }

  onChange(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #emit(): void {
    for (const fn of this.#listeners) fn();
  }

  members(): MeetingPointMember[] {
    return this.#mp && !this.#mp.closed ? this.#mp.getMembers() : [];
  }

  /** Call often (the page does at 4 Hz): opens or re-opens the meeting point, drives a watch. */
  tick(): void {
    if (this.#closed) return;
    const now = this.#deps.now();
    if (this.#mp?.closed) {
      this.#mp = null;
      this.#chalk?.close();
      this.#chalk = null;
      this.#push?.close();
      this.#push = null;
      this.status = 'retrying';
      this.#retryAt = now + RETRY_MS;
    }
    if (!this.#mp && !this.#opening && now >= this.#retryAt) void this.#open();
    const w = this.watch;
    if (w?.status === 'asking') {
      const m = this.members().find((x) => x.id === w.memberId);
      if (m?.invite) void this.#enter(w, m.invite);
      else if (now - w.askedAt > ASK_TIMEOUT_MS) {
        w.status = 'ended';
        w.note = `${w.name}’s app did not open the ride to watch. Ask them to switch on “Let friends join or watch my rides”.`;
      }
    } else if (w?.status === 'watching') {
      if (w.riders().length > 0) w.lastRiderAt = now;
      // Gone (the room closed, or nobody rides in it any more for a few seconds): ended.
      if (
        !w.room ||
        w.room.hasLeft ||
        (w.lastRiderAt > 0 && now - w.lastRiderAt > ENDED_AFTER_MS)
      ) {
        w.close();
        w.note = 'The ride has ended.';
      }
    }
  }

  async #open(): Promise<void> {
    this.#opening = true;
    this.status = this.status === 'ready' ? 'retrying' : this.status;
    try {
      const mp = await this.#deps.openMeetingPoint(
        {
          circle: this.circle,
          memberId: this.memberId,
          name: this.name,
          presence: { state: 'idle', since: this.#since, phone: true },
          chalk: true,
          push: true,
        },
        {},
      );
      if (this.#closed) {
        mp.close();
        return;
      }
      this.#mp = mp;
      this.status = 'ready';
      this.#chalk?.close();
      const sync = new ChalkSync({
        link: meetingPointChalkLink(mp),
        store: this.outbox.syncStore(),
        role: 'outbox',
        now: this.#deps.now,
      });
      this.#chalk = sync;
      sync.onDelivered((d) => {
        if (this.outbox.confirm(d.ids, d.memberId, d.name)) {
          this.#save();
          this.#emit();
        }
      });
      sync.onCatalogue((c) => {
        if (this.routes.merge(c.name, c.routes, this.#deps.now())) {
          this.#save();
          this.#emit();
        }
      });
      this.#push?.close();
      const pushDeps = this.#pushDeps;
      if (pushDeps) {
        const push = new PushSync({
          link: meetingPointPushLink(mp),
          role: 'phone',
          own: () => pushDeps.own(),
          now: this.#deps.now,
        });
        push.onAcked((a) => pushDeps.acked(a.memberId, a.name, a.updatedAt));
        this.#push = push;
      }
      mp.onChange(() => this.#emit());
      mp.onFailure(() => {
        this.status = 'retrying';
        this.#emit();
      });
    } catch {
      this.status = 'retrying';
      this.#retryAt = this.#deps.now() + RETRY_MS;
    } finally {
      this.#opening = false;
      this.#emit();
    }
  }

  /** The phone's push record changed: announce it now. */
  pokePush(): void {
    this.#push?.poke();
  }

  rename(name: string): void {
    this.name = name;
    this.#mp?.setPresence({ state: 'idle', since: this.#since, phone: true }, name);
  }

  /** Starts watching a friend: their announced room, or asks their app to open one. */
  startWatching(member: MeetingPointMember): Watch {
    this.stopWatching();
    const w = new Watch(member.id, member.name, this.#deps.now());
    this.watch = w;
    if (member.invite) void this.#enter(w, member.invite);
    else if (!this.#mp?.requestWatch(member.id)) {
      w.status = 'ended';
      w.note = `${member.name} cannot be reached right now.`;
    }
    this.#emit();
    return w;
  }

  stopWatching(): void {
    this.watch?.close();
    this.watch = null;
    this.#emit();
  }

  async #enter(w: Watch, invite: string): Promise<void> {
    w.status = 'connecting';
    this.#emit();
    const parsed = parseInvite(invite);
    if (!parsed.ok) {
      w.status = 'ended';
      w.note = 'That ride cannot be watched.';
      return;
    }
    const { roomCode, secret, signallingUrl } = parsed.invite;
    try {
      const room = await this.#deps.joinRoom(roomCode, this.name, {
        role: 'spectator',
        ...(secret
          ? {
              relay: {
                secret,
                ...(this.circle.relayUrls ? { relayUrls: this.circle.relayUrls } : {}),
              },
            }
          : { signallingUrl: signallingUrl ?? '' }),
      });
      if (this.watch !== w) {
        room.leave();
        return;
      }
      w.room = room;
      w.status = 'watching';
      room.onChange(() => this.#emit());
      room.onFailure(() => {
        w.status = 'ended';
        w.note = 'The connection to the ride was lost.';
        this.#emit();
      });
    } catch (err) {
      w.status = 'ended';
      const code = (err as { code?: string }).code;
      w.note =
        code === 'no-relay'
          ? 'No relay server reachable from this network. Try Wi-Fi or mobile data instead.'
          : code === 'room-full'
            ? 'That ride is full (8 riders and watchers at most).'
            : 'Could not connect to the ride.';
    }
    this.#emit();
  }

  close(): void {
    this.#closed = true;
    this.#chalk?.close();
    this.#chalk = null;
    this.#push?.close();
    this.#push = null;
    this.stopWatching();
    this.#mp?.close();
    this.#mp = null;
  }
}
