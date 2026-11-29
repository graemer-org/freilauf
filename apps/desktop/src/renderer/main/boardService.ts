/**
 * The public "Riding now" board in the app (ADR 0016, docs/companion.md "Riding now"):
 *
 * - while riding with "Show my rides anonymously on the public board" on, a `RideBroadcaster`
 *   (a fresh key per ride) publishes a heartbeat a minute to the public Nostr relays, and an
 *   "ended" event when the ride ends or the switch goes off;
 * - with the start screen's board switched on, a `RidingBoard` lists who is riding now;
 * - anonymous cheers addressed to the ride go to the companion service's cheer feed.
 *
 * It only reads the live state; nothing here reaches the ride controller, the recording or the
 * trainer (boardService.test.ts checks it with a real RideController). No relay is contacted
 * unless one of the two switches is on.
 */
import {
  DEFAULT_RELAY_URLS,
  type CheerKind,
  type CheerSendResult,
  type PresenceRideMode,
  type Timers,
} from '@freilauf/p2p';
import {
  NostrPool,
  RideBroadcaster,
  RidingBoard,
  type BoardPool,
  type BoardStats,
} from '@freilauf/p2p/board';
import type { LiveState } from '../../shared/contract';
import {
  BoardStore,
  boardPreview,
  boardRows,
  GainTracker,
  type BoardPrefs,
  type BoardRow,
} from '../core/board';
import type { ScopedLog } from '../core/logger';
import type { KeyValueStorage } from '../core/workoutLibrary';

export interface BoardView {
  prefs: BoardPrefs;
  /** The relays as far as the board needs them: off (no switch on), connecting, ready. */
  status: 'off' | 'connecting' | 'ready';
  /** Riders on the board now (null: not viewing). */
  count: number | null;
  rows: BoardRow[];
  /** This ride on the board: off, waiting for a ride, or published (with how many heartbeats). */
  sharing: { state: 'off' | 'waiting' | 'live'; heartbeats: number };
  /** The content exactly as it would be sent now (JSON), for the settings preview. */
  preview: string;
  /** The ride's route has a start that "Show my area" can use (an imported GPX route). */
  locationAvailable: boolean;
}

export interface BoardContext {
  live: LiveState | null;
  mode: PresenceRideMode;
  /** The selected route's start when it is an imported route with coordinates, else null. */
  routeStart: { lat: number; lon: number } | null;
  /** Relays from Settings → Group (empty: the built-in ones). */
  relayUrls: readonly string[];
}

export interface BoardDeps {
  storage: KeyValueStorage | null;
  /** Opens the relay connections (tests pass an in-memory pool). */
  createPool?: (urls: readonly string[]) => BoardPool;
  now?: () => number;
  timers?: Timers;
  log?: ScopedLog;
  onChange: (view: BoardView) => void;
  /** An anonymous cheer arrived for the current ride (checked and rate-limited already). */
  onPublicCheer?: (kind: CheerKind) => void;
}

/** The pool stays open this long after nothing needs it (so "ended" gets out). */
const LINGER_MS = 3_000;

export class BoardService {
  readonly #deps: BoardDeps;
  readonly #store: BoardStore;
  readonly #now: () => number;
  readonly #gain = new GainTracker();
  #view: BoardView;
  #viewKey = '';
  #ctx: BoardContext | null = null;
  #pool: BoardPool | null = null;
  #poolKey = '';
  #poolOff: (() => void) | null = null;
  #idleSince: number | null = null;
  #ride: RideBroadcaster | null = null;
  #board: RidingBoard | null = null;
  #boardOff: (() => void) | null = null;
  /** Ride keys muted on this computer (this session). */
  #muted = new Set<string>();
  #wasRiding = false;
  #disposed = false;

  constructor(deps: BoardDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#store = new BoardStore(deps.storage);
    this.#view = this.#compute();
  }

  get view(): BoardView {
    return this.#view;
  }

  /** The ride key on the board right now (tests and the e2e check what was sent). */
  get ridePubkey(): string | null {
    return this.#ride?.pubkey ?? null;
  }

  setPrefs(patch: Partial<BoardPrefs>): void {
    this.#store.set(patch);
    this.#deps.log?.info('board settings', {
      share: this.#store.prefs.share,
      location: this.#store.prefs.location,
      pseudonym: this.#store.prefs.pseudonym !== '',
      cheers: this.#store.prefs.publicCheers,
      view: this.#store.prefs.view,
    });
    if (this.#ctx) this.update(this.#ctx);
    else this.#refresh();
  }

  /** A new ride started: the climbing count starts over (and a new key is used). */
  rideStarted(): void {
    this.#gain.reset();
    this.#endRide();
  }

  update(ctx: BoardContext): void {
    if (this.#disposed) return;
    this.#ctx = ctx;
    const prefs = this.#store.prefs;
    const state = ctx.live?.ride.state ?? 'idle';
    const riding = state !== 'idle';
    if (riding) this.#gain.update(ctx.live);
    if (!riding && this.#wasRiding) this.#endRide();
    this.#wasRiding = riding;

    const wantRide = prefs.share && riding;
    const wantBoard = prefs.view;
    if (wantRide || wantBoard) this.#ensurePool(ctx.relayUrls);

    if (!wantRide && this.#ride) this.#endRide();
    if (wantRide && this.#pool) {
      if (!this.#ride) {
        this.#ride = new RideBroadcaster({
          pool: this.#pool,
          publicCheers: prefs.publicCheers,
          now: this.#now,
          ...(this.#deps.timers ? { timers: this.#deps.timers } : {}),
        });
        this.#ride.onCheer((c) => this.#deps.onPublicCheer?.(c.kind));
        this.#ride.onSent(() => this.#refresh());
        this.#deps.log?.info('on the public board', { cheers: prefs.publicCheers });
      }
      this.#ride.setPublicCheers(prefs.publicCheers);
      const stats = this.#stats(ctx);
      if (stats) this.#ride.update(stats);
    }

    if (wantBoard && this.#pool && !this.#board) {
      const board = new RidingBoard({
        pool: this.#pool,
        muted: this.#muted,
        now: this.#now,
        ...(this.#deps.timers ? { timers: this.#deps.timers } : {}),
      });
      this.#board = board;
      this.#boardOff = board.onChange(() => this.#refresh());
    }
    if (!wantBoard) this.#closeBoard();

    // Nothing needs the relays any more: close them a moment later.
    if (!wantRide && !wantBoard && this.#pool) {
      this.#idleSince ??= this.#now();
      if (this.#now() - this.#idleSince >= LINGER_MS) this.#closePool();
    } else this.#idleSince = null;
    this.#refresh();
  }

  cheer(id: string, kind: CheerKind): CheerSendResult {
    const r = this.#board?.cheer(id, kind) ?? { ok: false as const, reason: 'closed' as const };
    this.#refresh();
    return r;
  }

  mute(id: string): void {
    this.#muted.add(id);
    this.#board?.mute(id);
    this.#refresh();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#ride) {
      // Best effort: the "ended" event, then close.
      const ride = this.#ride;
      const pool = this.#pool;
      this.#ride = null;
      void ride.end().finally(() => pool?.close());
      this.#pool = null;
    }
    this.#closeBoard();
    this.#closePool();
  }

  // ───────────── internals ─────────────

  #stats(ctx: BoardContext): BoardStats | null {
    const ride = ctx.live?.ride;
    if (!ride) return null;
    const prefs = this.#store.prefs;
    return {
      elapsedS: ride.elapsedS,
      distanceM: ride.distanceM,
      gainM: this.#gain.gainM,
      mode: ctx.mode,
      name: prefs.pseudonym,
      start: prefs.location ? ctx.routeStart : null,
    };
  }

  #ensurePool(urls: readonly string[]): void {
    const list = urls.length > 0 ? [...urls] : [...DEFAULT_RELAY_URLS];
    const key = list.join(' ');
    if (this.#pool && this.#poolKey === key) return;
    if (this.#pool) {
      this.#endRide();
      this.#closeBoard();
      this.#closePool();
    }
    this.#poolKey = key;
    const create =
      this.#deps.createPool ??
      ((u: readonly string[]) =>
        new NostrPool({ urls: u, ...(this.#deps.timers ? { timers: this.#deps.timers } : {}) }));
    const pool = create(list);
    this.#pool = pool;
    this.#deps.log?.info('connecting to the public relays for the board', { relays: list.length });
    this.#poolOff = pool.on?.('state', () => this.#refresh()) ?? null;
  }

  #endRide(): void {
    const ride = this.#ride;
    if (!ride) return;
    this.#ride = null;
    this.#deps.log?.info('off the public board', { heartbeats: ride.sent });
    void ride.end();
  }

  #closeBoard(): void {
    this.#boardOff?.();
    this.#boardOff = null;
    this.#board?.close();
    this.#board = null;
  }

  #closePool(): void {
    this.#poolOff?.();
    this.#poolOff = null;
    this.#pool?.close();
    this.#pool = null;
    this.#poolKey = '';
    this.#idleSince = null;
  }

  #compute(): BoardView {
    const prefs = this.#store.prefs;
    const ctx = this.#ctx;
    const riding = (ctx?.live?.ride.state ?? 'idle') !== 'idle';
    const stats = ctx && riding ? this.#stats(ctx) : null;
    const pool = this.#pool;
    const board = this.#board;
    const entries = board ? board.entries() : [];
    return {
      prefs,
      status: !pool ? 'off' : pool.openCount > 0 ? 'ready' : 'connecting',
      count: board ? entries.length : null,
      rows: boardRows(entries),
      sharing: {
        state: !prefs.share ? 'off' : this.#ride && this.#ride.sent > 0 ? 'live' : 'waiting',
        heartbeats: this.#ride?.sent ?? 0,
      },
      preview: JSON.stringify(boardPreview(prefs, stats, ctx?.routeStart ?? null)),
      locationAvailable: (ctx?.routeStart ?? null) !== null,
    };
  }

  #refresh(): void {
    if (this.#disposed) return;
    const next = this.#compute();
    // Elapsed times tick every second; compare without them changing the key 4× a second.
    const key = JSON.stringify(next);
    if (key === this.#viewKey) return;
    this.#viewKey = key;
    this.#view = next;
    this.#deps.onChange(next);
  }
}
