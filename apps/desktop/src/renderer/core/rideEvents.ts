/**
 * Quick events during a ride (docs/events.md, ADR 0021): when one comes, which one, whether the
 * rider reacted, and the score. Pure and deterministic: a seed, and one `update()` per tick with
 * what the ride looks like; time is the ride's moving time. It returns nothing that could change
 * the ride: speed, resistance and the recording never hear of it.
 */
import type { SceneryModel } from '@freilauf/routes';
import type {
  EventFrequency,
  EventReaction,
  EventsOff,
  RideEventKind,
  RideEventLive,
  RideEventPhase,
  RideEventsLive,
} from '../../shared/rideEvents';
import { RIDE_EVENT_INFO, RIDE_EVENT_KINDS } from '../../shared/rideEvents';

export interface EventConfig {
  /** No event before this much riding (s). */
  notBeforeS: number;
  /** From one event to the next (s), drawn anew each time. */
  gapS: readonly [number, number];
  announceS: number;
  windowS: Record<EventReaction, number>;
  /** How long the reaction has to be kept up, in all (s). */
  holdS: Record<EventReaction, number>;
  /** How long the result shows. */
  resultS: number;
  /** An event that is due waits this long for a place on the map coming up. */
  waitForPlaceS: number;
  /** Sim mode and tests: only these, in this order. */
  kinds: readonly RideEventKind[] | null;
}

/** Seconds between two events; even "often" leaves almost two minutes of quiet. */
export const GAPS: Record<Exclude<EventFrequency, 'off'>, readonly [number, number]> = {
  rare: [600, 1080],
  normal: [270, 540],
  often: [110, 230],
};

export const EVENT_CONFIG: Omit<EventConfig, 'gapS'> = {
  notBeforeS: 240,
  announceS: 2.5,
  windowS: { sprint: 8, cadence: 8, ease: 7, dodge: 3 },
  holdS: { sprint: 2, cadence: 2, ease: 1.5, dodge: 0 },
  resultS: 4,
  waitForPlaceS: 45,
  kinds: null,
};

/** The last metres before the finish of a route belong to the finish. */
export const FINISH_CLEAR_M = 800;
/** A free section of a workout must have at least this left (an event and its result, and air). */
export const SECTION_CLEAR_S = 30;
/** …and have begun this long ago: the legs come from an interval. */
export const SECTION_SETTLE_S = 20;
/** The clocked metres of a town-sign sprint. */
export const TOWN_SPRINT_M = 50;
/** An event at a place ends there; a rider who slows down does not wait for ever. */
const MAX_PLACE_S = 20;

/** A tuning value (sim mode, tests) if it is a number within reason, else the default. */
export const numberIn = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : fallback;

/** The same for a range of seconds, [from, to]. */
export function gapOf(v: unknown, fallback: readonly [number, number]): [number, number] {
  const gap = Array.isArray(v) ? (v as unknown[]) : [];
  const lo = numberIn(gap[0], 1, 7200, fallback[0]);
  return [lo, Math.max(lo, numberIn(gap[1], 1, 7200, fallback[1]))];
}

/** The configuration for a frequency; `tuning` (sim mode, tests) may override its timing. */
export function eventConfig(
  frequency: Exclude<EventFrequency, 'off'>,
  tuning: unknown = null,
): EventConfig {
  const base: EventConfig = { ...EVENT_CONFIG, gapS: GAPS[frequency] };
  if (typeof tuning !== 'object' || tuning === null) return base;
  const t = tuning as Record<string, unknown>;
  const windowS = numberIn(t.windowS, 1, 60, 0);
  const kinds = Array.isArray(t.kinds)
    ? t.kinds.filter((k): k is RideEventKind => RIDE_EVENT_KINDS.includes(k as RideEventKind))
    : [];
  return {
    ...base,
    notBeforeS: numberIn(t.notBeforeS, 0, 7200, base.notBeforeS),
    gapS: gapOf(t.gapS, base.gapS),
    announceS: numberIn(t.announceS, 0.5, 30, base.announceS),
    windowS: windowS
      ? { sprint: windowS, cadence: windowS, ease: windowS, dodge: windowS }
      : base.windowS,
    resultS: numberIn(t.resultS, 0.5, 60, base.resultS),
    waitForPlaceS: numberIn(t.waitForPlaceS, 0, 600, base.waitForPlaceS),
    kinds: kinds.length > 0 ? kinds : null,
  };
}

/** A place on the route an event can belong to. */
export interface EventPlace {
  kind: 'crossing' | 'light' | 'townSprint';
  /** Route distance (m, within one lap). */
  atM: number;
  /** Town signs: the name, and the key its best time is kept under. */
  name?: string;
}

/** The places on a route: its traffic lights, level crossings and town signs. */
export function eventPlaces(model: SceneryModel | null): EventPlace[] {
  if (!model) return [];
  const out: EventPlace[] = [];
  for (const f of model.roadFeatures) {
    if (f.kind === 'signals') out.push({ kind: 'light', atM: f.alongM });
    else if (f.kind === 'level_crossing') out.push({ kind: 'crossing', atM: f.alongM });
  }
  for (const p of model.places)
    if (!p.exit) out.push({ kind: 'townSprint', atM: p.alongM, name: p.name });
  return out.sort((a, b) => a.atM - b.atM);
}

/** What the ride looks like now, for whatever may come up on the road (events, groups). */
export interface RoadMoment {
  riding: boolean;
  /** Moving time (s) and ridden distance (m) of the ride. */
  elapsedS: number;
  distanceM: number;
  speedMps: number;
  powerW: number;
  gradePercent: number;
  /** Place on the route (m within the lap), its length, and whether it goes round; or null. */
  route: { distanceM: number; lengthM: number; loop: boolean } | null;
  /** A free section of a workout: how long it has lasted and still lasts (s). */
  section: { elapsedS: number; remainingS: number } | null;
  /** Something else wants the rider's attention (an effort challenge, a hit, a countdown). */
  busy: boolean;
}

/**
 * The rules events and groups share: when nothing may start, however long it is due — while
 * something else is on, in the first minutes, at a standstill, near the finish of a route, at
 * the edges of a workout's free section.
 */
export function roadIsFree(
  t: RoadMoment,
  notBeforeS: number,
  sectionClearS = SECTION_CLEAR_S,
  finishClearM = FINISH_CLEAR_M,
): boolean {
  if (t.busy || t.elapsedS < notBeforeS) return false;
  if (t.speedMps < 3 || t.powerW <= 0) return false;
  if (t.route && !t.route.loop && t.route.lengthM - t.route.distanceM < finishClearM) return false;
  return (
    !t.section || (t.section.elapsedS >= SECTION_SETTLE_S && t.section.remainingS >= sectionClearS)
  );
}

export interface EventTick extends RoadMoment {
  cadenceRpm: number;
  ftpW: number;
  /** The route's surroundings are known: lights, crossings and signs only where they are. */
  places: readonly EventPlace[] | null;
  /** Why none may come now, whatever the schedule says. */
  off: EventsOff | null;
}

export interface BestTimes {
  get(key: string): number | null;
  set(key: string, timeS: number): void;
}

/** What `update` reports, once each. */
export type EventNews =
  | { type: 'announced'; kind: RideEventKind; target: number | null }
  | { type: 'made'; kind: RideEventKind; points: number }
  | { type: 'missed'; kind: RideEventKind }
  | { type: 'withdrawn'; kind: RideEventKind };

export interface RideEventsOptions {
  seed: number;
  config: EventConfig;
  bests?: BestTimes | null;
  /** The key a town sign's best is kept under starts with this (the route). */
  routeId?: string | null;
}

/** A small seeded generator (mulberry32), 0 … 1. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The seed of a ride's events, or of its groups (FNV-1a over the ride's id). */
export function eventSeed(sessionId: string, what: 'events' | 'groups' = 'events'): number {
  let h = 0x811c9dc5;
  for (const c of `${what}|${sessionId}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return h >>> 0;
}

/**
 * What the reaction asks for, from the FTP and how the rider has been riding (the average of the
 * last half minute); null when it would make no sense now. A push is a quarter of the FTP above
 * the recent power, within 85 … 130 % of the FTP; whoever already rides above threshold is left
 * alone. Never extreme: at most 130 % of the FTP for two seconds.
 */
export function reactionTarget(
  reaction: EventReaction,
  t: Pick<EventTick, 'ftpW' | 'gradePercent'>,
  recent: { powerW: number; cadenceRpm: number },
): number | null {
  const { ftpW } = t;
  switch (reaction) {
    case 'sprint': {
      // Nobody can push on a steep descent.
      if (recent.powerW > 1.05 * ftpW || t.gradePercent < -4) return null;
      const w = recent.powerW + 0.25 * ftpW;
      return Math.round(Math.max(0.85 * ftpW, Math.min(1.3 * ftpW, w)) / 5) * 5;
    }
    case 'cadence': {
      if (recent.cadenceRpm < 45 || recent.cadenceRpm > 98 || t.gradePercent > 7) return null;
      return Math.round(Math.max(70, Math.min(106, recent.cadenceRpm + 10)));
    }
    case 'ease': {
      if (recent.powerW < 0.4 * ftpW) return null;
      return Math.round((0.65 * Math.min(recent.powerW, 1.1 * ftpW)) / 5) * 5;
    }
    case 'dodge':
      return null;
  }
}

/** Points for an event made, from the streak it continues: 10, 12, 14 … 20. */
export const eventPoints = (streak: number): number =>
  10 + 2 * Math.min(5, Math.max(0, streak - 1));

interface Active {
  seq: number;
  kind: RideEventKind;
  reaction: EventReaction;
  phase: RideEventPhase;
  announcedS: number;
  phaseS: number;
  target: number | null;
  heldS: number;
  /** Ridden distance at its place; null when it moves with the rider. */
  atM: number | null;
  mapped: boolean;
  place?: string;
  bestKey?: string;
  /** When the clocked metres began (s). */
  clockS: number | null;
  sprint?: { timeS: number; bestS: number | null };
  points: number;
}

/** Kinds without a place on the map, by how often they are drawn. */
const SEEDED: readonly (readonly [RideEventKind, number])[] = [
  ['dog', 3],
  ['tractor', 3],
  ['pothole', 3],
  ['branch', 2],
  ['car', 3],
  ['gust', 3],
  ['cow', 3],
];
/** Where the surroundings are not known, these may come anywhere. */
const ANYWHERE: readonly (readonly [RideEventKind, number])[] = [
  ['crossing', 2],
  ['light', 2],
];
/** What stands on the road at one spot, without belonging to a place on the map. */
const AT_SPOT: ReadonlySet<RideEventKind> = new Set<RideEventKind>([
  'crossing',
  'light',
  'pothole',
  'branch',
  'cow',
]);

const RECENT_S = 30;

export class RideEvents {
  #config: EventConfig;
  readonly #random: () => number;
  readonly #bests: BestTimes | null;
  readonly #routeId: string | null;
  #dueS: number;
  #active: Active | null = null;
  #lastS = 0;
  #lastDistanceM = 0;
  #dodged = false;
  #forced = 0;
  #recentKinds: RideEventKind[] = [];
  readonly #recent: { atS: number; dt: number; powerW: number; cadenceRpm: number }[] = [];
  #off: EventsOff | null = null;
  #seq = 0;
  seen = 0;
  made = 0;
  streak = 0;
  bestStreak = 0;
  points = 0;
  /** How often each kind was met and made. */
  readonly kinds = new Map<RideEventKind, { seen: number; made: number }>();

  constructor(o: RideEventsOptions) {
    this.#config = o.config;
    this.#random = seededRandom(o.seed);
    this.#bests = o.bests ?? null;
    this.#routeId = o.routeId ?? null;
    this.#dueS = o.config.notBeforeS + this.#random() * o.config.gapS[0] * 0.5;
  }

  /** Another frequency during the ride: the next event is drawn anew. */
  setConfig(config: EventConfig): void {
    if (config.gapS[0] !== this.#config.gapS[0] || config.gapS[1] !== this.#config.gapS[1])
      this.#dueS = Math.max(config.notBeforeS, this.#lastS + this.#gap(config));
    this.#config = config;
  }

  #gap(c: EventConfig): number {
    return c.gapS[0] + this.#random() * (c.gapS[1] - c.gapS[0]);
  }

  /** An event is under way, its result included. */
  get present(): boolean {
    return this.#active !== null;
  }

  /** Whether a press of a button counts now: something to dodge is coming. */
  get wantsButton(): boolean {
    const a = this.#active;
    return (
      a?.reaction === 'dodge' && (a.phase === 'announce' || a.phase === 'act') && !this.#dodged
    );
  }

  /** The rider pressed a button (or steered away). Returns whether it was for an event. */
  dodge(): boolean {
    if (!this.wantsButton) return false;
    this.#dodged = true;
    return true;
  }

  /** The event of the moment leaves without a result (a jump, a pause, switched off). */
  withdraw(): RideEventKind | null {
    const a = this.#active;
    this.#active = null;
    this.#dodged = false;
    if (!a) return null;
    if (a.phase === 'made' || a.phase === 'missed') return null;
    this.#dueS = this.#lastS + this.#gap(this.#config);
    return a.kind;
  }

  update(t: EventTick): EventNews[] {
    const news: EventNews[] = [];
    this.#off = t.off;
    const dt = Math.max(0, Math.min(2, t.elapsedS - this.#lastS));
    const beforeM = this.#lastDistanceM;
    this.#lastS = t.elapsedS;
    this.#lastDistanceM = t.distanceM;
    // A mind changed, a pause, or an interval begins: what is under way goes without a word.
    if (this.#active && (!t.riding || t.off !== null)) {
      const kind = this.withdraw();
      if (kind) news.push({ type: 'withdrawn', kind });
    }
    if (!t.riding) return news;
    const a = this.#active;
    if (a) this.#run(a, t, dt, beforeM, news);
    else {
      // Only what was ridden without an event counts as "how the rider has been riding".
      this.#recent.push({ atS: t.elapsedS, dt, powerW: t.powerW, cadenceRpm: t.cadenceRpm });
      while (this.#recent[0] && this.#recent[0].atS < t.elapsedS - RECENT_S) this.#recent.shift();
      if (t.elapsedS >= this.#dueS && this.#may(t)) this.#begin(t, news);
    }
    return news;
  }

  /** The rules (docs/events.md): when nothing may start, however long it is due. */
  #may(t: EventTick): boolean {
    return t.off === null && roadIsFree(t, this.#config.notBeforeS);
  }

  #average(): { powerW: number; cadenceRpm: number } {
    let time = 0;
    let power = 0;
    let cadence = 0;
    for (const r of this.#recent) {
      const w = Math.max(0.01, r.dt);
      time += w;
      power += r.powerW * w;
      cadence += r.cadenceRpm * w;
    }
    return time > 0
      ? { powerW: power / time, cadenceRpm: cadence / time }
      : { powerW: 0, cadenceRpm: 0 };
  }

  #begin(t: EventTick, news: EventNews[]): void {
    const c = this.#config;
    const recent = this.#average();
    const can = (kind: RideEventKind): boolean => {
      const reaction = RIDE_EVENT_INFO[kind].reaction;
      return reaction === 'dodge' || reactionTarget(reaction, t, recent) !== null;
    };
    const wanted = c.kinds ? c.kinds[this.#forced % c.kinds.length]! : null;
    const reachM = t.speedMps * (c.announceS + c.windowS.sprint);
    const place = this.#placeAhead(t, reachM, (k) => (wanted ? k === wanted : can(k)));
    if (place && can(place.kind)) {
      if (place.aheadM > Math.max(reachM, TOWN_SPRINT_M + 10)) {
        // Comes soon: worth waiting for, unless it is far off or was the last one too.
        const eta = (place.aheadM - reachM) / t.speedMps;
        if (
          wanted === place.kind ||
          (eta < c.waitForPlaceS && !this.#recentKinds.includes(place.kind))
        )
          return;
      } else {
        this.#start(place.kind, t, recent, t.distanceM + place.aheadM, news, place);
        return;
      }
    }
    if (wanted) {
      // Forced (sim mode): anywhere, except a sprint for a sign that is not there.
      if (wanted === 'townSprint' || !can(wanted)) return;
      this.#start(wanted, t, recent, null, news);
      return;
    }
    const pool = [...SEEDED, ...(t.places === null ? ANYWHERE : [])].filter(
      ([k]) => can(k) && !this.#recentKinds.includes(k),
    );
    const total = pool.reduce((n, [, w]) => n + w, 0);
    if (total === 0) return;
    let pick = this.#random() * total;
    const kind = (pool.find(([, w]) => (pick -= w) < 0) ?? pool[0]!)[0];
    this.#start(kind, t, recent, null, news);
  }

  /** The next place on the route that is not too near already for its event. */
  #placeAhead(
    t: EventTick,
    reachM: number,
    fits: (kind: RideEventKind) => boolean,
  ): (EventPlace & { aheadM: number }) | null {
    if (!t.route || !t.places) return null;
    const { distanceM, lengthM, loop } = t.route;
    let best: (EventPlace & { aheadM: number }) | null = null;
    for (const p of t.places) {
      let aheadM = p.atM - distanceM;
      if (loop && aheadM < 0) aheadM += lengthM;
      // Too late for it, or it belongs to the finish.
      const least = p.kind === 'townSprint' ? TOWN_SPRINT_M + 2 : reachM * 0.75;
      if (aheadM < least || !fits(p.kind)) continue;
      if (!loop && lengthM - p.atM < FINISH_CLEAR_M / 2) continue;
      if (!best || aheadM < best.aheadM) best = { ...p, aheadM };
    }
    return best;
  }

  #start(
    kind: RideEventKind,
    t: EventTick,
    recent: { powerW: number; cadenceRpm: number },
    atM: number | null,
    news: EventNews[],
    place: EventPlace | null = null,
  ): void {
    const c = this.#config;
    const reaction = RIDE_EVENT_INFO[kind].reaction;
    const target = reactionTarget(reaction, t, recent);
    const spot = AT_SPOT.has(kind)
      ? t.distanceM + t.speedMps * (c.announceS + c.windowS[reaction])
      : null;
    this.#forced++;
    this.#dodged = false;
    this.#active = {
      seq: ++this.#seq,
      kind,
      reaction,
      phase: 'announce',
      announcedS: t.elapsedS,
      phaseS: t.elapsedS,
      target,
      heldS: 0,
      atM: atM ?? spot,
      mapped: place !== null,
      ...(place?.name
        ? {
            place: place.name,
            bestKey: `${this.#routeId ?? ''}|${Math.round(place.atM)}|${place.name}`,
          }
        : {}),
      clockS: null,
      points: 0,
    };
    this.#recentKinds = [kind, ...this.#recentKinds].slice(0, 2);
    news.push({ type: 'announced', kind, target });
  }

  #run(a: Active, t: EventTick, dt: number, beforeM: number, news: EventNews[]): void {
    const c = this.#config;
    if (a.phase === 'made' || a.phase === 'missed') {
      if (t.elapsedS - a.phaseS >= c.resultS) {
        this.#active = null;
        this.#dueS = t.elapsedS + this.#gap(c);
      }
      return;
    }
    if (a.phase === 'announce' && t.elapsedS - a.announcedS >= c.announceS) {
      a.phase = 'act';
      a.phaseS = t.elapsedS;
    }
    // Quick legs count from the announcement on.
    const target = a.target ?? 0;
    const holding =
      a.reaction === 'sprint'
        ? t.powerW >= target
        : a.reaction === 'cadence'
          ? t.cadenceRpm >= target
          : a.reaction === 'ease' && t.powerW <= target;
    if (holding) a.heldS += dt;
    const leftM = a.atM === null ? Infinity : a.atM - t.distanceM;
    // When a line on the road was crossed, between the last tick and this one.
    const crossedAt = (lineM: number): number => {
      const step = t.distanceM - beforeM;
      const back = step > 0 ? Math.max(0, Math.min(1, (t.distanceM - lineM) / step)) : 0;
      return t.elapsedS - back * dt;
    };
    if (a.kind === 'townSprint' && a.clockS === null && leftM <= TOWN_SPRINT_M)
      a.clockS = crossedAt(a.atM! - TOWN_SPRINT_M);

    const reacted = a.reaction === 'dodge' ? this.#dodged : a.heldS >= c.holdS[a.reaction] - 1e-6;
    const over = a.mapped
      ? leftM <= 0 || t.elapsedS - a.announcedS >= MAX_PLACE_S
      : t.elapsedS - a.announcedS >= c.announceS + c.windowS[a.reaction];
    // The sprint for a sign goes on to the sign: only there is its time known.
    if (a.kind === 'townSprint') {
      if (!over) return;
      if (leftM <= 0 && a.clockS !== null) {
        const timeS = Math.round((crossedAt(a.atM!) - a.clockS) * 10) / 10;
        const bestS = this.#bests?.get(a.bestKey!) ?? null;
        a.sprint = { timeS, bestS };
        if (reacted && timeS > 0 && (bestS === null || timeS < bestS))
          this.#bests?.set(a.bestKey!, timeS);
      }
      this.#decide(a, reacted, t, news);
      return;
    }
    // A dodge shows once the event is really there, not at its first sight.
    if (reacted && a.phase === 'act') this.#decide(a, true, t, news);
    else if (over) this.#decide(a, reacted, t, news);
  }

  #decide(a: Active, made: boolean, t: EventTick, news: EventNews[]): void {
    a.phase = made ? 'made' : 'missed';
    a.phaseS = t.elapsedS;
    this.seen++;
    const k = this.kinds.get(a.kind) ?? { seen: 0, made: 0 };
    this.kinds.set(a.kind, { seen: k.seen + 1, made: k.made + (made ? 1 : 0) });
    if (!made) {
      this.streak = 0;
      news.push({ type: 'missed', kind: a.kind });
      return;
    }
    this.made++;
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    const s = a.sprint;
    const newBest = s !== undefined && s.bestS !== null && s.timeS < s.bestS;
    a.points = eventPoints(this.streak) + (newBest ? 10 : 0);
    this.points += a.points;
    news.push({ type: 'made', kind: a.kind, points: a.points });
  }

  /** What the windows show; `on`: switched on for this ride. */
  toLive(on: boolean): RideEventsLive {
    return {
      off: this.#off,
      on,
      active: this.#activeLive(),
      seen: this.seen,
      made: this.made,
      streak: this.streak,
      bestStreak: this.bestStreak,
      points: this.points,
    };
  }

  #activeLive(): RideEventLive | null {
    const a = this.#active;
    if (!a) return null;
    const c = this.#config;
    const windowS = c.windowS[a.reaction];
    const decided = a.phase === 'made' || a.phase === 'missed';
    const r1 = (v: number): number => Math.round(v * 10) / 10;
    const left = c.announceS + windowS - (this.#lastS - a.announcedS);
    return {
      seq: a.seq,
      kind: a.kind,
      reaction: a.reaction,
      phase: a.phase,
      ageS: Math.round((this.#lastS - a.phaseS) * 100) / 100,
      remainingS: decided ? 0 : r1(Math.max(0, Math.min(windowS, left))),
      windowS,
      target: a.target,
      progress:
        a.phase === 'made'
          ? 1
          : a.reaction === 'dodge'
            ? this.#dodged
              ? 1
              : 0
            : Math.min(1, a.heldS / c.holdS[a.reaction]),
      aheadM: a.atM === null ? null : r1(a.atM - this.#lastDistanceM),
      mapped: a.mapped,
      ...(a.place ? { place: a.place } : {}),
      ...(a.sprint ? { sprint: a.sprint } : {}),
      points: a.points,
    };
  }
}
