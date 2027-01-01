/**
 * Scenery along routes in the app (docs/routes.md, docs/adr/0011-osm-scenery.md and 0019):
 * importing it in the background when the rider asks for it, keeping it next to the route
 * (FreilaufApi.scenery), and handing the selected route's model to the ride scenes.
 *
 * An import is a job: route + layer (packages/routes sceneryLayers.ts) + list of chunks, and the
 * layers to load after that one. The surroundings come first and can be ridden with before the
 * details (trees, sights, street furniture) are there. Jobs
 * wait in a persisted queue and one request is in flight at a time across all of them. A busy or
 * unreachable server only makes the job wait, longer each time, for as long as the app is open;
 * every answer is stored, so after a restart (or a pause) an import goes on where it stopped.
 * The route can be ridden with whatever has arrived. Nothing is fetched, parsed or built while a
 * ride is on: the ride scenes and Bluetooth have the thread to themselves.
 */
import {
  CancelledError,
  cancellableSleep,
  CancelSource,
  ChunkList,
  type Collector,
  decodePart,
  decodeScenery,
  DEFAULT_SCENERY_FEATURES,
  encodePart,
  isSceneryLayerId,
  judgeAnswer,
  OVERPASS_TIMEOUT_S,
  type RouteTrack,
  SCENERY_LAYER_ORDER,
  SCENERY_LAYERS,
  type SceneryFeatures,
  type SceneryLayerId,
  type SceneryModel,
  type ScenerySummary,
  serverHost,
  ServerPool,
  type ServerPoolOptions,
  slotWaitS,
  summarizeScenery,
  untilCancelled,
  utf8ByteLength,
} from '@freilauf/routes';
import type { FreilaufApi } from '../../shared/contract';
import type { ScopedLog } from './logger';
import type { KeyValueStorage } from './workoutLibrary';

export const SCENERY_JOBS_KEY = 'freilauf.sceneryJobs.v1';

/** An import on its way, as the route library shows it. */
export interface SceneryJobStatus {
  phase:
    /** Another import comes first. */
    | 'queued'
    | 'loading'
    /** The servers are busy or unreachable; asks again at `retryAt`. */
    | 'waiting'
    /** Resting while a ride is on. */
    | 'held'
    | 'paused'
    /** Stopped by an error that waiting does not cure. */
    | 'failed';
  /** Sections stored and in all (0: not known yet). */
  done: number;
  total: number;
  /** When the next try is due (ms since 1970), while waiting. */
  retryAt: number | null;
  /** The server being asked, when it is not the first choice. */
  server: string | null;
  /** Why it waits or stopped. */
  reason: string | null;
}

/** What the route library shows for one route. */
export interface SceneryStatus {
  /** What is on this device (complete or not); `rev` changes whenever it is replaced. */
  stored: { bytes: number; summary: ScenerySummary | null; rev: number } | null;
  job: SceneryJobStatus | null;
}

export const NO_SCENERY: SceneryStatus = { stored: null, job: null };

/** Queue pacing (tests make it fast). */
export interface SceneryQueueTuning extends ServerPoolOptions {
  /** Pause after each request (ms), at least; longer after slow ones. */
  pauseMs?: number;
}

export interface SceneryServiceDeps {
  api: FreilaufApi['scenery'];
  log: ScopedLog;
  /** Where the queue is kept; null = memory only. */
  storage: KeyValueStorage | null;
  /** The route of a restored job, or null when it is gone. */
  track(routeId: string): RouteTrack | null;
  /** Makes the route of a restored job available to `track` (built-in ones are loaded on demand). */
  prepareTrack?(routeId: string): Promise<unknown>;
  /** The map servers to ask, first choice first (overpassServers of the settings). */
  servers(): readonly string[];
  /** Status of every route with something to show changed. */
  onStatus(statuses: Record<string, SceneryStatus>): void;
  /** An import finished (or failed): a short message for the rider. */
  onNotice(kind: 'info' | 'error', message: string): void;
  tuning?: SceneryQueueTuning;
  now?: () => number;
}

interface Job {
  routeId: string;
  layer: SceneryLayerId;
  /** Loaded after `layer`, in this order. */
  then: SceneryLayerId[];
  /** Sections of the layers this job has finished. */
  before: number;
  /** Null: as in the parts already stored, else the default. */
  features: SceneryFeatures | null;
  state: 'active' | 'paused' | 'failed';
  reason: string | null;
}

/** The job being worked on, with its answers so far collected in memory. */
interface OpenJob {
  job: Job;
  track: RouteTrack;
  features: SceneryFeatures;
  list: ChunkList;
  collector: Collector;
  /** A complete older import stays in use until this one is complete too. */
  keepOld: boolean;
  /** Sections of the layers still to come. */
  after: number;
  /** Answers collected but not built into the stored scenery yet. */
  dirty: boolean;
  builtAt: number;
  buildMs: number;
}

/** Models kept decoded in memory (the selected route's, and a few recent). */
const CACHE_SIZE = 3;
/** Slower builds than this are not repeated after every section, but at most this often (ms). */
const QUICK_BUILD_MS = 40;
const BUILD_EVERY_MS = 30_000;
const LOCK = 'freilauf-map-server';

/** One request at a time across browser tabs too (the desktop app has one window doing this). */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  return locks ? (locks.request(LOCK, fn) as Promise<T>) : fn();
}

function readJobs(storage: KeyValueStorage | null): Job[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(SCENERY_JOBS_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return (raw as Partial<Job>[]).flatMap((j) =>
      j && typeof j.routeId === 'string' && isSceneryLayerId(j.layer)
        ? [
            {
              routeId: j.routeId,
              layer: j.layer,
              // A queue from before there were details: they come after the surroundings.
              then: Array.isArray(j.then)
                ? j.then.filter(isSceneryLayerId)
                : SCENERY_LAYER_ORDER.slice(SCENERY_LAYER_ORDER.indexOf(j.layer) + 1),
              before: typeof j.before === 'number' && j.before > 0 ? Math.floor(j.before) : 0,
              features: j.features
                ? {
                    junctions: j.features.junctions !== false,
                    townSigns: j.features.townSigns !== false,
                  }
                : null,
              state: j.state === 'paused' || j.state === 'failed' ? j.state : 'active',
              reason: typeof j.reason === 'string' ? j.reason : null,
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}

let requestCounter = 0;

export class SceneryService {
  readonly #deps: SceneryServiceDeps;
  readonly #now: () => number;
  #statuses: Record<string, SceneryStatus> = {};
  readonly #cache = new Map<string, SceneryModel>();
  #jobs: Job[] = [];
  #open: OpenJob | null = null;
  #pool: ServerPool;
  #servers: readonly string[] = [];
  /** No request before this (pause between two). */
  #notBefore = 0;
  #held = false;
  #ready = false;
  #disposed = false;
  #running = false;
  /** Ends whatever the loop is doing right now (a request, a wait). */
  #step = new CancelSource();
  #rev = 0;
  /** Routes whose surroundings were announced; their details follow without a word. */
  readonly #announced = new Set<string>();

  constructor(deps: SceneryServiceDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#pool = new ServerPool(1, deps.tuning);
  }

  get statuses(): Readonly<Record<string, SceneryStatus>> {
    return this.#statuses;
  }

  status(routeId: string): SceneryStatus {
    return this.#statuses[routeId] ?? NO_SCENERY;
  }

  #set(routeId: string, patch: Partial<SceneryStatus>): void {
    const next = { ...this.#statuses };
    const status = { ...this.status(routeId), ...patch };
    if (status.stored || status.job) next[routeId] = status;
    else delete next[routeId];
    this.#statuses = next;
    this.#deps.onStatus(next);
  }

  #setJob(job: Job, patch: Partial<SceneryJobStatus>): void {
    if (!this.#jobs.includes(job)) return;
    const before = this.status(job.routeId).job;
    this.#set(job.routeId, {
      job: {
        done: before?.done ?? 0,
        total: before?.total ?? 0,
        phase: 'queued',
        retryAt: null,
        server: null,
        reason: null,
        ...patch,
      },
    });
  }

  /** Status of jobs the loop is not working on. */
  #showIdle(): void {
    for (const job of this.#jobs) {
      if (job.state !== 'active') this.#setJob(job, { phase: job.state, reason: job.reason });
      else if (this.#held) this.#setJob(job, { phase: 'held' });
      else if (this.#open?.job !== job) this.#setJob(job, { phase: 'queued' });
    }
  }

  #saveJobs(): void {
    try {
      this.#deps.storage?.setItem(SCENERY_JOBS_KEY, JSON.stringify(this.#jobs));
    } catch (e) {
      this.#deps.log.warn('could not store the import queue', { error: String(e) });
    }
  }

  /** Reads which routes have stored scenery and goes on with unfinished imports (on start). */
  async init(): Promise<void> {
    try {
      for (const f of await this.#deps.api.list()) {
        if (!this.status(f.routeId).stored)
          this.#set(f.routeId, { stored: { bytes: f.bytes, summary: null, rev: ++this.#rev } });
      }
    } catch (e) {
      this.#deps.log.warn('could not list stored scenery', { error: String(e) });
    }
    const queued = readJobs(this.#deps.storage);
    for (const j of queued) {
      await this.#deps
        .prepareTrack?.(j.routeId)
        .catch((e: unknown) =>
          this.#deps.log.warn('route of an import not loaded', { error: String(e) }),
        );
    }
    const restored = queued.filter(
      (j) => this.#deps.track(j.routeId) && !this.#jobs.some((x) => x.routeId === j.routeId),
    );
    this.#jobs = [...restored, ...this.#jobs];
    if (restored.length > 0) this.#deps.log.info('imports resumed', { jobs: restored.length });
    this.#ready = true;
    this.#showIdle();
    this.#kick();
  }

  /** The stored model of a route (decoded, cached), or null. */
  async model(routeId: string): Promise<SceneryModel | null> {
    const cached = this.#cache.get(routeId);
    if (cached) return cached;
    if (!this.status(routeId).stored) return null;
    let text: string | null = null;
    try {
      text = await this.#deps.api.load(routeId);
    } catch (e) {
      this.#deps.log.warn('could not load scenery', { routeId, error: String(e) });
    }
    if (!text) return null;
    // An import may have stored something newer in the meantime.
    const newer = this.#cache.get(routeId);
    if (newer) return newer;
    const d = decodeScenery(text);
    if (!d.ok || d.model.routeId !== routeId) {
      this.#deps.log.warn('stored scenery unreadable', {
        routeId,
        error: d.ok ? 'other route' : d.error,
      });
      return null;
    }
    this.#remember(d.model);
    const stored = this.status(routeId).stored;
    if (stored) {
      const bytes = utf8ByteLength(text);
      const summary = summarizeScenery(d.model, bytes);
      this.#set(routeId, { stored: { ...stored, bytes, summary } });
    }
    return d.model;
  }

  #remember(m: SceneryModel): void {
    this.#cache.delete(m.routeId);
    this.#cache.set(m.routeId, m);
    while (this.#cache.size > CACHE_SIZE) {
      const oldest = this.#cache.keys().next().value;
      if (oldest === undefined) break;
      this.#cache.delete(oldest);
    }
  }

  // ───────────── the queue, as the rider sees it ─────────────

  /**
   * Imports a route's scenery in the background: a new job at the end of the queue, or the
   * route's paused or failed one again. Sections stored by an earlier attempt are not asked for
   * again. Without `features`: as in that attempt, else everything. `layers`: only those, for a
   * route whose surroundings were loaded without them.
   */
  load(
    track: RouteTrack,
    features: SceneryFeatures | null = null,
    layers: readonly SceneryLayerId[] = SCENERY_LAYER_ORDER,
  ): void {
    const known = this.#jobs.find((j) => j.routeId === track.id);
    if (known) {
      this.resume(track.id);
      return;
    }
    const [layer, ...then] = SCENERY_LAYER_ORDER.filter((l) => layers.includes(l));
    if (!layer) return;
    this.#jobs.push({
      routeId: track.id,
      layer,
      then,
      before: 0,
      features,
      state: 'active',
      reason: null,
    });
    this.#deps.log.info('import queued', {
      routeId: track.id,
      distanceKm: Math.round(track.totalDistanceM / 1000),
      queue: this.#jobs.length,
    });
    this.#saveJobs();
    this.#showIdle();
    this.#kick();
  }

  pause(routeId: string): void {
    const job = this.#jobs.find((j) => j.routeId === routeId);
    if (!job || job.state !== 'active') return;
    job.state = 'paused';
    job.reason = null;
    this.#saveJobs();
    this.#leave(job);
    this.#showIdle();
  }

  /** Goes on with a paused or failed import, asking again at once. */
  resume(routeId: string): void {
    const job = this.#jobs.find((j) => j.routeId === routeId);
    if (!job || job.state === 'active') return;
    job.state = 'active';
    job.reason = null;
    this.#pool.reset();
    this.#saveJobs();
    this.#showIdle();
    this.#kick();
  }

  /** Takes an import off the queue. What has arrived stays in use; the rest can come later. */
  cancel(routeId: string): void {
    const job = this.#jobs.find((j) => j.routeId === routeId);
    if (!job) return;
    // Parts of an import that was to replace a complete one are of no use any more.
    const replacing = this.#open?.job === job && this.#open.keepOld;
    this.#announced.delete(routeId);
    this.#drop(job);
    if (replacing || !this.status(routeId).stored) void this.#removeParts(routeId);
    this.#deps.log.info('import cancelled', { routeId });
  }

  /** Deletes a route's stored scenery (and its import). */
  async remove(routeId: string): Promise<void> {
    this.cancel(routeId);
    this.#cache.delete(routeId);
    try {
      await this.#deps.api.remove(routeId);
    } catch (e) {
      this.#deps.log.warn('could not remove scenery', { routeId, error: String(e) });
    }
    await this.#removeParts(routeId);
    this.#set(routeId, { stored: null });
    this.#deps.log.info('scenery removed', { routeId });
  }

  /** While a ride is on, imports rest: nothing is requested, parsed or built. */
  setHeld(held: boolean): void {
    if (held === this.#held) return;
    this.#held = held;
    if (held) this.#step.cancel();
    this.#showIdle();
    this.#kick();
  }

  /** The map servers in the settings changed: ask the new ones now. */
  serversChanged(): void {
    if (this.#deps.servers().join() !== this.#servers.join()) this.#step.cancel();
  }

  dispose(): void {
    this.#disposed = true;
    this.#step.cancel();
  }

  // ───────────── working through it ─────────────

  #leave(job: Job): void {
    if (this.#open?.job !== job) return;
    this.#open = null;
    this.#step.cancel();
  }

  #drop(job: Job): void {
    this.#leave(job);
    this.#jobs = this.#jobs.filter((j) => j !== job);
    this.#saveJobs();
    this.#set(job.routeId, { job: null });
  }

  #fail(job: Job, reason: string): void {
    job.state = 'failed';
    job.reason = reason;
    this.#open = null;
    this.#pool.reset(); // the next import is another query
    this.#saveJobs();
    this.#showIdle();
    const name = this.#deps.track(job.routeId)?.name ?? '';
    this.#deps.log.warn('import failed', { routeId: job.routeId, reason });
    this.#deps.onNotice('error', `Surroundings of “${name}” stopped loading: ${reason}`);
  }

  async #removeParts(routeId: string): Promise<void> {
    try {
      await this.#deps.api.removeParts(routeId);
    } catch (e) {
      this.#deps.log.warn('could not remove stored sections', { routeId, error: String(e) });
    }
  }

  #kick(): void {
    if (this.#running || !this.#ready) return;
    this.#running = true;
    void this.#run().finally(() => (this.#running = false));
  }

  async #run(): Promise<void> {
    for (;;) {
      if (this.#disposed || this.#held) return;
      const job = this.#jobs.find((j) => j.state === 'active');
      if (!job) return;
      this.#step = new CancelSource();
      try {
        await this.#work(job);
      } catch (e) {
        // Interrupted (pause, cancel, ride, new servers): look again what is to be done.
        if (e instanceof CancelledError || this.#step.cancelled) continue;
        this.#fail(job, `the surroundings could not be built (${String(e)}).`);
      }
    }
  }

  /** One step of a job: open it, wait, ask for a section, or finish it. */
  async #work(job: Job): Promise<void> {
    const signal = this.#step.signal;
    const track = this.#deps.track(job.routeId);
    if (!track) return this.#drop(job); // deleted
    if (this.#open?.job !== job) this.#open = await this.#openJob(job, track);
    if (signal.cancelled) return;
    const open = this.#open;
    const { list } = open;
    const at = {
      done: job.before + list.done.length,
      total: job.before + list.total + open.after,
    };
    const item = list.next();
    if (!item) return this.#finish(open);

    const servers = this.#deps.servers();
    if (servers.join() !== this.#servers.join()) {
      this.#servers = servers;
      this.#pool = new ServerPool(servers.length, this.#deps.tuning);
    }
    const next = this.#pool.next(this.#now());
    if (!next) return this.#fail(job, job.reason ?? 'the map server did not accept the query.');
    const server = next.server > 0 ? serverHost(servers[next.server]!) : null;
    if (next.waitMs > 0) {
      // Time to spare: put to use what has arrived.
      if (open.dirty) await this.#build(open);
      if (signal.cancelled) return;
      const retryAt = this.#now() + next.waitMs;
      this.#setJob(job, { ...at, phase: 'waiting', retryAt, reason: job.reason });
      await cancellableSleep(next.waitMs, signal);
      return;
    }
    this.#setJob(job, { ...at, phase: 'loading', server });
    const rest = this.#notBefore - this.#now();
    if (rest > 0) return cancellableSleep(rest, signal);

    const api = this.#deps.api;
    const requestId = `osm-${this.#now().toString(36)}-${++requestCounter}`;
    const off = signal.onCancel(() => api.cancelOverpass(requestId));
    const started = this.#now();
    let verdict: ReturnType<typeof judgeAnswer>;
    try {
      const reply = await exclusive(() =>
        untilCancelled(api.overpass(requestId, item.query, next.server), signal),
      );
      if (signal.cancelled) return;
      verdict = judgeAnswer(reply);
      if (verdict.kind === 'busy' && verdict.limited && verdict.retryAfterS === null) {
        const page = await untilCancelled(
          api.overpassStatus(requestId, next.server).catch(() => ''),
          signal,
        );
        verdict = { ...verdict, retryAfterS: slotWaitS(page) };
      }
    } catch (e) {
      if (signal.cancelled || e instanceof CancelledError) return;
      const reason = e instanceof Error ? e.message : String(e);
      verdict = { kind: 'busy', reason, limited: false, retryAfterS: null };
      this.#deps.log.info('map server not reached', { server: next.server, reason });
    } finally {
      off();
      const took = this.#now() - started;
      this.#notBefore =
        this.#now() + Math.max(this.#deps.tuning?.pauseMs ?? 1_000, Math.min(10_000, took / 2));
    }

    // A section too short to split that is still too much: an overloaded server, not our query.
    if (verdict.kind === 'heavy') {
      if (list.split(item.key)) {
        this.#deps.log.info('section split', { routeId: job.routeId, sections: list.total });
        return;
      }
      verdict = {
        kind: 'busy',
        reason: `no answer within ${OVERPASS_TIMEOUT_S} s`,
        limited: false,
        retryAfterS: null,
      };
    }
    if (verdict.kind === 'busy') {
      this.#pool.busy(next.server, this.#now(), verdict.retryAfterS);
      job.reason = verdict.reason;
      return;
    }
    const host = serverHost(servers[next.server]!);
    if (verdict.kind === 'refused') {
      this.#pool.refuse(next.server);
      job.reason = `${host} ${verdict.reason}.`;
      this.#deps.log.warn('map server refused', { host, reason: verdict.reason });
      return;
    }
    this.#pool.ok(next.server);
    job.reason = null;
    const { elements } = verdict;
    const part = {
      routeId: job.routeId,
      key: item.key,
      fetchedAt: this.#now(),
      bbox: item.chunk.bbox,
      features: open.features,
      elements,
    };
    list.finish(item.key);
    open.collector.add(elements, item.chunk.bbox);
    open.dirty = true;
    try {
      await api.savePart(job.routeId, item.key, encodePart(part));
    } catch (e) {
      // Still collected in memory; only a restart would ask for this section again.
      this.#deps.log.warn('section could not be stored', { error: String(e) });
    }
    if (signal.cancelled || !list.next()) return;
    if (open.buildMs <= QUICK_BUILD_MS || this.#now() - open.builtAt >= BUILD_EVERY_MS)
      await this.#build(open);
  }

  /** Lists the sections of a job and collects those already stored. */
  async #openJob(job: Job, track: RouteTrack): Promise<OpenJob> {
    const { api } = this.#deps;
    const signal = this.#step.signal;
    this.#setJob(job, { phase: 'loading' });
    const stored = await this.model(job.routeId);
    const parts = await api.listParts(job.routeId).catch(() => []);
    const read = async (key: string) =>
      decodePart(await api.loadPart(job.routeId, key).catch(() => null));
    job.features ??= (parts[0] && (await read(parts[0].key))?.features) ?? DEFAULT_SCENERY_FEATURES;
    const { features } = job;
    const layer = SCENERY_LAYERS[job.layer];
    const list = new ChunkList(track, layer, features, parts, this.#now());
    const collector = layer.collect(track, features, stored);
    for (const item of list.done) {
      const part = await read(item.key);
      if (signal.cancelled) throw new CancelledError();
      if (part) collector.add(part.elements, part.bbox);
      else list.reopen(item.key);
    }
    this.#saveJobs();
    return {
      job,
      track,
      features,
      list,
      collector,
      // Details are added when they are all there, and never take the place of the surroundings.
      keepOld: job.layer !== 'surroundings' || (stored !== null && stored.missing.length === 0),
      after: job.then.reduce((n, l) => n + SCENERY_LAYERS[l].plan(track).chunks.length, 0),
      dirty: false,
      builtAt: 0,
      buildMs: 0,
    };
  }

  /** Builds and stores the scenery from what has arrived, so the route can be ridden with it. */
  async #build(open: OpenJob, complete = false): Promise<ScenerySummary | null> {
    if (open.keepOld && !complete) return null;
    const { routeId } = open.job;
    const t0 = performance.now();
    const { model, text } = open.collector.build(this.#now());
    open.buildMs = performance.now() - t0;
    open.builtAt = this.#now();
    open.dirty = false;
    await this.#deps.api.save(routeId, text);
    if (!this.#jobs.includes(open.job)) return null; // removed meanwhile
    this.#remember(model);
    const bytes = utf8ByteLength(text);
    const summary = summarizeScenery(model, bytes);
    this.#set(routeId, { stored: { bytes, summary, rev: ++this.#rev } });
    return summary;
  }

  async #finish(open: OpenJob): Promise<void> {
    const { job, track } = open;
    const { layer } = job;
    let summary: ScenerySummary | null;
    try {
      summary = await this.#build(open, true);
    } catch (e) {
      this.#deps.log.warn('scenery could not be stored', { error: String(e) });
      return this.#fail(job, 'they could not be saved on this computer.');
    }
    if (!summary) return;
    const [next, ...then] = job.then;
    if (next) {
      job.before += open.list.total;
      job.layer = next;
      job.then = then;
      this.#open = null;
      this.#saveJobs();
    } else this.#drop(job);
    await this.#removeParts(job.routeId);
    this.#deps.log.info('import complete', {
      routeId: job.routeId,
      layer,
      sections: open.list.total,
      buildings: summary.buildings,
      junctions: summary.junctions,
      kb: Math.round(summary.bytes / 1024),
      buildMs: Math.round(open.buildMs),
      truncated: summary.truncated,
    });
    if (layer !== 'surroundings') {
      // Said once, at the end, and only when the rider had asked for just this.
      if (!next && !this.#announced.delete(job.routeId))
        this.#deps.onNotice('info', `Details along “${track.name}” loaded.`);
      return;
    }
    if (next) this.#announced.add(job.routeId);
    const what =
      summary.buildings > 0 || summary.forestM > 0 || summary.waterM > 0
        ? `${summary.buildings} buildings`
        : 'nothing to draw near this road';
    this.#deps.onNotice('info', `Surroundings of “${track.name}” loaded (${what}).`);
  }
}
