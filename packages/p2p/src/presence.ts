/**
 * The meeting point ("Treffpunkt") of a friends' circle (ADR 0013, docs/companion.md): a
 * presence room derived from the circle secret, on the same transports as ride rooms (public
 * relays by default, an own signalling server when the circle names one), but in its own
 * namespace (`CIRCLE_APP_ID`) and never mixed with rides.
 *
 * Every member's app (and the phone companion page) announces a small presence record — who,
 * idle or riding and for how long, what kind of ride, and an invite when friends may join or
 * watch — every 5 s and on change. A record is dropped 20 s after its last announcement.
 *
 * Wire messages (JSON text, ≤ 1 KiB each; `v` is the message version, other versions are
 * ignored):
 *
 *   {"v":1,"t":"auth","mac":"<base64url>"}       proof of the circle secret (circleProof)
 *   {"v":1,"t":"presence","p":{…PresenceInfo}}  only to and from proven peers
 *   {"v":1,"t":"watch-req"}                      "please open a room I can watch"
 *
 * Chalk messages (ADR 0014, `chalkSync.ts`) use the same room: a member that speaks that protocol
 * announces `"chalk":1` in its presence, and only such members are sent `chalk-*` / `routes`
 * messages (≤ 8 KiB, rate-limited by ChalkSync, not by the presence limits below). Apps without
 * it never receive them — and would ignore them as unknown types.
 *
 * Push subscriptions (ADR 0015, `pushSync.ts`) work the same way: members announcing `"push":1`
 * exchange `push-*` messages (≤ 8 KiB, rate-limited by PushSync).
 *
 * Everything from peers is validated field by field and bounded (`sanitizePresence`); at most
 * 32 peers are tracked; each peer may send 1 message per second on average (bursts of 6) and one
 * watch request per 10 s (bursts of 2). Nothing is stored: the list lives in memory only.
 */
import { CHALK_PROTOCOL, isChalkWire, type ChalkLink } from './chalkSync';
import { PUSH_PROTOCOL } from './push';
import { isPushWire, type PushLink } from './pushSync';
import { TokenBucket } from './cheers';
import { circleProof, circleRooms, normaliseCircle, type Circle } from './circle';
import type { IceServerConfig } from './ice';
import { buildInviteLink, buildJoinLink, parseInvite } from './roomCode';
import { defaultTimers, Events, randomBytes, type Timers, type Unsubscribe } from './runtime';
import type { SignallingChannel } from './signalling/channel';
import type { WebSocketFactory } from './signalling/websocket';
import {
  sanitizeName,
  type GroupTransport,
  type TransportFailure,
  type TransportLog,
  type TransportState,
} from './transport';
import { CIRCLE_APP_ID, RelayTransport, type TrysteroModuleLike } from './transports/relay';
import { SignallingMeshTransport } from './transports/selfHosted';
import type { PeerConnectionFactory } from './webrtc';

export const PRESENCE_VERSION = 1;
export const MAX_PRESENCE_MESSAGE_BYTES = 1024;
/** Most members tracked at once (also the relay room's size). */
export const MAX_MEETING_POINT_MEMBERS = 32;
/** Peers in the relay room (a full mesh: every member connects to every other one). */
export const MEETING_POINT_ROOM_SIZE = 16;
export const PRESENCE_ANNOUNCE_MS = 5_000;
export const PRESENCE_EXPIRE_MS = 20_000;
/** A changed presence goes out at once, but not more often than this. */
export const PRESENCE_MIN_GAP_MS = 1_000;
const MAX_FOR_S = 7 * 24 * 3600;
const MAX_ROUTE_NAME = 48;
const MAX_INVITE_LENGTH = 300;
const MEMBER_ID = /^[a-z0-9]{8,24}$/;
/** Proofs are re-sent with announcements until the peer answers with its presence. */
const MAX_PROOF_SENDS = 12;

export type PresenceState = 'idle' | 'riding';
export const RIDE_MODES = ['free', 'route', 'workout', 'rumble', 'group'] as const;
export type PresenceRideMode = (typeof RIDE_MODES)[number];

/** What one member announces. Nothing else is sent; no field is required beyond id and name. */
export interface PresenceInfo {
  /** Random per installation (not linked to anything else), so a member stays one entry. */
  id: string;
  name: string;
  state: PresenceState;
  /** Seconds in this state (relative, so clocks never have to agree). */
  forS: number;
  /** While riding: what kind of ride. */
  mode?: PresenceRideMode;
  /** While riding a route: its name and length. */
  route?: { name: string; lengthM: number };
  /** A ride room friends may enter: a group ride's invite, or a room opened to be watched. */
  invite?: string;
  /** With `invite`: friends may ride along (a group ride); otherwise watch only. */
  join?: boolean;
  /** Friends may watch this member's ride (on request when no invite is announced yet). */
  watch?: boolean;
  /** The phone companion page (it never rides). */
  phone?: boolean;
  /** Speaks the chalk-message protocol of this version (ADR 0014). */
  chalk?: number;
  /** Speaks the push-subscription protocol of this version (ADR 0015). */
  push?: number;
}

function finite(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

/** A ride invite as announced: only well-formed links, rebuilt from their parts. */
export function sanitizeInvite(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_INVITE_LENGTH) return undefined;
  if (!/^freilauf:\/\/join\//i.test(value)) return undefined;
  const parsed = parseInvite(value);
  if (!parsed.ok) return undefined;
  const { roomCode, secret, signallingUrl } = parsed.invite;
  try {
    if (secret) return buildInviteLink(roomCode, secret);
    if (signallingUrl) return buildJoinLink(roomCode, signallingUrl);
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Validates an untrusted presence record. Null when the id or name is unusable; optional fields
 * that are malformed or unknown (a future ride mode) are dropped, an unknown state counts as
 * idle.
 */
export function sanitizePresence(value: unknown): PresenceInfo | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = v['id'];
  if (typeof id !== 'string' || !MEMBER_ID.test(id)) return null;
  if (typeof v['name'] !== 'string') return null;
  const name = sanitizeName(v['name']);
  if (name === '') return null;
  const state: PresenceState = v['state'] === 'riding' ? 'riding' : 'idle';
  const forS = finite(v['forS'], 0, MAX_FOR_S) ? Math.round(v['forS']) : 0;
  const out: PresenceInfo = { id, name, state, forS };
  if (state === 'riding') {
    const mode = v['mode'];
    if (typeof mode === 'string' && (RIDE_MODES as readonly string[]).includes(mode)) {
      out.mode = mode as PresenceRideMode;
    }
    const route = v['route'];
    if (typeof route === 'object' && route !== null && !Array.isArray(route)) {
      const r = route as Record<string, unknown>;
      const routeName =
        typeof r['name'] === 'string' ? sanitizeName(r['name'], MAX_ROUTE_NAME) : '';
      if (routeName !== '' && finite(r['lengthM'], 0, 1_000_000)) {
        out.route = { name: routeName, lengthM: Math.round(r['lengthM']) };
      }
    }
  }
  const invite = sanitizeInvite(v['invite']);
  if (invite) {
    out.invite = invite;
    if (v['join'] === true) out.join = true;
  }
  if (v['watch'] === true) out.watch = true;
  if (v['phone'] === true) out.phone = true;
  const chalk = v['chalk'];
  if (typeof chalk === 'number' && Number.isInteger(chalk) && chalk >= 1 && chalk <= 99) {
    out.chalk = chalk;
  }
  const push = v['push'];
  if (typeof push === 'number' && Number.isInteger(push) && push >= 1 && push <= 99) {
    out.push = push;
  }
  return out;
}

export function encodePresence(p: PresenceInfo): string {
  const clean = sanitizePresence(p);
  if (!clean) throw new Error('Invalid presence.');
  let raw = JSON.stringify({ v: PRESENCE_VERSION, t: 'presence', p: clean });
  if (raw.length > MAX_PRESENCE_MESSAGE_BYTES) {
    const { route: _r, invite: _i, join: _j, ...rest } = clean;
    raw = JSON.stringify({ v: PRESENCE_VERSION, t: 'presence', p: rest });
  }
  return raw;
}

export type MeetingPointMessage =
  { t: 'presence'; p: PresenceInfo } | { t: 'auth'; mac: string } | { t: 'watch-req' };

/** Parses one meeting-point message; null for anything else. Never throws. */
export function decodeMeetingPointMessage(raw: unknown): MeetingPointMessage | null {
  if (typeof raw !== 'string' || raw.length > MAX_PRESENCE_MESSAGE_BYTES) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  if (m['v'] !== PRESENCE_VERSION) return null;
  switch (m['t']) {
    case 'presence': {
      const p = sanitizePresence(m['p']);
      return p ? { t: 'presence', p } : null;
    }
    case 'auth':
      return typeof m['mac'] === 'string' && /^[A-Za-z0-9_-]{22}$/.test(m['mac'])
        ? { t: 'auth', mac: m['mac'] }
        : null;
    case 'watch-req':
      return { t: 'watch-req' };
    default:
      return null;
  }
}

/** A member as the UI shows it. */
export interface MeetingPointMember extends Omit<PresenceInfo, 'forS'> {
  peerId: string;
  /** Local clock: when the member's current state began (receive time − forS). */
  since: number;
  /** Local clock: the last announcement. */
  lastSeenAt: number;
}

/** What the local member announces (`id` and `name` come from the options). */
export interface LocalPresence {
  state: PresenceState;
  /** Local clock: when the state began. */
  since: number;
  mode?: PresenceRideMode;
  route?: { name: string; lengthM: number };
  invite?: string;
  join?: boolean;
  watch?: boolean;
  phone?: boolean;
}

export interface WatchRequest {
  peerId: string;
  memberId: string;
  name: string;
}

export interface MeetingPointDeps {
  /** Relays: the Trystero module or a loader (default: dynamic import). */
  trystero?: TrysteroModuleLike | (() => Promise<TrysteroModuleLike>);
  relayTimeoutMs?: number;
  /** Own server: a custom signalling channel (tests); otherwise the circle's `signallingUrl`. */
  signalling?: SignallingChannel;
  createWebSocket?: WebSocketFactory;
  createPeerConnection?: PeerConnectionFactory;
  iceServers?: IceServerConfig[];
  timers?: Timers;
  now?: () => number;
  announceIntervalMs?: number;
  expireMs?: number;
}

export interface MeetingPointOptions {
  circle: Circle;
  /** This installation's member id (`[a-z0-9]{8,24}`, random, kept locally). */
  memberId: string;
  name: string;
  presence: LocalPresence;
  /** Announce and accept the chalk-message protocol (ADR 0014). */
  chalk?: boolean;
  /** Announce and accept the push-subscription protocol (ADR 0015). */
  push?: boolean;
}

interface PeerRecord {
  authed: boolean;
  proofsSent: number;
  heard: boolean;
  info: PresenceInfo | null;
  receivedAt: number;
  /** A presence that arrived while its sender's proof was still being checked. */
  early: { info: PresenceInfo; at: number } | null;
  bucket: TokenBucket;
  watchBucket: TokenBucket;
  expected: Promise<string> | null;
}

interface MeetingPointEvents {
  change: undefined;
  chalk: { peerId: string; data: string };
  push: { peerId: string; data: string };
  'watch-request': WatchRequest;
  log: TransportLog;
  failure: TransportFailure;
}

/** A random member id (16 chars of [a-z0-9]). */
export function generateMemberId(random: (n: number) => Uint8Array = randomBytes): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (const b of random(16)) out += alphabet[b % alphabet.length];
  return out;
}

export class MeetingPoint {
  readonly circle: Circle;
  readonly memberId: string;
  #name: string;
  #presence: LocalPresence;
  #transport: GroupTransport;
  #events = new Events<MeetingPointEvents>();
  #peers = new Map<string, PeerRecord>();
  #now: () => number;
  #timers: Timers;
  #announceMs: number;
  #expireMs: number;
  #interval: unknown = null;
  #pending: unknown = null;
  #lastSentAt = -Infinity;
  #closed = false;
  #failure: TransportFailure | null = null;
  #off: Unsubscribe[] = [];
  readonly #chalk: boolean;
  readonly #push: boolean;

  /** Opens the circle's meeting point. Rejects with a `GroupError` like `GroupRide.join`. */
  static async open(
    options: MeetingPointOptions,
    deps: MeetingPointDeps = {},
  ): Promise<MeetingPoint> {
    const circle = normaliseCircle(options.circle);
    if (!MEMBER_ID.test(options.memberId)) throw new Error('Invalid member id.');
    const rooms = await circleRooms(circle.secret);
    const mp = new MeetingPoint(circle, options, deps);
    try {
      await mp.#transport.start(
        mp.#transport.kind === 'relays' ? rooms.relayRoom : rooms.signallingRoom,
        // The own server sees this name; the members learn the real one from the presence.
        'member',
      );
    } catch (err) {
      mp.close();
      throw err;
    }
    return mp;
  }

  private constructor(circle: Circle, options: MeetingPointOptions, deps: MeetingPointDeps) {
    this.circle = circle;
    this.memberId = options.memberId;
    this.#name = sanitizeName(options.name) || 'Friend';
    this.#presence = { ...options.presence };
    this.#chalk = options.chalk === true;
    this.#push = options.push === true;
    this.#now = deps.now ?? Date.now;
    this.#timers = deps.timers ?? defaultTimers;
    this.#announceMs = deps.announceIntervalMs ?? PRESENCE_ANNOUNCE_MS;
    this.#expireMs = deps.expireMs ?? PRESENCE_EXPIRE_MS;
    if (circle.signallingUrl || deps.signalling) {
      this.#transport = new SignallingMeshTransport({
        signallingUrl: circle.signallingUrl,
        signalling: deps.signalling,
        createWebSocket: deps.createWebSocket,
        createPeerConnection: deps.createPeerConnection,
        iceServers: deps.iceServers,
        timers: this.#timers,
      });
    } else {
      this.#transport = new RelayTransport({
        secret: circle.secret,
        appId: CIRCLE_APP_ID,
        maxPeers: MEETING_POINT_ROOM_SIZE,
        trystero: deps.trystero,
        relayUrls: circle.relayUrls,
        relayTimeoutMs: deps.relayTimeoutMs,
        iceServers: deps.iceServers,
        timers: this.#timers,
        now: this.#now,
      });
    }
    const t = this.#transport;
    this.#off = [
      t.on('peer-joined', ({ peerId }) => {
        if (this.#peers.size >= MAX_MEETING_POINT_MEMBERS || this.#peers.has(peerId)) return;
        this.#peers.set(peerId, {
          authed: false,
          proofsSent: 0,
          heard: false,
          info: null,
          receivedAt: 0,
          early: null,
          bucket: new TokenBucket(6, 1_000),
          watchBucket: new TokenBucket(2, 10_000),
          expected: null,
        });
      }),
      t.on('peer-left', ({ peerId }) => {
        const had = this.#peers.get(peerId)?.info;
        this.#peers.delete(peerId);
        if (had) this.#changed();
      }),
      t.on('status', ({ peerId, status }) => {
        if (status === 'connected') this.#sendProof(peerId);
      }),
      t.on('message', ({ peerId, data }) => this.#onMessage(peerId, data)),
      t.on('state', () => this.#changed()),
      t.on('log', (line) => this.#events.emit('log', line)),
      t.on('failed', (failure) => {
        this.#failure = failure;
        this.#events.emit('failure', failure);
        this.close();
      }),
    ];
    this.#interval = this.#timers.setInterval(() => this.#tick(), this.#announceMs);
  }

  /** 'relays' (default) or 'self-hosted' (the circle names an own signalling server). */
  get transport(): 'relays' | 'self-hosted' {
    return this.#transport.kind;
  }

  get state(): TransportState {
    return this.#transport.state;
  }

  get localPeerId(): string {
    return this.#transport.localPeerId;
  }

  get failure(): TransportFailure | null {
    return this.#failure;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Replaces what the local member announces; sent at once (at most once per second). */
  setPresence(presence: LocalPresence, name?: string): void {
    const before = JSON.stringify([this.#presence, this.#name]);
    this.#presence = { ...presence };
    if (name !== undefined) this.#name = sanitizeName(name) || 'Friend';
    if (JSON.stringify([this.#presence, this.#name]) === before) return;
    this.#scheduleSend();
  }

  /** The current local record as it goes on the wire. */
  localInfo(now: number = this.#now()): PresenceInfo {
    const p = this.#presence;
    const info: PresenceInfo = {
      id: this.memberId,
      name: this.#name,
      state: p.state,
      forS: Math.max(0, Math.min(MAX_FOR_S, Math.round((now - p.since) / 1000))),
      ...(p.state === 'riding' && p.mode ? { mode: p.mode } : {}),
      ...(p.state === 'riding' && p.route ? { route: p.route } : {}),
      ...(p.invite ? { invite: p.invite, ...(p.join ? { join: true } : {}) } : {}),
      ...(p.watch ? { watch: true } : {}),
      ...(p.phone ? { phone: true } : {}),
      ...(this.#chalk ? { chalk: CHALK_PROTOCOL } : {}),
      ...(this.#push ? { push: PUSH_PROTOCOL } : {}),
    };
    return (
      sanitizePresence(info) ?? { id: this.memberId, name: this.#name, state: 'idle', forS: 0 }
    );
  }

  /**
   * The other members (proven, announced within the last 20 s), riding first. One entry per
   * member id (the latest), never the local member.
   */
  getMembers(now: number = this.#now()): MeetingPointMember[] {
    const byId = new Map<string, MeetingPointMember>();
    for (const [peerId, rec] of this.#peers) {
      const info = rec.info;
      if (!rec.authed || !info || now - rec.receivedAt > this.#expireMs) continue;
      if (info.id === this.memberId) continue;
      const { forS, ...rest } = info;
      const member: MeetingPointMember = {
        ...rest,
        peerId,
        since: rec.receivedAt - forS * 1000,
        lastSeenAt: rec.receivedAt,
      };
      const prev = byId.get(info.id);
      if (!prev || prev.lastSeenAt < member.lastSeenAt) byId.set(info.id, member);
    }
    return [...byId.values()]
      .sort(
        (a, b) =>
          (a.state === 'riding' ? 0 : 1) - (b.state === 'riding' ? 0 : 1) ||
          a.name.localeCompare(b.name) ||
          (a.id < b.id ? -1 : 1),
      )
      .slice(0, MAX_MEETING_POINT_MEMBERS);
  }

  /** Asks the member to open a room this member can watch. False when not reachable. */
  requestWatch(memberId: string): boolean {
    if (this.#closed) return false;
    const target = this.getMembers().find((m) => m.id === memberId);
    if (!target) return false;
    return this.#transport.send(
      target.peerId,
      JSON.stringify({ v: PRESENCE_VERSION, t: 'watch-req' }),
    );
  }

  onChange(listener: () => void): Unsubscribe {
    return this.#events.on('change', listener);
  }

  /** Chalk-protocol messages from proven members (only with `chalk: true`). */
  onChalk(listener: (m: { peerId: string; data: string }) => void): Unsubscribe {
    return this.#events.on('chalk', listener);
  }

  /** Sends a chalk-protocol message to a proven, connected member. */
  sendChalk(peerId: string, data: string): boolean {
    if (this.#closed || !this.#chalk || !isChalkWire(data)) return false;
    const rec = this.#peers.get(peerId);
    if (!rec?.authed || !rec.info?.chalk || !this.#connected(peerId)) return false;
    return this.#transport.send(peerId, data);
  }

  /** Push-protocol messages from proven members (only with `push: true`). */
  onPush(listener: (m: { peerId: string; data: string }) => void): Unsubscribe {
    return this.#events.on('push', listener);
  }

  /** Sends a push-protocol message to a proven, connected member that speaks it. */
  sendPush(peerId: string, data: string): boolean {
    if (this.#closed || !this.#push || !isPushWire(data)) return false;
    const rec = this.#peers.get(peerId);
    if (!rec?.authed || !rec.info?.push || !this.#connected(peerId)) return false;
    return this.#transport.send(peerId, data);
  }

  onWatchRequest(listener: (request: WatchRequest) => void): Unsubscribe {
    return this.#events.on('watch-request', listener);
  }

  onLog(listener: (line: TransportLog) => void): Unsubscribe {
    return this.#events.on('log', listener);
  }

  onFailure(listener: (failure: TransportFailure) => void): Unsubscribe {
    return this.#events.on('failure', listener);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#interval !== null) this.#timers.clearInterval(this.#interval);
    if (this.#pending !== null) this.#timers.clearTimeout(this.#pending);
    this.#interval = this.#pending = null;
    for (const off of this.#off) off();
    this.#off = [];
    this.#transport.close();
    this.#peers.clear();
    this.#events.emit('change', undefined);
    this.#events.clear();
  }

  // ---- internals -------------------------------------------------------------------------------

  #changed(): void {
    if (!this.#closed) this.#events.emit('change', undefined);
  }

  #connected(peerId: string): boolean {
    return this.#transport.getPeers().some((p) => p.peerId === peerId && p.status === 'connected');
  }

  #sendProof(peerId: string): void {
    const rec = this.#peers.get(peerId);
    if (!rec || this.#closed || rec.proofsSent >= MAX_PROOF_SENDS) return;
    rec.proofsSent += 1;
    const from = this.localPeerId;
    void circleProof(this.circle.secret, from, peerId).then(
      (mac) => {
        if (this.#closed || this.#peers.get(peerId) !== rec) return;
        this.#transport.send(peerId, JSON.stringify({ v: PRESENCE_VERSION, t: 'auth', mac }));
      },
      () => undefined,
    );
  }

  #onMessage(peerId: string, data: string): void {
    const rec = this.#peers.get(peerId);
    if (!rec || this.#closed) return;
    const now = this.#now();
    // Chalk messages have their own limits (ChalkSync) and never count against presence.
    if (isChalkWire(data)) {
      if (this.#chalk && rec.authed && rec.info?.chalk) {
        this.#events.emit('chalk', { peerId, data });
      }
      return;
    }
    if (isPushWire(data)) {
      if (this.#push && rec.authed && rec.info?.push) {
        this.#events.emit('push', { peerId, data });
      }
      return;
    }
    if (!rec.bucket.take(now)) return;
    const msg = decodeMeetingPointMessage(data);
    if (!msg) return;
    if (msg.t === 'auth') {
      if (rec.authed) return;
      rec.expected ??= circleProof(this.circle.secret, peerId, this.localPeerId);
      void rec.expected.then(
        (want) => {
          if (this.#closed || this.#peers.get(peerId) !== rec || rec.authed) return;
          if (want !== msg.mac) {
            this.#events.emit('log', {
              level: 'warn',
              message: 'a meeting-point peer failed the circle check',
            });
            return;
          }
          rec.authed = true;
          if (rec.early) {
            rec.heard = true;
            rec.info = rec.early.info;
            rec.receivedAt = rec.early.at;
            rec.early = null;
            this.#changed();
          }
          // They may have missed our proof (lossy mesh): send it again, then our presence.
          rec.proofsSent = Math.min(rec.proofsSent, MAX_PROOF_SENDS - 1);
          this.#sendProof(peerId);
          this.#transport.send(peerId, encodePresence(this.localInfo()));
        },
        () => undefined,
      );
      return;
    }
    if (!rec.authed) {
      // The proof may still be being checked (Web Crypto is asynchronous): keep the latest.
      if (msg.t === 'presence' && rec.expected) rec.early = { info: msg.p, at: now };
      return;
    }
    if (msg.t === 'presence') {
      rec.heard = true;
      rec.info = msg.p;
      rec.receivedAt = now;
      this.#changed();
      return;
    }
    // watch-req
    if (!rec.info || !rec.watchBucket.take(now)) return;
    this.#events.emit('watch-request', { peerId, memberId: rec.info.id, name: rec.info.name });
  }

  #scheduleSend(): void {
    if (this.#closed || this.#pending !== null) return;
    const wait = this.#lastSentAt + PRESENCE_MIN_GAP_MS - this.#now();
    if (wait <= 0) {
      this.#announce();
      return;
    }
    this.#pending = this.#timers.setTimeout(() => {
      this.#pending = null;
      this.#announce();
    }, wait);
  }

  #announce(): void {
    if (this.#closed) return;
    this.#lastSentAt = this.#now();
    const raw = encodePresence(this.localInfo());
    for (const [peerId, rec] of this.#peers) {
      if (rec.authed && this.#connected(peerId)) this.#transport.send(peerId, raw);
    }
  }

  #tick(): void {
    if (this.#closed) return;
    const now = this.#now();
    let expired = false;
    for (const [peerId, rec] of this.#peers) {
      if (!rec.heard && this.#connected(peerId)) this.#sendProof(peerId);
      if (rec.info && now - rec.receivedAt > this.#expireMs) {
        rec.info = null;
        rec.heard = false;
        expired = true;
      }
    }
    this.#announce();
    if (expired) this.#changed();
  }
}

/**
 * The meeting point as ChalkSync sees it: proven members announcing the chalk protocol, their
 * chalk messages, and a change signal (members coming and going).
 */
export function meetingPointChalkLink(mp: MeetingPoint): ChalkLink {
  return {
    peers: () =>
      mp
        .getMembers()
        .filter((m) => (m.chalk ?? 0) >= CHALK_PROTOCOL)
        .map((m) => ({ peerId: m.peerId, memberId: m.id, name: m.name, phone: m.phone === true })),
    send: (peerId, raw) => mp.sendChalk(peerId, raw),
    onMessage: (listener) => mp.onChalk(({ peerId, data }) => listener(peerId, data)),
    onPeers: (listener) => mp.onChange(listener),
  };
}

/** The meeting point as PushSync sees it: proven members announcing the push protocol. */
export function meetingPointPushLink(mp: MeetingPoint): PushLink {
  return {
    peers: () =>
      mp
        .getMembers()
        .filter((m) => (m.push ?? 0) >= PUSH_PROTOCOL)
        .map((m) => ({ peerId: m.peerId, memberId: m.id, name: m.name, phone: m.phone === true })),
    send: (peerId, raw) => mp.sendPush(peerId, raw),
    onMessage: (listener) => mp.onPush(({ peerId, data }) => listener(peerId, data)),
    onPeers: (listener) => mp.onChange(listener),
  };
}
