import {
  CheerInbox,
  ROLE_RESEND_MS,
  TokenBucket,
  cheerId,
  decodeSocialMessage,
  encodeCheer,
  encodeRole,
  isCheerKind,
  type CheerKind,
  type CheerSendResult,
  type IncomingCheer,
  type PeerRole,
} from './cheers';
import {
  SharedDocuments,
  type DocumentEvent,
  type LocalDocument,
  type SharedDocument,
  type ShareResult,
  type StartAnnouncement,
  type StartResult,
} from './documents';
import {
  AttackInbox,
  AttackOutbox,
  ClaimInbox,
  ClaimOutbox,
  attackEpoch,
  decodeRumbleMessage,
  encodeAck,
  encodeClaimAck,
  type AttackMessage,
  type AttackOutcomeEvent,
  type AttackPayload,
  type AttackVerdict,
  type ClaimMessage,
  type ClaimOutcomeEvent,
  type ClaimPayload,
  type ClaimVerdict,
  type IncomingAttack,
  type IncomingClaim,
} from './rumble';
import {
  decodeStateMessage,
  encodeStateMessage,
  extrapolateDistance,
  type LocalRoutePlacement,
  RemoteRiders,
  raceOffsetOf,
  routeAhead,
  sanitizeRiderState,
} from './riderState';
import type { IceServerConfig } from './ice';
import {
  buildInviteLink,
  buildJoinLink,
  formatInviteCode,
  formatRoomCode,
  generateInviteSecret,
  generateRoomCode,
  isValidInviteSecret,
  normaliseRoomCode,
  parseRoomCode,
} from './roomCode';
import { defaultTimers, Events, type Timers, type Unsubscribe } from './runtime';
import type { SignallingChannel } from './signalling/channel';
import type { WebSocketFactory } from './signalling/websocket';
import {
  GroupError,
  sanitizeName,
  type GroupTransport,
  type MeshPeer,
  type TransportFailure,
  type TransportLog,
  type TransportProblem,
  type TransportState,
} from './transport';
import { RelayTransport, type TrysteroModuleLike } from './transports/relay';
import { SignallingMeshTransport } from './transports/selfHosted';
import type { GroupRider, GroupRules, RiderState } from './types';
import type { PeerConnectionFactory } from './webrtc';

/** A peer that just entered the room (see `GroupRide.onPeerJoined`). */
export interface PeerJoined {
  peerId: string;
  /**
   * Display name, sanitised. Self-hosted: from the signalling join. Relays: not known yet when
   * this fires (the name follows in the peer's first message), so it is 'Rider'; `getPeers()`
   * and `onChange` carry the real name once it arrives.
   */
  name: string;
}

/** Options for the default transport (public relays, see transports/relay.ts). */
export interface RelayDeps {
  /** The invite secret. `GroupRide.create` generates one when omitted; `join` requires it. */
  secret?: string;
  /** The Trystero module or a loader for it (default: dynamic `import('trystero')`). */
  trystero?: TrysteroModuleLike | (() => Promise<TrysteroModuleLike>);
  /** Relay URLs (default `DEFAULT_RELAY_URLS`). */
  relayUrls?: readonly string[];
  /** No relay reachable after this long → the ride fails with `no-relay`. Default 15 s. */
  relayTimeoutMs?: number;
}

/** What the app feeds in; name and timestamp are added by GroupRide. */
export type LocalRiderState = Omit<RiderState, 'name' | 'sentAt'> & {
  /**
   * Length and kind of the local rider's route (with `route`): needed to measure the others'
   * gaps along it. Not broadcast.
   */
  routeShape?: { lengthM: number; loop: boolean };
};

export const BROADCAST_INTERVAL_MS = 250; // 4 Hz

export interface GroupRideDeps {
  /**
   * Default transport: public relays (Trystero). Takes precedence over the self-hosted options
   * below. Exactly one of `relay`, `signalling`, `signallingUrl` is needed.
   */
  relay?: RelayDeps;
  /** Self-hosted: ws(s):// URL of the signalling server. */
  signallingUrl?: string;
  /** Custom signalling channel (overrides `signallingUrl`). Must not have joined yet. */
  signalling?: SignallingChannel;
  /** WebSocket constructor for the default signalling (default: global WebSocket). */
  createWebSocket?: WebSocketFactory;
  /** RTCPeerConnection factory (default: global RTCPeerConnection). */
  createPeerConnection?: PeerConnectionFactory;
  /** ICE servers (default: public STUN), for both transports. TURN servers go here too. */
  iceServers?: IceServerConfig[];
  /** Local clock, epoch ms. Default Date.now. Used for `sentAt` and receive times. */
  now?: () => number;
  timers?: Timers;
  /** Default 250 ms (4 Hz). */
  broadcastIntervalMs?: number;
  /**
   * 'rider' (default) or 'spectator': a spectator only watches (ADR 0013). It sends no rider
   * state (`setLocalState` is refused), tells the others its role, does not fetch shared
   * documents, and is never one of the riders on anyone's screen.
   */
  role?: PeerRole;
  /** Relays only: the namespace (default `FREILAUF_APP_ID`). Mainly for tests. */
  appId?: string;
  /**
   * Upper bound (UTF-8 bytes) for one outgoing shared-document message; larger documents are
   * chunked. Default 1100 (one SCTP packet), minimum 200. Mainly for tests.
   */
  documentMessageMaxBytes?: number;
}

interface GroupRideEvents {
  change: undefined;
  'peer-joined': PeerJoined;
  failure: TransportFailure;
  problem: TransportProblem;
  log: TransportLog;
  'attack-result': AttackOutcomeEvent;
  'claim-result': ClaimOutcomeEvent;
  cheer: IncomingCheer;
}

/** A peer in the room that watches (sent the spectator role). */
export interface Spectator {
  peerId: string;
  name: string;
}

/**
 * Decides what an incoming Rumble attack does (the app: plausibility, protection, rain cape)
 * and applies it to the local rider. Called at most once per attack id.
 */
export type AttackHandler = (attack: IncomingAttack) => AttackVerdict;

/**
 * Decides a claim on one of the local rider's mud puddles (the app: the puddle is live and
 * unused, the claimer plausibly rode through it). The first claim it grants is the puddle's one
 * hit; it must answer every later claim on that puddle with 'taken' (and a repeat by the same
 * claimer with 'granted' again). Called at most once per claim id.
 */
export type ClaimHandler = (claim: IncomingClaim) => ClaimVerdict;

/** Problems are kept this long for `getProblems()`. */
const PROBLEM_KEEP_MS = 60_000;

/**
 * A group ride: joins a room, keeps a direct WebRTC connection to every other rider (through the
 * relay transport by default, or the self-hosted mesh), broadcasts the local rider's state at
 * 4 Hz and exposes the remote riders extrapolated to "now".
 */
export class GroupRide {
  readonly roomCode: string;
  readonly name: string;
  /** Relay rides: the invite secret (Trystero room password). '' for self-hosted rides. */
  readonly secret: string;
  #transport: GroupTransport;
  #riders = new RemoteRiders();
  #docs: SharedDocuments;
  #events = new Events<GroupRideEvents>();
  #now: () => number;
  #timers: Timers;
  #interval: unknown;
  #signallingUrl: string | undefined;
  #local: {
    state: Omit<RiderState, 'name' | 'sentAt'>;
    at: number;
    shape: { lengthM: number; loop: boolean } | null;
  } | null = null;
  #problems: TransportProblem[] = [];
  #failure: TransportFailure | null = null;
  #left = false;
  #unsubscribe: Unsubscribe[] = [];
  readonly #inbox = new AttackInbox();
  #outbox: AttackOutbox;
  #attackHandler: AttackHandler | null = null;
  readonly #claimInbox = new ClaimInbox();
  #claimOutbox: ClaimOutbox;
  #claimHandler: ClaimHandler | null = null;
  readonly role: PeerRole;
  /** Peers that announced the spectator role (their state, if any, is ignored). */
  readonly #spectators = new Set<string>();
  readonly #cheerInbox = new CheerInbox();
  readonly #cheerBucket = new TokenBucket();
  #roleSentAt = -Infinity;

  /** Creates a new room with a random code (and, for relay rides, a new secret) and joins it. */
  static create(name: string, deps: GroupRideDeps): Promise<GroupRide> {
    const code = generateRoomCode();
    if (deps.relay && !deps.relay.secret) {
      return GroupRide.join(code, name, {
        ...deps,
        relay: { ...deps.relay, secret: generateInviteSecret(code) },
      });
    }
    return GroupRide.join(code, name, deps);
  }

  /**
   * Joins the room `roomCode` (user input is normalised). Rejects with a `GroupError` (`code`
   * e.g. `invalid-room`, `invalid-secret`, `room-full`, `join-timeout`, `relay-unavailable`).
   * Relay rides resolve as soon as the room exists locally — finding a relay and other riders
   * happens afterwards (`signallingState`, `onFailure` with `no-relay`).
   */
  static async join(roomCode: string, name: string, deps: GroupRideDeps): Promise<GroupRide> {
    const code = parseRoomCode(roomCode);
    if (!code) throw new GroupError('invalid-room', `Invalid room code: ${roomCode}`);
    if (deps.relay && !isValidInviteSecret(code, deps.relay.secret ?? '')) {
      throw new GroupError('invalid-secret', 'The invite secret is missing or not valid.');
    }
    const ride = new GroupRide(code, name, deps);
    try {
      await ride.#transport.start(code, ride.name);
    } catch (err) {
      ride.leave();
      throw err;
    }
    return ride;
  }

  private constructor(roomCode: string, name: string, deps: GroupRideDeps) {
    this.roomCode = roomCode;
    this.name = sanitizeName(name) || 'Rider';
    this.#now = deps.now ?? Date.now;
    this.#timers = deps.timers ?? defaultTimers;
    this.role = deps.role === 'spectator' ? 'spectator' : 'rider';
    if (deps.relay) {
      this.secret = normaliseRoomCode(deps.relay.secret ?? '');
      this.#transport = new RelayTransport({
        secret: this.secret,
        trystero: deps.relay.trystero,
        relayUrls: deps.relay.relayUrls,
        relayTimeoutMs: deps.relay.relayTimeoutMs,
        ...(deps.appId ? { appId: deps.appId } : {}),
        iceServers: deps.iceServers,
        timers: this.#timers,
        now: this.#now,
      });
    } else {
      this.secret = '';
      this.#signallingUrl = deps.signallingUrl;
      this.#transport = new SignallingMeshTransport({
        signallingUrl: deps.signallingUrl,
        signalling: deps.signalling,
        createWebSocket: deps.createWebSocket,
        createPeerConnection: deps.createPeerConnection,
        iceServers: deps.iceServers,
        timers: this.#timers,
      });
    }
    const transport = this.#transport;
    this.#docs = new SharedDocuments({
      send: (peerId, data) => transport.send(peerId, data),
      broadcast: (data) => transport.broadcast(data),
      peerName: (peerId) => this.#peerName(peerId),
      now: this.#now,
      timers: this.#timers,
      maxMessageBytes: deps.documentMessageMaxBytes,
    });
    this.#outbox = new AttackOutbox({
      epoch: attackEpoch(),
      // The mesh channel is unreliable and unordered: re-send until acknowledged. The relay
      // channel is reliable and ordered: one send arrives (or the peer is gone).
      retry: transport.kind === 'self-hosted',
      send: (to, raw) => transport.send(to, raw),
      done: (outcome) => this.#events.emit('attack-result', outcome),
    });
    this.#claimOutbox = new ClaimOutbox({
      epoch: attackEpoch(),
      retry: transport.kind === 'self-hosted',
      send: (to, raw) => transport.send(to, raw),
      done: (outcome) => this.#events.emit('claim-result', outcome),
    });
    const changed = () => this.#events.emit('change', undefined);
    this.#unsubscribe = [
      // Synchronous, and strictly before any message from or to that peer passes the transport
      // (see onPeerJoined): both transports emit this when they first learn of the peer.
      transport.on('peer-joined', ({ peerId, name }) => {
        this.#events.emit('peer-joined', { peerId, name: sanitizeName(name) || 'Rider' });
      }),
      transport.on('message', ({ peerId, data }) => {
        const state = decodeStateMessage(data);
        if (state) {
          // A spectator never rides: whatever it sends as state is ignored.
          if (this.#spectators.has(peerId)) return;
          if (this.#riders.ingest(peerId, state, this.#now())) changed();
          return;
        }
        const social = decodeSocialMessage(data);
        if (social) {
          if (social.type === 'role') this.#onRole(peerId);
          else this.#onCheer(peerId, social.kind, social.id);
          return;
        }
        // A spectator does not fetch documents (workouts, routes, community data) and is never
        // a Rumble target (nobody sees it as a rider).
        if (this.role === 'spectator') return;
        const rumble = decodeRumbleMessage(data);
        if (rumble) {
          if (rumble.type === 'rumble-ack') this.#outbox.ack(peerId, rumble);
          else if (rumble.type === 'rumble-attack') this.#onAttack(peerId, rumble);
          else if (rumble.type === 'puddle-ack') this.#claimOutbox.ack(peerId, rumble);
          else this.#onClaim(peerId, rumble);
          return;
        }
        this.#docs.handleMessage(peerId, data); // ignores anything that is not a doc message
      }),
      transport.on('peer-left', ({ peerId }) => {
        this.#riders.remove(peerId);
        this.#spectators.delete(peerId);
        this.#cheerInbox.removePeer(peerId);
        this.#docs.removePeer(peerId);
        this.#inbox.removePeer(peerId);
        this.#outbox.removePeer(peerId);
        this.#claimInbox.removePeer(peerId);
        this.#claimOutbox.removePeer(peerId);
        changed();
      }),
      transport.on('status', ({ peerId, status }) => {
        if (status === 'connected') {
          this.#sendTo(peerId);
          if (this.role === 'spectator') transport.send(peerId, encodeRole());
          else this.#docs.peerConnected(peerId);
        }
        changed();
      }),
      transport.on('peer-updated', changed),
      transport.on('state', changed),
      transport.on('problem', (problem) => {
        const now = this.#now();
        this.#problems = [
          ...this.#problems.filter((p) => now - p.at < PROBLEM_KEEP_MS && p.code !== problem.code),
          problem,
        ];
        this.#events.emit('problem', problem);
        changed();
      }),
      transport.on('log', (line) => this.#events.emit('log', line)),
      transport.on('failed', (failure) => {
        this.#failure = failure;
        this.#events.emit('failure', failure);
        this.leave();
      }),
    ];
    this.#interval = this.#timers.setInterval(
      () => this.#broadcast(),
      deps.broadcastIntervalMs ?? BROADCAST_INTERVAL_MS,
    );
  }

  get localPeerId(): string {
    return this.#transport.localPeerId;
  }

  /** 'relays' (default) or 'self-hosted'. */
  get transport(): 'relays' | 'self-hosted' {
    return this.#transport.kind;
  }

  /**
   * Relays: `connecting` until a relay answers, then `joined` (others can find us). Self-hosted:
   * the signalling channel's state.
   */
  get signallingState(): TransportState {
    return this.#transport.state;
  }

  get hasLeft(): boolean {
    return this.#left;
  }

  /** Why the ride ended by itself (e.g. `no-relay`), or null. */
  get failure(): TransportFailure | null {
    return this.#failure;
  }

  /**
   * The invite to share. Relays: `freilauf://join/<CODE>#<SECRET>`. Self-hosted:
   * `freilauf://join/<CODE>?s=<url>` (without `s` when a custom channel is used).
   */
  get joinLink(): string {
    if (this.#transport.kind === 'relays') return buildInviteLink(this.roomCode, this.secret);
    return buildJoinLink(this.roomCode, this.#signallingUrl);
  }

  /** Relays: the whole invite to read out (`ABC-DEF-GHJK-MNPQ-RSTU`); self-hosted: `ABC-DEF`. */
  get inviteCode(): string {
    if (this.#transport.kind === 'relays') return formatInviteCode(this.roomCode, this.secret);
    return formatRoomCode(this.roomCode);
  }

  /**
   * Updates the local rider's state; it is broadcast with the next 4 Hz tick. Returns false (and
   * keeps the previous state) if the values are invalid (NaN, out of range).
   */
  setLocalState(state: LocalRiderState): boolean {
    if (this.role === 'spectator') return false;
    const now = this.#now();
    const { routeShape, ...broadcast } = state;
    const checked = sanitizeRiderState({ ...broadcast, name: this.name, sentAt: Math.max(1, now) });
    if (!checked) return false;
    const { name: _n, sentAt: _s, ...local } = checked;
    const shape =
      routeShape && Number.isFinite(routeShape.lengthM) && routeShape.lengthM > 0
        ? { lengthM: routeShape.lengthM, loop: routeShape.loop === true }
        : null;
    this.#local = { state: local, at: now, shape };
    return true;
  }

  /** Remote riders at local time `now` (default: the clock), leader first, `gapM` vs. local. */
  getRiders(now: number = this.#now()): GroupRider[] {
    return this.#riders.getRiders(
      now,
      this.#localDistance(now),
      this.#localRoute(now),
      this.#local ? raceOffsetOf(this.#local.state) : 0,
    );
  }

  /**
   * The rules of this ride: the local rider's own when they set some (the host does, in
   * `setLocalState`), otherwise the host's as received; null when nobody sent any.
   */
  getRules(): GroupRules | null {
    return this.#local?.state.rules ?? this.#riders.getRules();
  }

  /**
   * Connection status of every peer in the room (including ones that sent no state yet). Relay
   * rides list only peers with an open connection; `name` is '' until the peer has sent it.
   */
  getPeers(): MeshPeer[] {
    return this.#transport.getPeers();
  }

  // ---- spectators and cheers (ADR 0013) ---------------------------------------------------------

  /** Connected peers that watch this ride (never riders). */
  getSpectators(): Spectator[] {
    const peers = this.#transport.getPeers();
    return peers
      .filter((p) => this.#spectators.has(p.peerId) && p.status === 'connected')
      .map((p) => ({ peerId: p.peerId, name: sanitizeName(p.name) || 'Friend' }));
  }

  /**
   * Sends a cheer to the rider `to` (a rider of this room, not the local one). Limited to one per
   * 5 s with bursts of 3 (receivers enforce the same per sender). Display only: it changes
   * nothing in anyone's ride.
   */
  sendCheer(to: string, kind: CheerKind): CheerSendResult {
    if (this.#left) return { ok: false, reason: 'closed' };
    if (!isCheerKind(kind)) return { ok: false, reason: 'invalid-kind' };
    if (!this.#riders.has(to) || this.#spectators.has(to)) {
      return { ok: false, reason: 'not-a-rider' };
    }
    if (!this.#connected(to)) return { ok: false, reason: 'not-connected' };
    const now = this.#now();
    if (!this.#cheerBucket.take(now)) {
      return { ok: false, reason: 'rate-limited', retryInMs: this.#cheerBucket.waitMs(now) };
    }
    if (!this.#transport.send(to, encodeCheer(kind, cheerId()))) {
      return { ok: false, reason: 'not-connected' };
    }
    return { ok: true };
  }

  /** Milliseconds until `sendCheer` may send again (0: now). */
  cheerWaitMs(): number {
    return this.#cheerBucket.waitMs(this.#now());
  }

  /** A cheer for the local rider arrived (duplicates and over-limit ones are dropped). */
  onCheer(listener: (cheer: IncomingCheer) => void): Unsubscribe {
    return this.#events.on('cheer', listener);
  }

  /** Called when riders, connections, names, problems or the signalling state change. */
  onChange(listener: () => void): Unsubscribe {
    return this.#events.on('change', listener);
  }

  /** The ride ended by itself (e.g. `no-relay`: no relay server reachable). Fired once. */
  onFailure(listener: (failure: TransportFailure) => void): Unsubscribe {
    return this.#events.on('failure', listener);
  }

  /**
   * Non-fatal trouble of the last minute, latest per code: `secret-mismatch` (someone with the
   * room code but another secret), `peer-unreachable` (no direct connection), `room-full`.
   */
  getProblems(): TransportProblem[] {
    const now = this.#now();
    return this.#problems.filter((p) => now - p.at < PROBLEM_KEEP_MS);
  }

  /** Diagnostic log lines from the transport (relay connections, peers, failures). */
  onLog(listener: (line: TransportLog) => void): Unsubscribe {
    return this.#events.on('log', listener);
  }

  /**
   * Called **synchronously** when a peer enters the room (or is first heard of), before any
   * message can be exchanged with it through this ride: self-hosted, the data channel needs
   * further signalling round-trips; relays, the transport announces the peer before it lets the
   * first message from or to it through. Either way this fires from the same event that creates
   * the transport's record of the peer.
   * Because a document request is only ever answered for the *current* document of a kind,
   * documents replaced or withdrawn inside this listener can never reach the newcomer. Use it
   * for anything that must change before a new peer is served (docs/p2p.md, "Peer-join
   * ordering"). Also followed by an `onChange` notification.
   */
  onPeerJoined(listener: (peer: PeerJoined) => void): Unsubscribe {
    return this.#events.on('peer-joined', listener);
  }

  // ---- Freilauf Rumble (docs/adr/0008-rumble-items.md) ---------------------------------------

  /**
   * Sends a Rumble attack to `to`. `payload` is read now and again for every re-send, so
   * re-sends carry fresh positions (same id: the target applies it once). The outcome arrives
   * once through `onAttackResult` (the target's verdict, or 'timeout'). Returns the attack id,
   * or null when `to` is not connected or the payload is null.
   */
  sendAttack(to: string, payload: () => AttackPayload | null): string | null {
    if (this.#left || !this.#connected(to)) return null;
    return this.#outbox.send(to, payload, this.#now());
  }

  /** What became of each attack this rider sent; exactly one event per attack. */
  onAttackResult(listener: (outcome: AttackOutcomeEvent) => void): Unsubscribe {
    return this.#events.on('attack-result', listener);
  }

  /**
   * Sets the handler for attacks aimed at this rider (one at a time; null removes it). Without
   * one, attacks are answered 'unavailable'. Before it is called, the attack is checked: meant
   * for this rider, from a rider of this room, not seen before (duplicates get the first answer
   * again, without calling the handler), not a replay, not too many from that sender.
   */
  setAttackHandler(handler: AttackHandler | null): void {
    this.#attackHandler = handler;
  }

  /**
   * Claims the hit of a mud puddle that `dropper` broadcasts and the local rider just rode
   * through. Delivered like an attack (re-sent until answered on the mesh, decided once); the
   * outcome arrives once through `onClaimResult` — 'granted' means this rider is the one the
   * puddle hits. Null when the dropper is not connected or the payload is null.
   */
  claimPuddle(dropper: string, payload: () => ClaimPayload | null): string | null {
    if (this.#left || !this.#connected(dropper)) return null;
    return this.#claimOutbox.send(dropper, payload, this.#now());
  }

  /** What became of each puddle claim this rider sent; exactly one event per claim. */
  onClaimResult(listener: (outcome: ClaimOutcomeEvent) => void): Unsubscribe {
    return this.#events.on('claim-result', listener);
  }

  /**
   * Sets the handler for claims on the local rider's puddles (null removes it; without one,
   * claims are answered 'gone'). Checked first like attacks: meant for this rider, from a rider
   * of this room, duplicates answered again without asking the handler, not a replay, at most
   * a few per sender.
   */
  setPuddleClaimHandler(handler: ClaimHandler | null): void {
    this.#claimHandler = handler;
  }

  // ---- shared documents (see docs/p2p.md, "Shared documents") ---------------------------------

  /**
   * Offers `text` (opaque, e.g. an encoded workout) to the group as the local rider's current
   * document of `kind` (`[a-z0-9-]`, ≤ 32 chars). Sharing the same kind again replaces it. At most
   * 16 KiB UTF-8 per document, 4 kinds and 32 KiB in total. `id` is the content hash.
   */
  shareDocument(kind: string, text: string): ShareResult {
    return this.#docs.share(kind, text);
  }

  /** Withdraws the local document of `kind`. Returns false if there was none. */
  unshareDocument(kind: string): boolean {
    return this.#docs.unshare(kind);
  }

  /** Documents the local rider currently shares. */
  getLocalDocuments(): LocalDocument[] {
    return this.#docs.getLocal();
  }

  /** Complete, hash-verified documents currently shared by the other riders. */
  getSharedDocuments(): SharedDocument[] {
    return this.#docs.getShared();
  }

  /** A remote document fully arrived (`available`) or is gone (`removed`). */
  onDocument(listener: (event: DocumentEvent) => void): Unsubscribe {
    return this.#docs.on('document', listener);
  }

  /**
   * Tells the others that document `id` of `kind` starts in `inMs` (0 .. 10 min) from now. The
   * remaining delay is re-sent a few times, so receivers need no synchronised clocks. Not
   * delivered to the local `onStart` listeners; use the returned `startsAt` (local clock).
   */
  announceStart(kind: string, id: string, inMs: number): StartResult {
    return this.#docs.announceStart(kind, id, inMs);
  }

  /** Another rider announced a start; fired once per announcement. */
  onStart(listener: (start: StartAnnouncement) => void): Unsubscribe {
    return this.#docs.on('start', listener);
  }

  /** Received start announcements (best estimate, refined by re-sends), until 10 s after. */
  getStartAnnouncements(): StartAnnouncement[] {
    return this.#docs.getStarts();
  }

  /** Leaves the room and closes all connections. Idempotent. */
  leave(): void {
    if (this.#left) return;
    this.#left = true;
    this.#timers.clearInterval(this.#interval);
    this.#docs.close();
    this.#outbox.clear();
    this.#attackHandler = null;
    this.#claimOutbox.clear();
    this.#claimHandler = null;
    for (const off of this.#unsubscribe) off();
    this.#transport.close();
    this.#riders.clear();
    this.#events.emit('change', undefined);
    this.#events.clear();
  }

  #connected(peerId: string): boolean {
    return this.#transport.getPeers().some((p) => p.peerId === peerId && p.status === 'connected');
  }

  #onRole(peerId: string): void {
    if (this.#spectators.has(peerId)) return;
    this.#spectators.add(peerId);
    this.#riders.remove(peerId);
    this.#events.emit('change', undefined);
  }

  #onCheer(peerId: string, kind: CheerKind, id: string): void {
    // Only riders are cheered; a spectator has nobody to show it to.
    if (this.role === 'spectator' || !this.#connected(peerId)) return;
    const now = this.#now();
    if (!this.#cheerInbox.accept(peerId, id, now)) return;
    this.#events.emit('cheer', {
      from: peerId,
      fromName: this.#peerName(peerId),
      kind,
      fromSpectator: this.#spectators.has(peerId),
      at: now,
    });
  }

  #onAttack(peerId: string, msg: AttackMessage): void {
    const now = this.#now();
    const member = this.#riders.has(peerId) && this.#connected(peerId);
    const decision = this.#inbox.check(peerId, msg, this.localPeerId, member, now);
    let result: AttackVerdict;
    if (decision.action === 'repeat') result = decision.result;
    else if (decision.action === 'refuse') {
      result = 'refused';
      this.#inbox.record(peerId, msg.id, result, now, false);
      this.#events.emit('log', {
        level: 'warn',
        message: `rumble attack refused: ${decision.reason}`,
        data: { kind: msg.kind },
      });
    } else {
      const attack: IncomingAttack = {
        id: msg.id,
        from: peerId,
        fromName: this.#peerName(peerId),
        kind: msg.kind,
        gapM: msg.gapM,
        raceM: msg.raceM,
        ...(msg.routeId !== undefined ? { routeId: msg.routeId } : {}),
      };
      try {
        result = this.#attackHandler ? this.#attackHandler(attack) : 'unavailable';
      } catch {
        result = 'refused'; // a broken handler must not break the ride (or retry forever)
      }
      this.#inbox.record(peerId, msg.id, result, now, true);
    }
    this.#transport.send(peerId, encodeAck(msg.id, result));
  }

  #onClaim(peerId: string, msg: ClaimMessage): void {
    const now = this.#now();
    const member = this.#riders.has(peerId) && this.#connected(peerId);
    const decision = this.#claimInbox.check(peerId, msg, this.localPeerId, member, now);
    let result: ClaimVerdict;
    if (decision.action === 'repeat') result = decision.result;
    else if (decision.action === 'refuse') {
      result = 'refused';
      this.#claimInbox.record(peerId, msg.id, result, now, false);
      this.#events.emit('log', {
        level: 'warn',
        message: `puddle claim refused: ${decision.reason}`,
      });
    } else {
      const claim: IncomingClaim = {
        id: msg.id,
        from: peerId,
        fromName: this.#peerName(peerId),
        puddle: msg.puddle,
        raceM: msg.raceM,
        ...(msg.routeId !== undefined ? { routeId: msg.routeId } : {}),
      };
      try {
        result = this.#claimHandler ? this.#claimHandler(claim) : 'gone';
      } catch {
        result = 'refused';
      }
      this.#claimInbox.record(peerId, msg.id, result, now, true);
    }
    this.#transport.send(peerId, encodeClaimAck(msg.id, result));
  }

  #peerName(peerId: string): string {
    const fromMesh = this.#transport.getPeers().find((p) => p.peerId === peerId)?.name;
    const fromState = this.#riders.getRiders(this.#now(), 0).find((r) => r.peerId === peerId)?.name;
    return sanitizeName(fromMesh || fromState || '') || 'Rider';
  }

  #localDistance(now: number): number {
    if (!this.#local) return 0;
    const { state, at } = this.#local;
    return extrapolateDistance(state.distanceM, state.speedMps, now - at);
  }

  /** The local rider's place on their route at `now` (extrapolated like the distance). */
  #localRoute(now: number): LocalRoutePlacement | null {
    const local = this.#local;
    const route = local?.state.route;
    if (!local || !route || !local.shape) return null;
    return {
      ...route,
      m: route.m + (this.#localDistance(now) - local.state.distanceM),
      ...local.shape,
    };
  }

  #message(): string | null {
    if (!this.#local) return null;
    const now = this.#now();
    const distanceM = this.#localDistance(now);
    const route = this.#local.state.route;
    const shape = this.#local.shape;
    return encodeStateMessage({
      ...this.#local.state,
      distanceM,
      // Extrapolated with the distance, kept on the route (wrapped on a loop).
      ...(route
        ? {
            route: {
              id: route.id,
              m: routeAhead(route.m + distanceM - this.#local.state.distanceM, shape),
            },
          }
        : {}),
      name: this.name,
      sentAt: now,
    });
  }

  #broadcast(): void {
    if (this.role === 'spectator') {
      const now = this.#now();
      if (now - this.#roleSentAt >= ROLE_RESEND_MS) {
        this.#roleSentAt = now;
        this.#transport.broadcast(encodeRole());
      }
      return;
    }
    const msg = this.#message();
    if (msg) this.#transport.broadcast(msg);
    this.#outbox.pump(this.#now());
    this.#claimOutbox.pump(this.#now());
  }

  #sendTo(peerId: string): void {
    const msg = this.#message();
    if (msg) this.#transport.send(peerId, msg);
  }
}
