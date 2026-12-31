import type {
  Controller,
  ControllerButton,
  ControllerButtonEvent,
  Device,
  DeviceKind,
  HeartRateSensor,
  Trainer,
  Unsubscribe,
} from '@freilauf/devices';
import type {
  AttackOutcomeEvent,
  AttackPayload,
  AttackVerdict,
  ClaimOutcomeEvent,
  ClaimPayload,
  ClaimVerdict,
  GroupRider,
  GroupRules,
  IncomingAttack,
  IncomingClaim,
  RiderItems,
} from '@freilauf/p2p';
import {
  MAX_LIVE_PUDDLES,
  MAX_LIVE_ROUGH,
  PuddleLedger,
  PuddleWatch,
  RoughLedger,
  attackEpoch,
  claimPosition,
} from '@freilauf/p2p';
import type { RoutePosition, RouteTrack, SceneryModel, WindProfile } from '@freilauf/routes';
import { normalizeRouteStart, pointAt, positionAt, riderWind, routeBaseId } from '@freilauf/routes';
import type { EnergyTotals, RecordedRide, RideRecap, RideSnapshot } from '@freilauf/session';
import { RideSession } from '@freilauf/session';
import type { BikeParams, Shifter } from '@freilauf/sim';
import {
  DEFAULT_BIKE,
  SoftwareShifter,
  draftSaving,
  draftedBike,
  windResistanceKgM,
} from '@freilauf/sim';
import type { Shelter } from '@freilauf/sim';
import type { EpisodePlan, FtpTestProtocol, Timeline, Workout } from '@freilauf/workouts';
import {
  EPISODE_PROFILES,
  HARD_NOW_S,
  WorkoutRunner,
  applyHardNow,
  buildTimeline,
  hardNowAvailability,
  detectRampFailure,
  evaluateRampTest,
  evaluateTwentyMinuteTest,
  ftpTestEffortWindow,
} from '@freilauf/workouts';
import type {
  DeviceStatus,
  EpisodeLive,
  FtpTestOutcome,
  GhostLive,
  LiveEnergy,
  LiveState,
  LiveWind,
  RideCountdown,
  RouteControl,
  Settings,
  WorkoutLive,
} from '../../shared/contract';
import type {
  GroupMode,
  PowerUpBlock,
  PowerUpKind,
  DropKind,
  PowerUpLive,
  PuddleLive,
  RoughLive,
  RoughVariant,
} from '../../shared/powerUps';
import { ROUGH_LABEL, isAttackKind } from '../../shared/powerUps';
import type { LocalRace } from './rumble';
import {
  attackPosition,
  checkAttack,
  inRace,
  itemsWire,
  puddleDropAt,
  puddleRace,
  puddlesLive,
  resolveTarget,
  roughDropAt,
  roughLive,
  roughVariantFor,
} from './rumble';
import { combineSteering, leverOutput } from './levers';
import type { LeverOutput } from './levers';
import { RateLimiter } from './logFormat';
import type { ScopedLog } from './logger';
import { NULL_LOG } from './logger';
import { PowerUpEngine, powerUpConfig, powerUpSeed } from './powerUps';
import type { GhostResult } from './ghost';
import { GhostRace } from './ghost';
import type { GhostTrace } from '@freilauf/session';
import { RecapTally, buildRecap } from './wrap/recap';
import type { DraftLive, DraftingSettings, GroupsOff, PassingLive } from '../../shared/drafting';
import { DRAFT_SHOWN, groupCard } from '../../shared/drafting';
import { PassingGroups, groupsConfig } from './passingGroups';
import { Reminders, reminderConfig } from './reminders';
import { DEFAULT_REMINDERS } from '../../shared/reminders';
import type { RemindersLive } from '../../shared/reminders';
import type { PromptId, PromptInput, PromptLive } from '../../shared/prompt';
import { PROMPT_CHOICES, PROMPT_ORDER } from '../../shared/prompt';
import type { EventsOff, RideEventsLive } from '../../shared/rideEvents';
import { eventsOnByDefault } from '../../shared/rideEvents';
import type { BestTimes, EventPlace, RoadMoment } from './rideEvents';
import { RideEvents, eventConfig, eventPlaces, eventSeed } from './rideEvents';

/** A ghost to race on the selected route (docs/ghost.md). */
export interface GhostSpec {
  /** routeBaseId of the route the trace belongs to; ignored on another route. */
  routeId: string;
  trace: GhostTrace;
  label: string;
}

/** The historical wind of the selected route to ride with (docs/adr/0012-historical-wind.md). */
export interface WindSpec {
  profile: WindProfile;
  /** Conditions key and label for the recording (RideRoute.weather). */
  key: string;
  label: string;
}

/** Time constant of the wind smoothing (s): bends and jumps ease in instead of stepping. */
export const WIND_SMOOTHING_S = 4;
/** Felt wind (after difficulty) is re-sent when it changed by this much (m/s) … */
export const WIND_SEND_STEP_MPS = 0.5;

/** Time constant of the draft's smoothing (s): resistance eases in and out, it never jumps. */
export const DRAFT_SMOOTHING_S = 2.5;
/** The saving is sent to the trainer when it changed by this much (at most once a second) … */
export const DRAFT_SEND_STEP = 0.05;
/** Between a quick event and a simulated group there is at least this much quiet (s). */
export const ROAD_QUIET_S = 20;

/** No reminder in the last seconds of a workout step (it is announced and counted down) … */
const STEP_AHEAD_S = 12;
/** … nor in the first ones of the next. */
const STEP_SETTLE_S = 5;
/** FTP test: no reminder in this last part of the 20-minute effort. */
export const FTP_EFFORT_QUIET_S = 300;

/** The part of a group ride the controller needs; implemented by @freilauf/p2p's GroupRide. */
export interface GroupLink {
  readonly roomCode: string;
  setLocalState(state: {
    name: string;
    distanceM: number;
    speedMps: number;
    powerW: number;
    cadenceRpm: number;
    heartRateBpm: number | null;
    gear: number;
    /** Where on the route the rider is (base id, metres), when riding one. */
    route?: { id: string; m: number };
    /** Length and kind of that route, to measure the others' gaps along it (not broadcast). */
    routeShape?: { lengthM: number; loop: boolean };
    /** Race position − ridden distance from power-ups (m); others place the rider by it. */
    raceOffsetM?: number;
    /** The host's rules for the group (only the host sends them). */
    rules?: GroupRules;
    /** Rumble support and, in a Rumble, this rider's items (docs/adr/0008-rumble-items.md). */
    items?: RiderItems;
  }): void;
  getRiders(): GroupRider[];
  /** This rider's peer id in the group (seeds the look of its rough sections). */
  readonly localPeerId?: string;
  /** The group's rules as the host set them; null when none were sent. */
  getRules?(): GroupRules | null;
  /** Rumble: sends an attack to a peer (GroupRide.sendAttack); null when it cannot. */
  sendAttack?(to: string, payload: () => AttackPayload | null): string | null;
  /** Rumble: one outcome per attack sent. */
  onAttackResult?(listener: (outcome: AttackOutcomeEvent) => void): () => void;
  /** Rumble: decides and applies attacks aimed at this rider (null removes it). */
  setAttackHandler?(handler: ((attack: IncomingAttack) => AttackVerdict) | null): void;
  /** Rumble: claims the hit of a puddle the local rider rode through (GroupRide.claimPuddle). */
  claimPuddle?(dropper: string, payload: () => ClaimPayload | null): string | null;
  /** Rumble: one outcome per puddle claim sent. */
  onClaimResult?(listener: (outcome: ClaimOutcomeEvent) => void): () => void;
  /** Rumble: decides claims on the local rider's puddles (null removes it). */
  setPuddleClaimHandler?(handler: ((claim: IncomingClaim) => ClaimVerdict) | null): void;
}

export interface RideControllerOptions {
  settings: Settings;
  now?: () => number;
  /** Called on every tick with the state to show (main window + overlay). */
  onLive: (state: LiveState) => void;
  /** Persists a ride; called every autosave interval while riding and once when finished. */
  saveRide: (ride: RecordedRide, finished: boolean) => Promise<void>;
  onError?: (message: string) => void;
  /** Diagnostic log (source "ride"). */
  log?: ScopedLog;
  /** Called right before a new ride starts (not on resume), whichever way it was started. */
  onRideStart?: () => void;
  /**
   * What the app knows about the ride at its finish for the recap block (docs/wrap.md): cheers,
   * chalk messages passed, company. Called once, just before the finished ride is saved.
   */
  rideRecap?: () => Pick<RecapExtras, 'cheers' | 'chalkPassed' | 'company'> | null;
  /** Where the best time of each town-sign sprint is kept (docs/events.md); none: not kept. */
  eventBests?: BestTimes | null;
  /** The computer's UTC offset (minutes east) at a time; default: the system time zone. */
  utcOffsetMin?: (ms: number) => number;
}

/** What the app adds to the recap block of a finished ride. */
export interface RecapExtras {
  cheers: { named: number; anonymous: number; names: readonly string[] } | null;
  chalkPassed: number;
  company: { riders: number; names: readonly string[] } | null;
}

/** What `requestStart` did. */
export type StartRequest = 'counting' | 'started' | 'cancelled' | 'ignored';

/** Where a gear change came from, for the diagnostic log. */
export type ShiftSource = 'ui' | 'keyboard' | `button:${string}` | (string & {});

const AUTOSAVE_INTERVAL_MS = 30_000;

/** Rumble: a missed quick event costs this much of the place in the race, about a second. */
const MISSED_EVENT_LOSS_M = 8;

/** Buttons that answer the card of the moment before they do anything else. */
const PROMPT_BUTTONS: Partial<Record<ControllerButton, PromptInput>> = {
  left: 'left',
  right: 'right',
  a: 'confirm',
  b: 'decline',
};
const CHOOSING: ReadonlySet<ControllerButton> = new Set(['left', 'right']);

/** Buttons that use the right item in a Rumble when set to "Use power-up". */
const RIGHT_ITEM_BUTTONS: ReadonlySet<string> = new Set(['powerUpRight']);

/**
 * Route gradient → trainer (docs/adr/0004-routes.md): a new gradient is sent when it differs
 * from the last one sent by at least ROUTE_GRADE_STEP percentage points, at most once per
 * ROUTE_GRADE_MIN_INTERVAL_MS; smaller differences are sent after ROUTE_GRADE_SETTLE_MS so
 * the trainer ends up exactly on the road. Each send is one FTMS Control Point write.
 */
export const ROUTE_GRADE_STEP = 0.15;
export const ROUTE_GRADE_MIN_INTERVAL_MS = 1_000;
export const ROUTE_GRADE_SETTLE_MS = 5_000;
/**
 * After a jump along the route (docs/routes.md, "Choosing where to start, and jumping") the new gradient is sent on the next
 * tick, without waiting for the rate limit; a larger change is eased in by at most this many
 * percentage points per write, one write per ROUTE_GRADE_MIN_INTERVAL_MS, through the same
 * update path: −5 % → +7 % is sent as −2, +1, +4, +7 % over 3 s instead of one 12-point step.
 */
export const JUMP_RAMP_STEP = 3;
/** Rides shorter than this are discarded on finish (accidental start). */
const MIN_RIDE_SAMPLES = 10;

type Devices = { trainer: Trainer; heartRate: HeartRateSensor; controller: Controller };

/** A workout chosen for the next (or current) ride. */
interface Plan {
  workout: Workout;
  timeline: Timeline;
  ftpTest: FtpTestProtocol | null;
  /** Created when the ride starts. */
  runner: WorkoutRunner | null;
  /** What the trainer was last told, so we only write on change. */
  applied: { mode: 'erg' | 'free'; targetPowerW: number | null; gradePercent?: number } | null;
  /** Ramp test: the rider could not hold the target any more. */
  endedEarly: boolean;
  lastFailureCheckS: number;
  /** A workout fitted to an episode (docs/workouts.md): its plan, re-fitted by "hard now". */
  episode: EpisodePlan | null;
  /** +1 per accepted "hard now". */
  revision: number;
  /** The note after the last "hard now", until `untilMs` (controller clock). */
  notice: { text: string; tone: 'info' | 'warn'; untilMs: number } | null;
}

/** How long the note after "hard now" stays (ms). */
export const HARD_NOW_NOTICE_MS = 4000;

/** What `hardNow()` did. */
export type HardNowOutcome = { ok: true; targetPowerW: number } | { ok: false; message: string };

/** A route chosen for the next (or current) ride. */
interface RoutePlan {
  track: RouteTrack;
  /** Where the next (or current) ride starts on the route (m, normalised). */
  startM: number;
  /**
   * Route position = offsetM + ridden distance. startM at the start of the ride; every jump
   * moves it, so the ridden distance (and time, energy, points) keeps counting what was ridden.
   */
  offsetM: number;
  /** Route segment for the recording: +1 at every jump (RideSample.segment). */
  segment: number;
  /** offsetM of every segment so far (RecordedRide.route.offsetsM). */
  offsets: number[];
  /** Jumps during this ride and where the last one went (m). */
  jumps: number;
  lastJumpM: number | null;
  /** Send the gradient on the next tick regardless of the rate limit (after a jump). */
  sendNow: boolean;
  /** Ease the gradient in by JUMP_RAMP_STEP per write until it reaches the road (after a jump). */
  ramping: boolean;
  /** Gradient last given to the shifter (percent, after difficulty), and when. */
  sent: { gradePercent: number; at: number } | null;
  lastLap: number;
  finishedLogged: boolean;
}

export interface FinishedRide {
  ride: RecordedRide;
  /** Present when the ride was an FTP test. */
  ftpTest: FtpTestOutcome | null;
  /**
   * Power-ups of the ride (never part of `ride`): the race offset they added, and counts. In a
   * Rumble also the split: metres gained from own items and lost to hits.
   */
  powerUps?: {
    raceOffsetM: number;
    picked: number;
    used: number;
    mode?: GroupMode;
    gainM?: number;
    lossM?: number;
  } | null;
  /** The race against the ghost (never part of `ride`); null without a ghost. */
  ghost?: GhostResult | null;
  /** Quick events of the ride (docs/events.md); null when none came. */
  events?: { seen: number; made: number; bestStreak: number; points: number } | null;
  /** Simulated groups the rider hung on to (docs/drafting.md); null when none. */
  groups?: { joined: number; pulls: number; longestS: number } | null;
}

const INVALID_REASONS: Record<string, string> = {
  'invalid-window': 'The test effort could not be located in the ride.',
  'window-too-short': 'The test effort was too short.',
  'cut-short': 'The ride ended before the test effort was complete.',
  'too-few-samples': 'Too much of the test effort has no power data.',
  'no-power': 'No power was recorded during the test effort.',
};

/**
 * Wires devices, virtual shifting, the ride session and the group together.
 * No timers and no DOM: the owner calls tick() about four times per second.
 */
export class RideController {
  readonly #now: () => number;
  readonly #options: RideControllerOptions;
  #settings: Settings;
  #session: RideSession;
  #shifter: SoftwareShifter;
  #devices: Partial<Devices> = {};
  #unsubscribe: Partial<Record<DeviceKind, Unsubscribe[]>> = {};
  #group: GroupLink | null = null;
  #gradePercent = 0;
  #lastAutosaveAt = 0;
  #plan: Plan | null = null;
  #route: RoutePlan | null = null;
  /** Ridden distance at the last tick (the route position for the next one). */
  #distanceM = 0;
  readonly #routeLimit: RateLimiter;
  /** Buttons held down that steer, and which way. */
  #steerButtons = new Map<ControllerButton, 'steerLeft' | 'steerRight'>();
  /** The prompt of the moment and the highlighted one of its choices (#activePrompt). */
  #promptAt: { id: PromptId; index: number } | null = null;
  /** Signed lever positions, −1 … 1 per grip (see levers.ts). */
  #paddles = { left: 0, right: 0 };
  /** Brake from outside the controller (keyboard), 0 … 1. */
  #manualBrake = 0;
  readonly #log: ScopedLog;
  /** Trainer commands are frequent while shifting: summarise beyond a few per 10 s. */
  readonly #commandLimit: RateLimiter;
  /** Lever results for the diagnostic log: a few lines per second at most. */
  readonly #leverLimit: RateLimiter;
  #lastLeverLog = '';
  #lastSegment = '';
  /** Power-ups of the current ride (docs/power-ups.md); null outside a ride. */
  #powerUps: PowerUpEngine | null = null;
  /** Test/simulation overrides for spacing and challenge windows (validated by powerUpConfig). */
  #powerUpTuning: unknown = null;
  /** The rules this rider sets as the host of a group ride (null: a guest, or alone). */
  #hostRules: GroupRules | null = null;
  #groupCleanup: (() => void) | null = null;
  /** Rumble attacks this rider sent and is waiting to hear about, by id. */
  #attacks = new Map<string, { kind: PowerUpKind; target: string; targetId: string }>();
  /** Rumble claims (mud puddle, tacks) this rider sent, by id: whose and what. */
  #claims = new Map<string, { dropperName: string; kind: DropKind }>();
  /** Rumble: this rider's own mud puddles on the road (it alone decides who they hit). */
  #puddles = new PuddleLedger();
  /** Rumble (v3): this rider's own tacks on the road, decided like its puddles. */
  #tacks = new PuddleLedger();
  /** Rumble (v3): this rider's own rough sections (no claims: everyone checks for itself). */
  #rough = new RoughLedger();
  /** Seeds the look of this rider's rough sections when the group gives no peer id. */
  readonly #roughSeed = attackEpoch();
  /** Rumble: the others' puddles and tacks, to notice riding through one. */
  #watch = new PuddleWatch('puddles');
  #tackWatch = new PuddleWatch('tacks');
  /** Rumble: puddles and tacks around this rider at the last tick (for the scene). */
  #puddlesNear: PuddleLive[] = [];
  /** Rumble: rough sections around this rider at the last tick. */
  #roughNear: RoughLive[] = [];
  /** Where this rider was in the race at the last tick (attack payloads, plausibility). */
  #race: LocalRace = { distanceM: 0, offsetM: 0, route: null };
  /** Whether the last tick was a Rumble (for the broadcast and the handlers). */
  #rumble = false;
  /** A countdown before the ride starts or resumes (see requestStart); null when none runs. */
  #countdown: { kind: RideCountdown['kind']; endsAt: number; totalS: number } | null = null;
  /** The live state last published, to show a countdown change at once (between ticks). */
  #lastLive: LiveState | null = null;
  /** The ghost to race on the selected route and its race in progress (docs/ghost.md). */
  #ghost: { spec: GhostSpec; race: GhostRace } | null = null;
  /** The day's wind on the selected route; null = ride without wind. */
  #wind: WindSpec | null = null;
  /** Stored surroundings of the route: woods and houses beside the road shelter it. */
  #windShelter: SceneryModel | null = null;
  /** Smoothed head (+) / tail (−) wind in effect (m/s) and when it was last advanced. */
  #windHead = 0;
  #windAt = 0;
  /** True once this ride was ridden with wind (it is then flagged in its route info). */
  #windUsed = false;
  /** Felt wind last given to the shifter (m/s, after difficulty), and when. */
  #windSent: { mps: number; at: number } | null = null;
  /** Quick events of the current ride (docs/events.md); null outside a ride. */
  #events: RideEvents | null = null;
  /** The rider's word for this ride; null: as the settings and the workout have it. */
  #eventsRide: boolean | null = null;
  #eventTuning: unknown = null;
  /** What the last missed event cost in a Rumble (m). */
  #eventCostM = 0;
  /** The places on the route events can belong to, worked out once per surroundings. */
  #eventPlaces: { of: SceneryModel | null; places: EventPlace[] } = { of: null, places: [] };
  /** Drink and eat reminders of the current ride (docs/reminders.md); null outside a ride. */
  #reminders: Reminders | null = null;
  #reminderTuning: unknown = null;
  /** Simulated groups of the current ride (docs/drafting.md); null outside a ride. */
  #groups: PassingGroups | null = null;
  /** The rider's word for this ride; null: groups come in rides without a workout. */
  #groupsRide: boolean | null = null;
  #groupsTuning: unknown = null;
  /** Until when (s of moving time) a group, or an event, keeps the other one away. */
  #quietAfter = { event: 0, group: 0 };
  /** The smoothed share of drag saved, when it was last advanced and who gives it. */
  #draft = 0;
  #draftAt = 0;
  #draftBehind: DraftLive['behind'] = null;
  /** Someone is right ahead, but the rider steers beside their line. */
  #outOfLine = false;
  /** The saving last given to the shifter, and when. */
  #draftSent = { saving: 0, at: 0 };
  /** Where the rider steers, metres right of the usual line (the scene knows). */
  #sideM = 0;
  /** Counters of the current ride for its recap block (docs/wrap.md). */
  #tally = new RecapTally();

  constructor(options: RideControllerOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? NULL_LOG;
    this.#commandLimit = new RateLimiter(10, 10_000, this.#now);
    this.#leverLimit = new RateLimiter(20, 10_000, this.#now);
    this.#routeLimit = new RateLimiter(6, 60_000, this.#now);
    this.#session = this.#newSession();
    this.#shifter = this.#newShifter();
  }

  /** The seam for native shifting later: everything else only sees Shifter. */
  get shifter(): Shifter {
    return this.#shifter;
  }

  get rideState(): RideSnapshot['state'] {
    return this.#session.state;
  }

  /** Attaches (or with null detaches) a device. Does not connect or disconnect it. */
  setDevice<K extends DeviceKind>(kind: K, device: Devices[K] | null): void {
    for (const off of this.#unsubscribe[kind] ?? []) off();
    const subs: Unsubscribe[] = [];
    this.#unsubscribe[kind] = subs;
    if (kind === 'controller') this.#releaseController();
    if (!device) {
      delete this.#devices[kind];
      return;
    }
    (this.#devices as Record<DeviceKind, Device>)[kind] = device;

    if (device.kind === 'trainer') {
      subs.push(
        device.onData((data) => {
          if (data.powerW !== undefined) this.#session.setPower(data.powerW);
          if (data.cadenceRpm !== undefined) this.#session.setCadence(data.cadenceRpm);
        }),
        // A (re)connected trainer knows nothing about the current gear, gradient or target.
        device.onState((state) => {
          if (state === 'connected') this.#resyncTrainer();
        }),
      );
      if (device.state === 'connected') this.#resyncTrainer();
    } else if (device.kind === 'heartRate') {
      subs.push(device.onHeartRate((bpm) => this.#session.setHeartRate(bpm)));
    } else {
      subs.push(
        device.onButton((event) => this.#onButton(event)),
        device.onPaddle(({ side, value }) => {
          // Signed: each lever moves both ways, each direction has its own function.
          this.#paddles[side] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
        }),
        // Nothing stays "held" when the controller goes away.
        device.onState((state) => {
          if (state !== 'connected') this.#releaseController();
        }),
      );
    }
  }

  setGroup(group: GroupLink | null): void {
    this.#groupCleanup?.();
    this.#groupCleanup = null;
    this.#group?.setAttackHandler?.(null);
    this.#group?.setPuddleClaimHandler?.(null);
    this.#attacks.clear();
    this.#claims.clear();
    this.#clearRoad();
    this.#group = group;
    if (!group) return;
    group.setAttackHandler?.((attack) => this.#onAttack(attack));
    group.setPuddleClaimHandler?.((claim) => this.#onClaim(claim));
    const offAttack = group.onAttackResult?.((o) => this.#onAttackResult(o));
    const offClaim = group.onClaimResult?.((o) => this.#onClaimResult(o));
    this.#groupCleanup = () => {
      offAttack?.();
      offClaim?.();
    };
  }

  /** The mode of the group ride: the host's own rules, else the host's as received. */
  get groupMode(): GroupMode {
    if (!this.#group) return 'normal';
    const rules = this.#hostRules ?? this.#group.getRules?.() ?? null;
    return rules?.mode === 'rumble' ? 'rumble' : 'normal';
  }

  updateSettings(settings: Settings): void {
    const before = this.#settings;
    this.#settings = settings;
    this.#plan?.runner?.setFtp(settings.rider.ftpW);
    // Display only: applies to the running ride at once.
    this.#session.setPowerSmoothing(this.#powerSmoothingS());
    if (settings.reminders) this.#reminders?.setSettings(settings.reminders);
    const changed =
      before.rider.massKg !== settings.rider.massKg ||
      before.rider.bikeMassKg !== settings.rider.bikeMassKg ||
      before.shifting.physicalRatio !== settings.shifting.physicalRatio ||
      before.shifting.trainerMassKg !== settings.shifting.trainerMassKg;
    if (changed) {
      this.#shifter = this.#newShifter(this.#shifter.gear);
      this.#windSent = null; // the new shifter starts without wind
      this.#draftSent = { saving: 0, at: 0 }; // … and without a draft
      this.#shifter.resync();
      // Mass changes apply to the next ride; a running session keeps its physics.
      if (this.#session.state === 'idle') this.#session = this.#newSession();
    }
  }

  /**
   * Chooses the workout for the next ride (null = free ride). Only possible
   * while no ride is in progress. Pass the protocol for FTP tests so the
   * result can be evaluated at the end.
   */
  selectWorkout(
    workout: Workout | null,
    ftpTest: FtpTestProtocol | null = null,
    episode: EpisodePlan | null = null,
  ): boolean {
    if (this.#session.state !== 'idle') return false;
    this.#plan = workout
      ? {
          workout,
          timeline: buildTimeline(workout),
          ftpTest,
          runner: null,
          applied: null,
          endedEarly: false,
          lastFailureCheckS: 0,
          episode: episode && episode.workout === workout ? episode : null,
          revision: 0,
          notice: null,
        }
      : null;
    return true;
  }

  /** The plan of the selected / running episode workout (re-fitted by "hard now"), or null. */
  get episodePlan(): EpisodePlan | null {
    return this.#plan?.episode ?? null;
  }

  /**
   * "Hard now" (docs/workouts.md): only in a running episode workout. Inserts a hard block at the
   * current workout time and re-fits the rest (same total, same cool-down); the running ride
   * continues on the new plan at the same point. Refused inside a hard block or near the end.
   */
  hardNow(source: string = 'ui'): HardNowOutcome {
    const plan = this.#plan;
    const runner = plan?.runner;
    if (!plan?.episode || !runner || this.#session.state === 'idle') {
      const message = plan?.episode ? 'Start the ride first.' : 'Only in an episode workout.';
      if (plan?.episode) this.#setNotice(plan, message, 'warn');
      this.#log.info('hard now refused', { source, reason: message });
      return { ok: false, message };
    }
    const positionS = runner.positionS;
    const result = applyHardNow(plan.episode, positionS);
    if (!result.ok) {
      this.#setNotice(plan, result.message, 'warn');
      this.#log.info('hard now refused', {
        source,
        reason: result.reason,
        atS: Math.round(positionS),
      });
      return { ok: false, message: result.message };
    }
    const intensity = runner.currentIntensity;
    plan.episode = result.plan;
    plan.workout = result.plan.workout;
    plan.timeline = buildTimeline(result.plan.workout);
    plan.runner = new WorkoutRunner(result.plan.workout, {
      ftpW: this.#settings.rider.ftpW,
      intensity,
      // The old runner last advanced to the previous tick's ride time; continue from there.
      startRideS: this.#lastLive?.ride.elapsedS ?? 0,
      positionS,
    });
    plan.revision++;
    const targetPowerW = Math.round(result.power * this.#settings.rider.ftpW * intensity);
    this.#setNotice(
      plan,
      `Hard now: ${Math.round(HARD_NOW_S / 60)} min · ${targetPowerW} W`,
      'info',
    );
    this.#log.info('hard now', {
      source,
      atS: result.startS,
      targetPowerW,
      removedHardS: result.removedHardS,
      uses: result.plan.hardNowCount,
    });
    return { ok: true, targetPowerW };
  }

  #setNotice(plan: Plan, text: string, tone: 'info' | 'warn'): void {
    plan.notice = { text, tone, untilMs: this.#now() + HARD_NOW_NOTICE_MS };
    this.#republishWorkout();
  }

  /** Publishes the last live state again with the current workout extras (between ticks). */
  #republishWorkout(): void {
    const last = this.#lastLive;
    const plan = this.#plan;
    if (!last?.workout || !plan?.episode) return;
    const live: LiveState = {
      ...last,
      workout: { ...last.workout, episode: this.#episodeLive(plan, last.workout.started) },
    };
    this.#lastLive = live;
    this.#options.onLive(live);
  }

  #episodeLive(plan: Plan, started: boolean): EpisodeLive | undefined {
    const episode = plan.episode;
    if (!episode) return undefined;
    const runner = plan.runner;
    const intensity = runner?.currentIntensity ?? 1;
    const availability =
      started && runner
        ? hardNowAvailability(episode, runner.positionS)
        : { ok: false as const, message: 'Start the ride first.' };
    if (plan.notice && plan.notice.untilMs <= this.#now()) plan.notice = null;
    return {
      lengthS: episode.totalDurationS,
      revision: plan.revision,
      hardNow: availability.ok
        ? { available: true }
        : { available: false, reason: availability.message },
      hardNowTargetW: Math.round(
        EPISODE_PROFILES[episode.options.effort].hardNow * this.#settings.rider.ftpW * intensity,
      ),
      notice: plan.notice ? { text: plan.notice.text, tone: plan.notice.tone } : null,
    };
  }

  get selectedWorkout(): Workout | null {
    return this.#plan?.workout ?? null;
  }

  /**
   * Chooses the route for the next ride (null = none). Only while no ride is in progress.
   * Combines with a workout: in ERG segments the trainer holds the power and the route only
   * advances; otherwise the route's gradient drives the trainer and manual gradient changes
   * are ignored. The route stays selected after the ride.
   */
  selectRoute(track: RouteTrack | null, startM = 0): boolean {
    if (this.#session.state !== 'idle') return false;
    const before = this.#route?.track.id ?? null;
    if (this.#ghost && (!track || routeBaseId(track.id) !== this.#ghost.spec.routeId)) {
      this.#ghost = null;
    }
    if (this.#wind && (!track || track.id !== this.#wind.profile.routeId)) this.#clearWind();
    const start = track ? normalizeRouteStart(track, startM) : 0;
    this.#route = track
      ? {
          track,
          startM: start,
          offsetM: start,
          segment: 0,
          offsets: [start],
          jumps: 0,
          lastJumpM: null,
          sendNow: false,
          ramping: false,
          sent: null,
          lastLap: 1,
          finishedLogged: false,
        }
      : null;
    if (track) {
      this.#log.info(`route selected: ${track.name}`, {
        ...(start > 0 ? { startKm: round(start / 1000, 2) } : {}),
        id: track.id,
        distanceKm: round(track.totalDistanceM / 1000, 2),
        ascentM: Math.round(track.ascentM),
        loop: track.loop,
        stepM: round(track.stepM, 2),
        samples: track.count,
        difficulty: this.#difficulty(),
      });
    } else if (before) {
      this.#log.info('route cleared');
      // Back to a flat road the rider controls.
      this.#gradePercent = 0;
      this.#shifter.setGradient(0);
      this.#session.setGradient(0);
    }
    return true;
  }

  get selectedRoute(): RouteTrack | null {
    return this.#route?.track ?? null;
  }

  /**
   * The ghost to race on the selected route (null = none). Only while no ride is in progress;
   * the ghost only reads the ride (moving time, place on the route) and never changes the
   * recording, the trainer or points. Returns false when it cannot be set now.
   */
  setGhost(spec: GhostSpec | null): boolean {
    if (this.#session.state !== 'idle') return false;
    if (!spec) {
      if (this.#ghost) this.#log.info('ghost cleared');
      this.#ghost = null;
      return true;
    }
    const track = this.#route?.track;
    if (!track || routeBaseId(track.id) !== spec.routeId || spec.trace.distanceM.length < 2) {
      return false;
    }
    this.#ghost = { spec, race: this.#newGhostRace(spec, track) };
    this.#log.info('ghost set', {
      points: spec.trace.distanceM.length,
      fromKm: round((spec.trace.distanceM[0] ?? 0) / 1000, 2),
      toKm: round((spec.trace.distanceM.at(-1) ?? 0) / 1000, 2),
    });
    return true;
  }

  get ghost(): GhostSpec | null {
    return this.#ghost?.spec ?? null;
  }

  /**
   * Rides the selected route with a day's wind (null = without). Only while no ride is in
   * progress and only for the route the profile was built for (same id and length). The wind
   * changes speed and distance through the air resistance and what the trainer is told; the
   * ride is flagged as ridden with wind. Not used in a group ride. Returns false when refused.
   */
  setWind(spec: WindSpec | null): boolean {
    if (this.#session.state !== 'idle') return false;
    if (!spec) {
      if (this.#wind) this.#log.info('wind cleared');
      this.#clearWind();
      return true;
    }
    const track = this.#route?.track;
    if (
      !track ||
      track.id !== spec.profile.routeId ||
      Math.abs(track.totalDistanceM - spec.profile.totalDistanceM) > 1 + track.stepM
    ) {
      return false;
    }
    this.#wind = spec;
    this.#log.info('wind set', { day: spec.key, points: spec.profile.points.length });
    return true;
  }

  get wind(): WindSpec | null {
    return this.#wind;
  }

  /** The route's stored surroundings for the wind's shelter (null = open road everywhere). */
  setWindShelter(scenery: SceneryModel | null): void {
    this.#windShelter = scenery && this.#route?.track.id === scenery.routeId ? scenery : null;
  }

  #clearWind(): void {
    this.#wind = null;
    if (this.#windHead !== 0 || this.#windSent) {
      this.#windHead = 0;
      this.#session.setHeadwind(0);
      this.#shifter.setHeadwind(0);
      this.#windSent = null;
    }
  }

  /**
   * The wind for this tick: the day's wind at the rider's place, at rider height and along the
   * road, smoothed, into the physics and (rate-limited, × difficulty) to the trainer.
   */
  #driveWind(pos: RoutePosition | null): LiveWind | null {
    const w = this.#wind;
    const route = this.#route;
    const now = this.#now();
    const dt = Math.max(0, Math.min(1, (now - this.#windAt) / 1000));
    this.#windAt = now;
    if (!w || !route || !pos) return null;
    const rw = riderWind(w.profile, route.track, pos.distanceM, this.#windShelter);
    const active = this.#group === null;
    const target = active && !pos.finished ? rw.headMps : 0;
    if (this.#session.state === 'idle') this.#windHead = target;
    else this.#windHead += (target - this.#windHead) * (1 - Math.exp(-dt / WIND_SMOOTHING_S));
    this.#session.setHeadwind(this.#windHead);
    if (this.#session.state === 'riding' && active && Math.abs(this.#windHead) > 0.05) {
      this.#windUsed = true;
    }
    const felt = Math.round(((this.#windHead * this.#difficulty()) / 100) * 10) / 10;
    const sent = this.#windSent;
    const diff = sent ? Math.abs(felt - sent.mps) : Infinity;
    const since = sent ? now - sent.at : Infinity;
    if (
      diff > 0 &&
      ((diff >= WIND_SEND_STEP_MPS && since >= ROUTE_GRADE_MIN_INTERVAL_MS) ||
        (diff >= 0.1 && since >= ROUTE_GRADE_SETTLE_MS) ||
        sent === null)
    ) {
      this.#windSent = { mps: felt, at: now };
      // In ERG the shifter's sink drops the write, like the gradient's.
      this.#shifter.setHeadwind(felt);
    }
    return {
      headMps: this.#windHead,
      crossMps: active ? rw.crossMps : 0,
      relativeDeg: rw.relativeDeg,
      speed10Mps: rw.speed10Mps,
      fromDeg: rw.fromDeg,
      gustMps: rw.gustMps,
      tempC: rw.tempC,
      precipMm: rw.precipMm,
      code: rw.code,
      label: w.label,
      active,
    };
  }

  #newGhostRace(spec: GhostSpec, track: RouteTrack): GhostRace {
    return new GhostRace(
      spec.trace,
      { lengthM: track.totalDistanceM, loop: track.loop },
      spec.label,
    );
  }

  /**
   * Where the next ride starts on the selected route (m; 0 = the start). Only while no ride is
   * in progress (during a ride use jumpTo). Returns the start point in effect (wrapped on a
   * loop, kept short of the finish otherwise), or null without a route or while riding.
   */
  setRouteStart(distanceM: number): number | null {
    const route = this.#route;
    if (!route || this.#session.state !== 'idle') return null;
    const start = normalizeRouteStart(route.track, distanceM);
    route.startM = start;
    route.offsetM = start;
    route.finishedLogged = false;
    this.#log.info('route start point set', { startKm: round(start / 1000, 2) });
    return start;
  }

  /**
   * Moves the rider to another place on the route (docs/routes.md, "Choosing where to start, and jumping"). Before the ride
   * this sets the start point. During the ride (riding or paused) only the place on the route
   * changes: the ridden distance, time, energy and speed carry on; the new gradient reaches the
   * trainer at once and is eased in when the change is large (JUMP_RAMP_STEP); the recording
   * continues in a new route segment (a new lap in the FIT file). On a loop the current lap is
   * kept. Returns the place jumped to, or null without a route.
   */
  jumpTo(distanceM: number): number | null {
    const route = this.#route;
    if (!route) return null;
    if (this.#session.state === 'idle') return this.setRouteStart(distanceM);
    const track = route.track;
    const to = normalizeRouteStart(track, distanceM);
    const ridden = this.#distanceM;
    const from = positionAt(track, ridden, route.offsetM);
    const lapBase = track.loop ? (from.lap - 1) * track.totalDistanceM : 0;
    route.offsetM = lapBase + to - ridden;
    route.segment += 1;
    route.offsets.push(route.offsetM);
    route.jumps += 1;
    route.lastJumpM = to;
    route.sendNow = true;
    route.ramping = true;
    route.finishedLogged = false;
    // An event belongs to the road it came up on.
    this.#events?.withdraw();
    this.#groups?.withdraw();
    this.#log.info(`route jump to km ${round(to / 1000, 2)}`, {
      fromKm: round(from.distanceM / 1000, 2),
      toKm: round(to / 1000, 2),
      ridingKm: round(ridden / 1000, 2),
      jumps: route.jumps,
    });
    return to;
  }

  skipWorkoutSegment(): void {
    this.#plan?.runner?.skipSegment();
  }

  restartWorkoutSegment(): void {
    this.#plan?.runner?.back();
  }

  /** Scales all workout targets; returns the clamped factor in effect. */
  setWorkoutIntensity(factor: number): number {
    return this.#plan?.runner?.setIntensity(factor) ?? 1;
  }

  /**
   * Uses the held power-up (docs/power-ups.md). Returns false when there is none, the ride is
   * not running, or power-ups do not apply now (ERG step, FTP test, switched off).
   */
  usePowerUp(source: ShiftSource = 'ui'): boolean {
    if (this.#powerUps?.mode === 'rumble') return this.useItem(0, source);
    const engine = this.#powerUps;
    const kind = engine?.hand[0];
    const used = engine?.activate() ?? false;
    if (used && kind) this.#tally.used(kind);
    this.#log.info(used ? `power-up used: ${kind} (${source})` : `power-up not used (${source})`, {
      source,
      ...(used ? { kind } : { held: kind ?? null, blocked: this.#powerUpBlock() }),
    });
    return used;
  }

  /**
   * Rumble: uses the item in `slot` (0 = left button / P, 1 = right button / L). A boost or the
   * rain cape acts on this rider at once; a water bottle or the hornets go to their target
   * (resolved now from the latest positions) and are applied there; a mud puddle is dropped on
   * the road behind this rider. Returns false (the item stays) when it cannot be used now; in
   * a normal ride the left slot is the held power-up.
   */
  useItem(slot: number, source: ShiftSource = 'ui'): boolean {
    const engine = this.#powerUps;
    if (!engine) return false;
    if (engine.mode !== 'rumble') return slot === 0 ? this.usePowerUp(source) : false;
    const kind = engine.slots[slot] ?? null;
    const side = slot === 0 ? 'left' : 'right';
    if (!kind) {
      this.#log.info(`item not used: ${side} slot empty (${source})`, { source });
      return false;
    }
    if (kind === 'puddle' || kind === 'tacks') return this.#dropOnRoad(kind, slot, side, source);
    if (kind === 'rough') return this.#dropRough(slot, side, source);
    if (!isAttackKind(kind)) {
      const used = engine.activate(slot);
      if (used) this.#tally.used(kind);
      this.#log.info(used ? `item used: ${kind} (${side}, ${source})` : `item not used: ${kind}`, {
        source,
        ...(used ? {} : { note: engine.playNote(slot) }),
      });
      return used;
    }
    const group = this.#group;
    const target = resolveTarget(kind, group?.getRiders() ?? []);
    const note = engine.playNote(slot) ?? (target.ok ? null : target.note);
    if (!target.ok || note !== null || !group?.sendAttack) {
      this.#log.info(`item not used: ${kind} (${side}, ${source})`, { source, note });
      return false;
    }
    if (engine.spendItem(slot) === null) return false;
    const id = group.sendAttack(target.peerId, () => {
      // Re-sends carry the latest positions (same id, applied once).
      const now = group.getRiders().find((r) => r.peerId === target.peerId);
      const seen = now?.gapM ?? target.gapM;
      // How far ahead the target is (the dropped chain: how far behind).
      const gapM = Math.max(0, kind === 'chain' ? -seen : seen);
      return { kind, gapM, ...attackPosition(this.#race, now?.sameRoute ?? target.sameRoute) };
    });
    if (id === null) {
      engine.returnItem(kind);
      engine.noteOutgoing(kind, target.name, 'timeout', target.peerId);
      this.#log.info(`item not sent: ${kind} to ${target.name}`, { source });
      return false;
    }
    this.#attacks.set(id, { kind, target: target.name, targetId: target.peerId });
    this.#tally.used(kind);
    engine.noteOutgoing(kind, target.name, 'sent', target.peerId);
    this.#log.info(`item used: ${kind} at ${target.name} (${side}, ${source})`, {
      source,
      gapM: round(target.gapM, 1),
    });
    return true;
  }

  /**
   * Rumble: drops a mud puddle or (v3) tacks on the road behind this rider (a world object it
   * broadcasts, and alone decides whom it hits).
   */
  #dropOnRoad(kind: DropKind, slot: number, side: string, source: ShiftSource): boolean {
    const engine = this.#powerUps!;
    const note = engine.playNote(slot) ?? this.#dropNote(kind);
    if (note !== null || engine.spendItem(slot) === null) {
      this.#log.info(`item not used: ${kind} (${side}, ${source})`, { source, note });
      return false;
    }
    const ledger = kind === 'tacks' ? this.#tacks : this.#puddles;
    const id = ledger.drop(puddleDropAt(this.#race), this.#now());
    if (id === null) {
      engine.returnItem(kind);
      return false;
    }
    engine.noteOutgoing(kind, '', 'sent');
    this.#tally.used(kind);
    this.#log.info(`item used: ${kind} dropped (${side}, ${source})`, {
      source,
      ...(this.#race.route ? { routeM: round(this.#race.route.m, 0) } : {}),
    });
    return true;
  }

  /** Rumble (v3): lays a rough section behind this rider (its look seeded by who and when). */
  #dropRough(slot: number, side: string, source: ShiftSource): boolean {
    const engine = this.#powerUps!;
    const note = engine.playNote(slot) ?? this.#dropNote('rough');
    if (note !== null || engine.spendItem(slot) === null) {
      this.#log.info(`item not used: rough (${side}, ${source})`, { source, note });
      return false;
    }
    const variant = roughVariantFor(this.#group?.localPeerId ?? this.#roughSeed, this.#rough.count);
    const id = this.#rough.drop(roughDropAt(this.#race), variant, this.#now());
    if (id === null) {
      engine.returnItem('rough');
      return false;
    }
    engine.noteOutgoing('rough', ROUGH_LABEL[variant], 'sent');
    this.#tally.used('rough');
    this.#log.info(`item used: rough section laid (${side}, ${source})`, { source, variant });
    return true;
  }

  /** Why a puddle, tacks or a rough section cannot be dropped now (besides the engine), or null. */
  #dropNote(kind: DropKind | 'rough'): string | null {
    if (!this.#group) return 'Only in a group ride';
    const now = this.#now();
    if (kind === 'rough') {
      return this.#rough.live(now) >= MAX_LIVE_ROUGH
        ? `${MAX_LIVE_ROUGH} rough sections already down`
        : null;
    }
    const ledger = kind === 'tacks' ? this.#tacks : this.#puddles;
    if (ledger.live(now) >= MAX_LIVE_PUDDLES) {
      return `${MAX_LIVE_PUDDLES} ${kind === 'tacks' ? 'tacks' : 'puddles'} already down`;
    }
    return null;
  }

  /** Rumble: everything this rider has on the road, and what it watches there, goes. */
  #clearRoad(): void {
    this.#puddles.clear();
    this.#tacks.clear();
    this.#rough.clear();
    this.#watch.clear();
    this.#tackWatch.clear();
    this.#puddlesNear = [];
    this.#roughNear = [];
    this.#powerUps?.setTerrain(null);
  }

  /** Waves the effort challenge on offer away; false when there is none. */
  dismissPowerUpChallenge(): boolean {
    const had = this.#powerUps?.dismissChallenge() ?? false;
    if (had) this.#log.info('effort challenge dismissed');
    return had;
  }

  /**
   * Shorter pick-up spacing and challenge windows for the next ride (tests, simulation mode);
   * null for the defaults. Anything invalid falls back to the defaults (powerUpConfig).
   */
  setPowerUpTuning(tuning: unknown): void {
    this.#powerUpTuning = tuning ?? null;
  }

  // ───────────── quick events (docs/events.md) ─────────────

  /**
   * Quick events for this ride (before it, or during it with E): on, off, or null for what the
   * settings and the workout say. Over with the ride. Never on while they are off in Settings.
   */
  setEventsForRide(on: boolean | null): void {
    if (on === this.#eventsRide) return;
    this.#eventsRide = on;
    this.#log.info(`quick events for this ride: ${on === null ? 'default' : on ? 'on' : 'off'}`);
  }

  /** Whether quick events are switched on for this (or the next) ride. */
  get eventsOn(): boolean {
    if ((this.#settings.events?.frequency ?? 'off') === 'off') return false;
    return (
      this.#eventsRide ?? eventsOnByDefault(this.#settings.events, this.#plan?.workout.id ?? null)
    );
  }

  /** A press that dodges a pothole or a branch; false when there is nothing to dodge. */
  dodgeEvent(source: ShiftSource = 'ui'): boolean {
    const dodged = this.#events?.dodge() ?? false;
    if (dodged) this.#log.info(`quick event dodged (${source})`, { source });
    return dodged;
  }

  /** Timing and kinds of the quick events (tests, simulation mode); null for the defaults. */
  setEventTuning(tuning: unknown): void {
    this.#eventTuning = tuning ?? null;
  }

  #eventConfig() {
    const frequency = this.#settings.events?.frequency ?? 'off';
    return eventConfig(frequency === 'off' ? 'normal' : frequency, this.#eventTuning);
  }

  #eventsOff(workout: WorkoutLive | null): EventsOff | null {
    if ((this.#settings.events?.frequency ?? 'off') === 'off') return 'settings';
    if (this.#plan?.ftpTest) return 'test';
    const structured = workout !== null && !workout.finished;
    if (!this.eventsOn) return structured ? 'workout' : 'ride';
    if (this.#ergActive || (structured && workout.mode === 'erg')) return 'interval';
    return null;
  }

  /** Only reads the ride; the one thing it may touch is the race of a Rumble (missed events). */
  #driveEvents(
    ride: RideSnapshot,
    workout: WorkoutLive | null,
    route: RoutePosition | null,
    steering: number,
    powerUps: PowerUpLive | null,
  ): RideEventsLive | null {
    const events = this.#events;
    if (!events || ride.state === 'idle') return null;
    const model = this.#windShelter;
    if (this.#eventPlaces.of !== model)
      this.#eventPlaces = { of: model, places: eventPlaces(model) };
    events.setConfig(this.#eventConfig());
    if (Math.abs(steering) > 0.5) this.dodgeEvent('steering');
    const news = events.update({
      ...this.#roadMoment(ride, workout, route, powerUps),
      // Not while a simulated group is around, nor right after it.
      ...(ride.elapsedS < this.#quietAfter.group ? { busy: true } : {}),
      cadenceRpm: ride.cadenceRpm,
      ftpW: this.#settings.rider.ftpW,
      places: model ? this.#eventPlaces.places : null,
      off: this.#eventsOff(workout),
    });
    for (const n of news) {
      this.#log.info(`quick event ${n.type}: ${n.kind}`, {
        ...('target' in n && n.target !== null ? { target: n.target } : {}),
      });
      if (n.type === 'missed')
        // Protected, or not racing: then it costs nothing either.
        this.#eventCostM =
          this.#rumble && this.#powerUps?.loseMetres(MISSED_EVENT_LOSS_M) ? MISSED_EVENT_LOSS_M : 0;
    }
    return {
      ...events.toLive(this.eventsOn),
      ...(this.#eventCostM > 0 ? { missCostM: this.#eventCostM } : {}),
    };
  }

  // ───────────── drafting and simulated groups (docs/drafting.md) ─────────────

  /**
   * Simulated groups for this ride (before it, or during it with G): on, off, or null for the
   * default. Over with the ride. Never on while they are off in Settings.
   */
  setGroupsForRide(on: boolean | null): void {
    if (on === this.#groupsRide) return;
    this.#groupsRide = on;
    this.#log.info(
      `simulated groups for this ride: ${on === null ? 'default' : on ? 'on' : 'off'}`,
    );
  }

  /** Whether simulated groups are switched on for this (or the next) ride. */
  get groupsOn(): boolean {
    return groupsOnFor(this.#settings.drafting, this.#groupsRide, this.#plan !== null);
  }

  /** Timing and kinds of the simulated groups (tests, simulation mode); null for the defaults. */
  setGroupsTuning(tuning: unknown): void {
    this.#groupsTuning = tuning ?? null;
  }

  /** Takes the turn at the front a group offers, or declines it; false when none is offered. */
  answerTurn(yes: boolean, source: ShiftSource = 'ui'): boolean {
    const answered = this.#groups?.answerTurn(yes) ?? false;
    if (answered) this.#log.info(`turn at the front ${yes ? 'taken' : 'declined'} (${source})`);
    return answered;
  }

  /** Where the rider steers (metres right of the usual line), as the ride scene has it. */
  setSide(sideM: number): void {
    this.#sideM = Number.isFinite(sideM) ? Math.max(-2, Math.min(2, sideM)) : 0;
  }

  #groupsConfig() {
    const frequency = this.#settings.drafting?.groups ?? 'off';
    return groupsConfig(frequency === 'off' ? 'normal' : frequency, this.#groupsTuning);
  }

  #groupsOff(workout: WorkoutLive | null): GroupsOff | null {
    const d = this.#settings.drafting;
    if (!d?.enabled || d.groups === 'off') return 'settings';
    // Among real riders nobody rides along who only exists here.
    if (this.#group) return 'groupRide';
    if (this.#plan?.ftpTest) return 'test';
    const structured = workout !== null && !workout.finished;
    if (!this.groupsOn) return structured ? 'workout' : 'ride';
    if (this.#ergActive || (structured && workout.mode === 'erg')) return 'interval';
    return null;
  }

  /**
   * The draft for this tick, from where the others were at the last one: real riders of the group
   * ride as they are shown (extrapolated and smoothed, so a late packet does not jerk it), the
   * simulated group, and the ghost if the rider wants that. Smoothed into the physics and,
   * rate-limited, to the trainer. Without anyone ahead it is exactly 0 and nothing changes.
   */
  #driveDraft(): void {
    const now = this.#now();
    const dt = Math.max(0, Math.min(1, (now - this.#draftAt) / 1000));
    this.#draftAt = now;
    const state = this.#session.state;
    const s = this.#settings.drafting;
    if (state === 'idle') this.#draft = 0;
    else if (state === 'riding') {
      const givers: { of: NonNullable<DraftLive['behind']>; riders: Shelter[] }[] = [];
      const last = this.#lastLive;
      if (s?.enabled && last) {
        const side = this.#sideM;
        if (this.#group)
          givers.push({
            of: 'rider',
            riders: (last.group?.riders ?? [])
              .filter((r) => !r.stale && r.speedMps > 1)
              .map((r) => ({ gapM: r.gapM, asideM: -side })),
          });
        givers.push({ of: 'group', riders: this.#groups?.shelters(side) ?? [] });
        const g = last.ghost;
        if (s.ghost && g && g.status === 'racing' && g.aheadM !== null && g.speedMps > 1)
          givers.push({ of: 'ghost', riders: [{ gapM: g.aheadM, asideM: -side }] });
      }
      const speed = last?.ride.speedMps ?? 0;
      const all = givers.flatMap((g) => g.riders);
      const target = draftSaving(all, speed);
      let most = 0;
      for (const g of givers) {
        const v = draftSaving(g.riders, speed);
        if (v > most) {
          most = v;
          this.#draftBehind = g.of;
        }
      }
      // What it would be in line; of a group that is only passing, nobody expects a draft.
      const could = all.filter((r) => Math.abs((r.asideM ?? 0) + this.#sideM) < 0.6);
      this.#outOfLine =
        target < DRAFT_SHOWN &&
        draftSaving(
          could.map((r) => ({ gapM: r.gapM })),
          speed,
        ) >
          2 * DRAFT_SHOWN;
      this.#draft += (target - this.#draft) * (1 - Math.exp(-dt / DRAFT_SMOOTHING_S));
      if (target === 0 && this.#draft < 0.01) this.#draft = 0;
    }
    if (this.#draft === 0) this.#draftBehind = null;
    this.#session.setDraft(this.#draft);
    const felt = Math.round(this.#draft * 100) / 100;
    const diff = Math.abs(felt - this.#draftSent.saving);
    const since = now - this.#draftSent.at;
    if (
      (diff >= DRAFT_SEND_STEP - 1e-9 && since >= ROUTE_GRADE_MIN_INTERVAL_MS) ||
      (diff >= 0.01 - 1e-9 && since >= ROUTE_GRADE_SETTLE_MS)
    ) {
      this.#draftSent = { saving: felt, at: now };
      // In ERG the shifter's sink drops the write, like the gradient's.
      this.#shifter.setDraft(felt);
    }
  }

  #draftLive(ride: RideSnapshot): DraftLive | null {
    const saving = this.#session.draft;
    if (ride.state === 'idle' || (saving === 0 && !this.#outOfLine)) return null;
    const air = ride.speedMps + this.#session.headwindMps;
    const { timeS, distanceM } = this.#session.drafted;
    return {
      saving: round(saving, 3),
      savedW: Math.max(
        0,
        Math.round(windResistanceKgM(this.#bike()) * saving * air * Math.abs(air) * ride.speedMps),
      ),
      behind: this.#draftBehind,
      timeS: Math.round(timeS),
      distanceM: Math.round(distanceM),
      ...(this.#outOfLine ? { outOfLine: true } : {}),
    };
  }

  /** The simulated groups: they only read the ride; their riders shelter it (#driveDraft). */
  #driveGroups(
    ride: RideSnapshot,
    workout: WorkoutLive | null,
    route: RoutePosition | null,
    powerUps: PowerUpLive | null,
  ): PassingLive | null {
    const groups = this.#groups;
    if (!groups || ride.state === 'idle') return null;
    groups.setConfig(this.#groupsConfig());
    if (this.#events?.present) this.#quietAfter.event = ride.elapsedS + ROAD_QUIET_S;
    const news = groups.update({
      ...this.#roadMoment(ride, workout, route, powerUps),
      ...(ride.elapsedS < this.#quietAfter.event ? { busy: true } : {}),
      headwindMps: this.#session.headwindMps,
      ftpW: this.#settings.rider.ftpW,
      bike: this.#bike(),
      sideM: this.#sideM,
      off: this.#groupsOff(workout),
      turns: this.#settings.drafting?.turns !== false,
    });
    if (groups.present) this.#quietAfter.group = ride.elapsedS + ROAD_QUIET_S;
    for (const n of news)
      this.#log.info(`simulated group: ${n.type}`, {
        ...(n.type === 'coming' ? { kind: n.kind, size: n.size, from: n.from } : {}),
        atS: Math.round(ride.elapsedS),
      });
    return groups.toLive(this.groupsOn);
  }

  // ───────────── drink and eat reminders (docs/reminders.md) ─────────────

  /** The rider has seen the reminder; false when there is none. */
  dismissReminder(source: ShiftSource = 'ui'): boolean {
    const had = this.#reminders?.dismiss() ?? false;
    if (had) {
      this.#log.info(`reminder dismissed (${source})`);
      const last = this.#lastLive;
      if (last?.reminders?.active) {
        this.#lastLive = { ...last, reminders: { active: null } };
        this.#options.onLive(this.#lastLive);
      }
    }
    return had;
  }

  // ───────────── the card that A, B and the d-pad are for (shared/prompt.ts) ─────────────

  #isPromptOpen(id: PromptId): boolean {
    switch (id) {
      case 'event':
        return this.#events?.wantsButton ?? false;
      case 'turn':
        return this.#groups?.asking ?? false;
      case 'challenge':
        return this.#powerUps?.challengeOpen ?? false;
      case 'reminder':
        return this.#reminders?.present ?? false;
    }
  }

  /** The most urgent open card. A new one starts on its first choice. */
  #activePrompt(): PromptLive | null {
    const id = PROMPT_ORDER.find((p) => this.#isPromptOpen(p));
    if (!id) {
      this.#promptAt = null;
      return null;
    }
    if (this.#promptAt?.id !== id) this.#promptAt = { id, index: 0 };
    return { id, choice: PROMPT_CHOICES[id]?.[this.#promptAt.index] ?? null };
  }

  /**
   * Answers the card of the moment, from the controller or the keyboard. False when there is none,
   * or when it has no use for this input: then a button does its own job.
   */
  promptInput(input: PromptInput, source: ShiftSource = 'ui'): boolean {
    const prompt = this.#activePrompt();
    if (!prompt || !this.#answerPrompt(prompt, input, source)) return false;
    // Seen at once, not only with the next tick.
    const last = this.#lastLive;
    if (last) {
      this.#lastLive = { ...last, prompt: this.#activePrompt() };
      this.#options.onLive(this.#lastLive);
    }
    return true;
  }

  #answerPrompt({ id, choice }: PromptLive, input: PromptInput, source: ShiftSource): boolean {
    if (input === 'left' || input === 'right') {
      const choices = PROMPT_CHOICES[id];
      const at = this.#promptAt;
      if (!choices || !at) return false;
      const index = at.index + (input === 'left' ? -1 : 1);
      this.#promptAt = { id, index: Math.max(0, Math.min(choices.length - 1, index)) };
      return true;
    }
    switch (id) {
      case 'event':
        return input === 'confirm' && this.dodgeEvent(source);
      case 'turn':
        return this.answerTurn(input === 'confirm' && choice === 'yes', source);
      case 'challenge':
        // It is accepted by riding: "confirm" must not put it away.
        return input === 'decline' && this.dismissPowerUpChallenge();
      case 'reminder':
        return this.dismissReminder(source);
    }
  }

  /** Intervals and timing of the reminders (tests, simulation mode); null for the defaults. */
  setReminderTuning(tuning: unknown): void {
    this.#reminderTuning = tuning ?? null;
  }

  /**
   * Only reads the ride. After events and groups, so that it waits for what they just began. They
   * do not wait for a reminder: a group that came later would be another ride.
   */
  #driveReminders(
    ride: RideSnapshot,
    workout: WorkoutLive | null,
    powerUps: PowerUpLive | null,
    passing: PassingLive | null,
  ): RemindersLive | null {
    const reminders = this.#reminders;
    if (!reminders || ride.state === 'idle') return null;
    const inWorkout = !!workout?.started && !workout.finished;
    const group = passing?.active;
    const came = reminders.update({
      riding: ride.state === 'riding',
      elapsedS: ride.elapsedS,
      clockS: this.#now() / 1000,
      carbG: this.#session.energy().carbG,
      busy:
        this.#roadMoment(ride, workout, null, powerUps).busy ||
        !!this.#events?.present ||
        (!!group && groupCard(group, true) !== null) ||
        (inWorkout &&
          (workout.segmentElapsedS < STEP_SETTLE_S ||
            (workout.next !== undefined && workout.segmentRemainingS < STEP_AHEAD_S))),
      hold: inWorkout && this.#ftpEffortEnds(workout),
      drinkOnly: inWorkout && !!this.#plan?.ftpTest,
    });
    if (came)
      this.#log.info(`reminder: ${came.kinds.join(' and ')}`, { atS: Math.round(ride.elapsedS) });
    return { active: reminders.toLive() };
  }

  /**
   * The part of an FTP test that must not be disturbed: the last minutes of the 20-minute effort,
   * and the whole ramp, as nobody knows which of its minutes is the last.
   */
  #ftpEffortEnds(workout: WorkoutLive): boolean {
    const test = this.#plan?.ftpTest;
    if (!test) return false;
    const { startS, endS } = ftpTestEffortWindow(test);
    const fromS = test.openEnded ? startS : endS - FTP_EFFORT_QUIET_S;
    return workout.elapsedS >= fromS && workout.elapsedS < endS;
  }

  /** What the road looks like for events and groups alike. */
  #roadMoment(
    ride: RideSnapshot,
    workout: WorkoutLive | null,
    route: RoutePosition | null,
    powerUps: PowerUpLive | null,
  ): RoadMoment {
    const track = this.#route?.track;
    return {
      riding: ride.state === 'riding',
      elapsedS: ride.elapsedS,
      distanceM: ride.distanceM,
      speedMps: ride.speedMps,
      powerW: ride.powerW,
      gradePercent: ride.gradePercent,
      route:
        track && route
          ? { distanceM: route.distanceM, lengthM: track.totalDistanceM, loop: track.loop }
          : null,
      section:
        workout?.started && !workout.finished && workout.mode === 'free'
          ? { elapsedS: workout.segmentElapsedS, remainingS: workout.segmentRemainingS }
          : null,
      busy:
        this.#countdown !== null ||
        !!powerUps?.challenge ||
        !!powerUps?.rumble?.hit ||
        !!powerUps?.rumble?.terrain,
    };
  }

  /** The rules this rider sends as the host of a group ride; null as a guest or alone. */
  setGroupRules(rules: GroupRules | null): void {
    this.#hostRules = rules;
  }

  shift(delta: number, source: ShiftSource = 'ui'): void {
    const before = this.#shifter.gear;
    this.#shifter.shift(delta);
    const after = this.#shifter.gear;
    this.#log.info(`gear ${before} → ${after} (${source})`, {
      delta,
      source,
      gearCount: this.#shifter.gearCount,
      ...(before === after ? { atLimit: true } : {}),
    });
  }

  /**
   * Brake from outside the controller (the keyboard), 0 … 1. Combined with
   * the levers: the stronger brake wins. Slows the virtual bike only.
   */
  setBrake(fraction: number, source: ShiftSource = 'keyboard'): void {
    const next = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
    if (next === this.#manualBrake) return;
    this.#manualBrake = next;
    this.#log.debug(next > 0 ? `brake on (${source})` : `brake off (${source})`, {
      braking: next,
      source,
    });
  }

  /** Manual gradient. Ignored (returns false) while a route sets the gradient. */
  setGradient(gradePercent: number): boolean {
    if (this.#route) {
      const d = this.#routeLimit.take('manual-gradient');
      if (d.allowed) this.#log.debug('manual gradient ignored: a route sets the gradient');
      return false;
    }
    this.#gradePercent = Math.max(-15, Math.min(20, gradePercent));
    this.#shifter.setGradient(this.#gradePercent);
    this.#session.setGradient(this.#gradePercent);
    return true;
  }

  /**
   * Start / Resume as the rider asks for it (buttons, Space, the controller): with a countdown
   * set (Settings.ride.countdownS) the ride starts or resumes when it reaches zero; asked again
   * while any countdown runs (also a group's), the countdown is cancelled instead.
   */
  requestStart(): StartRequest {
    if (this.#countdown) {
      this.cancelCountdown();
      return 'cancelled';
    }
    const state = this.#session.state;
    if (state === 'riding') return 'ignored';
    const seconds = this.#settings.ride?.countdownS ?? 0;
    if (seconds <= 0) {
      this.start();
      return 'started';
    }
    this.#beginCountdown(state === 'paused' ? 'resume' : 'start', seconds * 1000);
    return 'counting';
  }

  /** Start/pause as one action (Space, the controller's start/pause button). */
  toggleStartPause(): StartRequest | 'paused' {
    if (this.#session.state === 'riding') {
      this.pause();
      return 'paused';
    }
    return this.requestStart();
  }

  /**
   * A synchronised group start in `ms` milliseconds: replaces a local countdown (they never
   * stack) and starts the ride at zero without a countdown of its own. Only before a ride.
   */
  startGroupCountdown(ms: number): boolean {
    if (this.#session.state !== 'idle') return false;
    if (!(ms > 0)) {
      this.start();
      return true;
    }
    this.#beginCountdown('group', ms);
    return true;
  }

  /** Stops a running countdown; nothing starts. Returns whether one was running. */
  cancelCountdown(): boolean {
    const countdown = this.#countdown;
    if (!countdown) return false;
    this.#countdown = null;
    this.#log.info(`${countdown.kind} countdown cancelled`);
    this.#republish();
    return true;
  }

  /** The running countdown, as shown (null when none runs). */
  get countdown(): RideCountdown | null {
    const c = this.#countdown;
    if (!c) return null;
    const remainingS = Math.max(0, Math.round((c.endsAt - this.#now()) / 10) / 100);
    return { kind: c.kind, remainingS, totalS: c.totalS };
  }

  #beginCountdown(kind: RideCountdown['kind'], ms: number): void {
    this.#countdown = { kind, endsAt: this.#now() + ms, totalS: Math.ceil(ms / 1000) };
    this.#log.info(`${kind} countdown`, { seconds: Math.ceil(ms / 1000) });
    this.#republish();
  }

  /** Publishes the last live state again with the current countdown (no tick, no advance). */
  #republish(): void {
    const last = this.#lastLive;
    if (!last) return;
    const live: LiveState = { ...last };
    delete live.countdown;
    const countdown = this.countdown;
    if (countdown) live.countdown = countdown;
    this.#lastLive = live;
    this.#options.onLive(live);
  }

  /** Starts (or resumes) the ride now, without a countdown. */
  start(): void {
    this.#countdown = null;
    if (this.#session.state === 'paused') {
      this.#session.resume();
      this.#log.info('ride resumed');
    } else if (this.#session.state === 'idle') {
      this.#options.onRideStart?.();
      this.#log.info('ride started', {
        workout: this.#plan?.workout.name ?? null,
        route: this.#route?.track.name ?? null,
        ftpTest: this.#plan?.ftpTest?.kind ?? null,
        trainer: this.#devices.trainer?.state ?? 'none',
        heartRate: this.#devices.heartRate?.state ?? 'none',
        controller: this.#devices.controller?.state ?? 'none',
      });
      this.#lastSegment = '';
      this.#tally = new RecapTally();
      this.#session = this.#newSession(this.#plan?.workout.name ?? this.#route?.track.name);
      this.#distanceM = 0;
      const route = this.#route;
      if (route) {
        route.offsetM = route.startM;
        route.segment = 0;
        route.offsets = [route.startM];
        route.jumps = 0;
        route.lastJumpM = null;
        route.lastLap = positionAt(route.track, 0, route.startM).lap;
        route.finishedLogged = false;
        const track = route.track;
        // Samples carry the place on the route (offset + ridden) and the segment, read live so a
        // jump shows from the next sample on.
        this.#session.setPositionSource((d) => {
          const p = pointAt(track, route.offsetM + d);
          return { lat: p.lat, lon: p.lon, altitudeM: p.elevationM, segment: route.segment };
        });
        // The saved ride names its route and where each segment started (docs/ghost.md).
        this.#windUsed = false;
        this.#session.setRouteSource(() => ({
          id: routeBaseId(track.id),
          lengthM: track.totalDistanceM,
          loop: track.loop,
          offsetsM: route.offsets,
          // Ridden with a day's wind: compared only with rides of the same conditions.
          ...(this.#windUsed && this.#wind
            ? { weather: { key: this.#wind.key, label: this.#wind.label } }
            : {}),
        }));
        if (this.#ghost) this.#ghost.race = this.#newGhostRace(this.#ghost.spec, track);
      }
      this.#session.start();
      this.#powerUps = this.#newPowerUps();
      this.#events = new RideEvents({
        seed: eventSeed(this.#session.id),
        config: this.#eventConfig(),
        bests: this.#options.eventBests ?? null,
        routeId: route ? routeBaseId(route.track.id) : null,
      });
      this.#groups = new PassingGroups({
        seed: eventSeed(this.#session.id, 'groups'),
        config: this.#groupsConfig(),
      });
      this.#reminders = new Reminders(
        this.#settings.reminders ?? DEFAULT_REMINDERS,
        reminderConfig(this.#reminderTuning),
      );
      this.#quietAfter = { event: 0, group: 0 };
      this.#lastAutosaveAt = this.#now();
      if (this.#plan) {
        this.#plan.runner = new WorkoutRunner(this.#plan.workout, {
          ftpW: this.#settings.rider.ftpW,
        });
        this.#plan.applied = null;
        this.#plan.endedEarly = false;
        this.#plan.lastFailureCheckS = 0;
      }
    }
  }

  /** Pauses at once; a running countdown is cancelled instead. */
  pause(): void {
    if (this.cancelCountdown()) return;
    if (this.#session.state === 'riding') this.#log.info('ride paused');
    this.#session.pause();
  }

  /** Ends the ride and saves it. Returns null if it was too short to keep. */
  async finish(): Promise<FinishedRide | null> {
    this.#countdown = null;
    if (this.#session.state === 'idle') {
      this.#republish();
      return null;
    }
    const ride = this.#session.finish();
    const plan = this.#plan;
    const powerUps = this.#powerUps?.toLive() ?? null;
    this.#powerUps = null;
    const events = this.#events;
    this.#events = null;
    this.#eventCostM = 0;
    this.#eventsRide = null;
    this.#reminders = null;
    const groups = this.#groups;
    this.#groups = null;
    this.#groupsRide = null;
    this.#outOfLine = false;
    const ghost = this.#ghost?.race.result() ?? null;
    const routeName = this.#route?.track.name ?? null;
    if (this.#ghost && this.#route) {
      this.#ghost.race = this.#newGhostRace(this.#ghost.spec, this.#route.track);
    }
    this.#session = this.#newSession();
    this.#distanceM = 0;
    // The next ride starts at the chosen start point again.
    if (this.#route) {
      this.#route.offsetM = this.#route.startM;
      this.#route.jumps = 0;
      this.#route.lastJumpM = null;
      this.#route.segment = 0;
      this.#route.offsets = [this.#route.startM];
    }
    // The workout is done with; the next ride is a free ride unless one is chosen again.
    this.#plan = null;
    this.#shifter.resync(); // leave ERG: back to the simulated road
    // Publish the finished (idle) state at once: the summary, shown as soon as the ride is
    // saved, must not see a ride (or a countdown) still in progress from the last tick.
    if (this.#lastLive) this.tick();
    const last = ride.samples.at(-1);
    const avg =
      ride.samples.length > 0
        ? Math.round(ride.samples.reduce((a, x) => a + x.powerW, 0) / ride.samples.length)
        : null;
    // Coarse summary only (docs/diagnostics.md): no samples, no timestamps.
    this.#log.info('ride finished', {
      samples: ride.samples.length,
      durationMin: last ? Math.round(last.elapsedS / 6) / 10 : 0,
      distanceKm: last ? Math.round(last.distanceM / 100) / 10 : 0,
      avgPowerW: avg,
      kept: ride.samples.length >= MIN_RIDE_SAMPLES,
      workout: plan?.workout.name ?? null,
      route: this.#route?.track.name ?? null,
    });
    if (ghost) {
      this.#log.info('ghost race finished', {
        gapS: ghost.gapS === null ? null : round(ghost.gapS, 1),
        complete: ghost.complete,
        splits: ghost.splits.length,
      });
    }
    if (ride.samples.length < MIN_RIDE_SAMPLES) return null;
    ride.recap = this.#recapOf(ride, {
      plan,
      powerUps,
      ghost,
      routeName,
      events,
      groups,
    });
    await this.#options.saveRide(ride, true);
    return {
      ride,
      ghost,
      events:
        events && events.seen > 0
          ? {
              seen: events.seen,
              made: events.made,
              bestStreak: events.bestStreak,
              points: events.points,
            }
          : null,
      groups:
        groups && groups.joined > 0
          ? {
              joined: groups.joined,
              pulls: groups.pulls,
              longestS: Math.round(groups.longestS),
            }
          : null,
      ftpTest: plan?.ftpTest ? this.#evaluateFtpTest(plan.ftpTest, ride) : null,
      powerUps: powerUps
        ? {
            raceOffsetM: powerUps.raceOffsetM,
            picked: powerUps.picked,
            used: powerUps.used,
            ...(powerUps.rumble
              ? {
                  mode: 'rumble' as const,
                  gainM: powerUps.rumble.gainM,
                  lossM: powerUps.rumble.lossM,
                }
              : {}),
          }
        : null,
    };
  }

  /** The recap block of the ride just finished (docs/wrap.md); never throws. */
  #recapOf(
    ride: RecordedRide,
    at: {
      plan: Plan | null;
      powerUps: PowerUpLive | null;
      ghost: GhostResult | null;
      routeName: string | null;
      events: RideEvents | null;
      groups: PassingGroups | null;
    },
  ): RideRecap {
    let extras: ReturnType<NonNullable<RideControllerOptions['rideRecap']>> = null;
    try {
      extras = this.#options.rideRecap?.() ?? null;
    } catch (err) {
      this.#log.warn('recap extras failed', { error: String(err) });
    }
    const minutes = Math.round((ride.samples.at(-1)?.elapsedS ?? 0) / 60);
    const plan = at.plan;
    const offset =
      this.#options.utcOffsetMin ?? ((ms: number) => -new Date(ms).getTimezoneOffset());
    return buildRecap({
      utcOffsetMin: offset(ride.startedAt),
      routeName: at.routeName,
      workout: plan
        ? { kind: plan.ftpTest ? 'ftpTest' : plan.episode ? 'episode' : 'workout', minutes }
        : null,
      ghost: at.ghost ? { gapS: at.ghost.gapS, complete: at.ghost.complete } : null,
      powerUps: at.powerUps
        ? {
            picked: at.powerUps.picked,
            used: at.powerUps.used,
            rumble: at.powerUps.rumble !== undefined,
          }
        : null,
      events: at.events
        ? {
            seen: at.events.seen,
            made: at.events.made,
            bestStreak: at.events.bestStreak,
            kinds: Object.fromEntries([...at.events.kinds].map(([k, n]) => [k, n.made])),
          }
        : null,
      drafting: ride.drafting
        ? {
            ...ride.drafting,
            groups: at.groups?.joined ?? 0,
            pulls: at.groups?.pulls ?? 0,
            longestS: Math.round(at.groups?.longestS ?? 0),
          }
        : null,
      tally: this.#tally,
      cheers: extras?.cheers ?? null,
      chalkPassed: extras?.chalkPassed ?? 0,
      company: extras?.company ?? null,
    });
  }

  /** Advances the ride and publishes the live state. */
  tick(): LiveState {
    // A countdown that reached zero starts (or resumes) the ride before this tick's advance,
    // so time and distance count from zero; until then nothing advances or is recorded.
    if (this.#countdown && this.#now() >= this.#countdown.endsAt) this.start();
    this.#session.setGear(this.#shifter.gear, this.#shifter.gearCount);
    const routePosition = this.#driveRoute();
    const wind = this.#driveWind(routePosition);
    this.#session.setGradient(this.#gradePercent);
    this.#driveDraft();
    const levers = leverOutput(this.#paddles, this.#settings.shifting.levers);
    const steering = combineSteering(levers, this.#buttonSteering());
    const braking = Math.max(levers.braking, this.#manualBrake);
    this.#logLevers(levers, steering, braking);
    this.#session.setBrake(braking);
    const ride = this.#session.tick();
    this.#distanceM = ride.distanceM;
    const now = this.#now();
    const workout = this.#driveWorkout(ride);
    const mode = this.groupMode;
    const wasRumble = this.#rumble;
    this.#rumble = mode === 'rumble';
    if (wasRumble && !this.#rumble) {
      // Back to a normal ride: puddles dry up at once, nothing is claimed any more.
      this.#clearRoad();
    }
    this.#powerUps?.setMode(mode);
    const driven = this.#drivePowerUps(ride, workout, braking, routePosition);

    if (ride.state !== 'idle' && now - this.#lastAutosaveAt >= AUTOSAVE_INTERVAL_MS) {
      this.#lastAutosaveAt = now;
      this.#options.saveRide(this.#session.toRecordedRide(), false).catch((err: unknown) => {
        this.#log.error('autosave failed', { error: err });
        this.#options.onError?.(`Autosave failed: ${String(err)}`);
      });
    }

    const track = this.#route?.track;
    const routeM =
      track && this.#route
        ? positionAt(track, ride.distanceM, this.#route.offsetM).distanceM
        : null;
    this.#race = {
      distanceM: ride.distanceM,
      offsetM: driven?.raceOffsetM ?? 0,
      route:
        track && routeM !== null
          ? {
              id: routeBaseId(track.id),
              m: routeM,
              lengthM: track.totalDistanceM,
              loop: track.loop,
            }
          : null,
    };
    this.#drivePuddles();
    const powerUps = this.#withTargets(driven);
    const events = this.#driveEvents(ride, workout, routePosition, steering, powerUps);
    const passing = this.#driveGroups(ride, workout, routePosition, powerUps);
    const reminders = this.#driveReminders(ride, workout, powerUps, passing);
    const draft = this.#draftLive(ride);
    const prompt = this.#activePrompt();
    this.#group?.setLocalState({
      name: this.#settings.rider.name,
      distanceM: ride.distanceM,
      speedMps: ride.speedMps,
      powerW: ride.powerW,
      cadenceRpm: ride.cadenceRpm,
      heartRateBpm: ride.heartRateBpm,
      gear: ride.gear,
      ...(powerUps && powerUps.raceOffsetM > 0 ? { raceOffsetM: powerUps.raceOffsetM } : {}),
      ...(this.#hostRules ? { rules: this.#hostRules } : {}),
      items: itemsWire(
        powerUps,
        this.#rumble,
        ride.state === 'riding',
        this.#rumble ? this.#puddles.wire(now) : [],
        this.#rumble ? { tacks: this.#tacks.wire(now), rough: this.#rough.wire(now) } : {},
      ),
      // Riders on the same route are placed by where they are on it (docs/routes.md).
      ...(track && routeM !== null
        ? {
            route: {
              id: routeBaseId(track.id),
              m: routeM,
            },
            routeShape: { lengthM: track.totalDistanceM, loop: track.loop },
          }
        : {}),
    });

    const live: LiveState = {
      ride,
      devices: {
        trainer: status(this.#devices.trainer),
        heartRate: status(this.#devices.heartRate),
        controller: status(this.#devices.controller),
      },
      group: this.#group
        ? {
            roomCode: this.#group.roomCode,
            riders: this.#group.getRiders(),
            ...(this.#rumble ? { mode } : {}),
          }
        : null,
      localName: this.#settings.rider.name,
      workout,
      steering,
      braking,
      ...(this.#route ? { route: routePosition, routeControl: this.#routeControl() } : {}),
      ...(powerUps ? { powerUps } : {}),
      ...(events ? { events } : {}),
      ...(passing ? { passing } : {}),
      ...(reminders ? { reminders } : {}),
      ...(prompt ? { prompt } : {}),
      ...(draft ? { draft } : {}),
      ...(ride.state !== 'idle' ? { energy: liveEnergy(this.#session.energy()) } : {}),
      ...(this.#ghost && this.#route ? { ghost: this.#driveGhost(ride) } : {}),
      ...(wind ? { wind } : {}),
    };
    const countdown = this.countdown;
    if (countdown) live.countdown = countdown;
    this.#lastLive = live;
    this.#options.onLive(live);
    return live;
  }

  /** The ghost's race for this tick: it only reads the ride's moving time and place. */
  #driveGhost(ride: RideSnapshot): GhostLive | null {
    const ghost = this.#ghost;
    const route = this.#route;
    if (!ghost || !route) return null;
    return ghost.race.update({
      state: ride.state,
      elapsedS: ride.elapsedS,
      routeM: route.offsetM + ride.distanceM,
      jumps: route.jumps,
    });
  }

  dispose(): void {
    for (const kind of ['trainer', 'heartRate', 'controller'] as const) this.setDevice(kind, null);
  }

  /**
   * Rumble: adds, per aimed item, whom it would hit now or why it waits (the engine knows the
   * rider, the controller knows the group), why a puddle cannot be dropped, and the puddles on
   * the road around this rider.
   */
  #withTargets(pu: PowerUpLive | null): PowerUpLive | null {
    const c = pu?.rumble;
    if (!pu || !c) return pu;
    const riders = this.#group?.getRiders() ?? [];
    const slotNotes = [...c.slotNotes];
    const slotTargets = [...c.slotTargets];
    c.slots.forEach((kind, i) => {
      if (!kind || slotNotes[i] !== null) return;
      if (kind === 'puddle' || kind === 'tacks' || kind === 'rough') {
        slotNotes[i] = this.#dropNote(kind);
        return;
      }
      if (!isAttackKind(kind)) return;
      const t = resolveTarget(kind, riders);
      if (t.ok) slotTargets[i] = t.name;
      else slotNotes[i] = t.note;
    });
    const canActivate = c.slots.some((k, i) => k !== null && slotNotes[i] === null);
    return {
      ...pu,
      canActivate,
      rumble: { ...c, slotNotes, slotTargets, puddles: this.#puddlesNear, rough: this.#roughNear },
    };
  }

  /**
   * Rumble: watches the others' puddles; one this rider just rode through is claimed from its
   * dropper (who decides whom it hits) — unless a hit could not land now (protected, paused,
   * ERG): then the rider rolls through and the puddle stays for the next one.
   */
  #drivePuddles(): void {
    const group = this.#group;
    const engine = this.#powerUps;
    if (!this.#rumble || !group || !engine) {
      this.#puddlesNear = [];
      this.#roughNear = [];
      engine?.setTerrain(null);
      return;
    }
    const all = group.getRiders();
    const riders = all.filter(inRace);
    const me = puddleRace(this.#race);
    const now = this.#now();
    const name = this.#settings.rider.name;
    const near: PuddleLive[] = [];
    for (const [kind, watch, ledger] of [
      ['puddle', this.#watch, this.#puddles],
      ['tacks', this.#tackWatch, this.#tacks],
    ] as const) {
      const seen = watch.update(riders, me);
      for (const c of seen.crossed) {
        const blocked = engine.hitCheck();
        if (blocked !== null || !group.claimPuddle) {
          this.#log.info(`rode through ${c.dropperName}’s ${kind}: ${blocked ?? 'no group'}`);
          continue;
        }
        const at = c.puddle;
        const id = group.claimPuddle(c.dropper, () => ({
          puddle: at.id,
          raceM: claimPosition(at, puddleRace(this.#race)),
          ...(at.routeId ? { routeId: at.routeId } : {}),
        }));
        if (id !== null) this.#claims.set(id, { dropperName: c.dropperName, kind });
        this.#log.info(`rode through ${c.dropperName}’s ${kind}: claimed`, { sent: id !== null });
      }
      near.push(...puddlesLive(seen.near, ledger.wire(now), this.#race, name, kind));
    }
    this.#puddlesNear = near.sort((a, b) => Math.abs(a.aheadM) - Math.abs(b.aheadM));
    // Rough sections: everyone finds out for itself whether it rides on one (no claims).
    const road = roughLive(all, this.#rough.wire(now), this.#race, name);
    this.#roughNear = road.rough;
    this.#setTerrain(road.terrain);
  }

  /** Tells the engine about the rough road under this rider (logged when it changes). */
  #setTerrain(terrain: { variant: RoughVariant; by: string } | null): void {
    const engine = this.#powerUps;
    if (!engine) return;
    const before = engine.toLive().rumble?.terrain ?? null;
    engine.setTerrain(terrain);
    if ((before?.variant ?? null) !== (terrain?.variant ?? null)) {
      this.#log.info(terrain ? `rough section: ${terrain.variant}` : 'rough section: off');
    }
  }

  /** Rumble: an attack aimed at this rider (already checked by the group link). */
  #onAttack(attack: IncomingAttack): AttackVerdict {
    const engine = this.#powerUps;
    if (!engine || engine.mode !== 'rumble' || !this.#rumble) return 'unavailable';
    const refusal = checkAttack(attack, this.#race, this.#group?.getRiders() ?? []);
    if (refusal) {
      this.#log.warn(`rumble attack refused: ${refusal}`, { kind: attack.kind });
      return 'refused';
    }
    const result = engine.receiveHit(attack.kind as PowerUpKind, attack.fromName);
    if (result === 'hit') this.#tally.took();
    this.#log.info(`rumble attack ${result}: ${attack.kind}`, {
      raceOffsetM: round(engine.raceOffsetM, 1),
    });
    return result;
  }

  /** Rumble: the target answered (or did not): an item that could not land comes back. */
  #onAttackResult(o: AttackOutcomeEvent): void {
    const sent = this.#attacks.get(o.id);
    if (!sent) return;
    this.#attacks.delete(o.id);
    const engine = this.#powerUps;
    if (!engine) return;
    if (o.result !== 'hit' && o.result !== 'blocked') {
      engine.returnItem(sent.kind);
      this.#tally.returned(sent.kind);
    }
    if (o.result === 'hit') this.#tally.gave();
    engine.noteOutgoing(sent.kind, sent.target, o.result, sent.targetId);
    this.#log.info(`item ${sent.kind} at ${sent.target}: ${o.result}`);
  }

  /**
   * Rumble: someone claims they rode through one of this rider's puddles. This rider alone
   * decides (PuddleLedger): the first plausible claim is the puddle's one hit.
   */
  #onClaim(claim: IncomingClaim): ClaimVerdict {
    if (!this.#rumble) return 'gone';
    const kind: DropKind = this.#tacks.has(claim.puddle) ? 'tacks' : 'puddle';
    const ledger = kind === 'tacks' ? this.#tacks : this.#puddles;
    // Only a rider in the race can be hit: an app without Freilauf Rumble, or one paused, in an
    // ERG step or with items off, is refused (and the puddle stays for the next rider).
    const claimer = this.#group?.getRiders().find((r) => r.peerId === claim.from);
    if (!claimer || !inRace(claimer)) {
      this.#log.warn('puddle claim refused: not in the race');
      return 'refused';
    }
    const route = this.#race.route;
    const shape = route && claim.routeId === route.id ? route : null;
    const d = ledger.decide(claim, this.#now(), shape);
    if (d.first) {
      this.#powerUps?.noteOutgoing(kind, claim.fromName, 'hit', claim.from);
      this.#tally.gave();
    }
    this.#log.info(`${kind} claim: ${d.result}`, { first: d.first });
    return d.result;
  }

  /** Rumble: the dropper's answer to this rider's claim; only 'granted' hits. */
  #onClaimResult(o: ClaimOutcomeEvent): void {
    const sent = this.#claims.get(o.id);
    if (!sent) return;
    this.#claims.delete(o.id);
    const engine = this.#powerUps;
    if (!engine || o.result !== 'granted') {
      this.#log.info(`puddle claim: ${o.result}`);
      return;
    }
    const result = engine.receiveHit(sent.kind, sent.dropperName);
    if (result === 'hit') this.#tally.took();
    this.#log.info(`${sent.kind} hit: ${result}`, { raceOffsetM: round(engine.raceOffsetM, 1) });
  }

  #newPowerUps(): PowerUpEngine {
    const track = this.#route?.track ?? null;
    const base = track ? routeBaseId(track.id) : null;
    const engine = new PowerUpEngine({
      seed: powerUpSeed(base, this.#session.id),
      track: track ? { id: base!, lengthM: track.totalDistanceM, loop: track.loop } : null,
      config: powerUpConfig(this.#powerUpTuning),
      mode: this.groupMode,
    });
    this.#log.info('power-ups ready', {
      enabled: this.#settings.powerUps?.enabled !== false,
      challenges: this.#settings.powerUps?.challenges !== false,
      spots: track ? engine.spots.length : 'along the ride',
      firstSpotM: engine.spots[0] ?? null,
      tuned: this.#powerUpTuning !== null,
    });
    return engine;
  }

  /** Why power-ups do not apply right now (null: they do). */
  #powerUpBlock(workout: WorkoutLive | null = null): PowerUpBlock | null {
    if (this.#settings.powerUps?.enabled === false) return 'off';
    if (this.#plan?.ftpTest) return 'ftpTest';
    const w = workout ?? null;
    if (this.#ergActive || (w && w.started && !w.finished && w.mode === 'erg')) return 'erg';
    const rules = this.#hostRules ?? this.#group?.getRules?.() ?? null;
    // The host's power-up switch belongs to a normal ride; a Rumble always has items.
    if (this.#group && rules && rules.powerUps === false && rules.mode !== 'rumble') return 'group';
    return null;
  }

  /** Advances the power-ups by this tick; the recorded ride is only read, never changed. */
  #drivePowerUps(
    ride: RideSnapshot,
    workout: WorkoutLive | null,
    braking: number,
    route: RoutePosition | null,
  ): PowerUpLive | null {
    const engine = this.#powerUps;
    if (!engine) return null;
    const blocked = this.#powerUpBlock(workout);
    const events = engine.update({
      state: ride.state,
      elapsedS: ride.elapsedS,
      distanceM: ride.distanceM,
      routeM: route ? route.distanceM : null,
      speedMps: ride.speedMps,
      powerW: ride.powerW,
      power3sW: ride.power3sW,
      gradePercent: ride.gradePercent,
      headwindMps: this.#session.headwindMps,
      brake: braking,
      bike: draftedBike(this.#bike(), this.#session.draft),
      ftpW: this.#settings.rider.ftpW,
      blocked,
      challenges: this.#settings.powerUps?.challenges !== false,
    });
    for (const e of events) {
      this.#log.info(`power-up ${e.type}${e.kind ? `: ${e.kind}` : ''}`, {
        atS: Math.round(e.atS),
        raceOffsetM: round(engine.raceOffsetM, 1),
        ...(blocked ? { blocked } : {}),
      });
    }
    return engine.toLive();
  }

  #onButton(event: ControllerButtonEvent): void {
    const action = this.#settings.shifting.buttons[event.button] ?? 'none';
    const source = `button:${event.button}` as const;
    const input = PROMPT_BUTTONS[event.button];
    const answered = event.pressed && input !== undefined && this.promptInput(input, source);
    if (!event.pressed) this.#steerButtons.delete(event.button);
    // Steering is the only action that lasts as long as the button is held.
    else if (action === 'steerLeft' || action === 'steerRight') {
      // The d-pad is known to be held also while it chooses (#buttonSteering ignores it then).
      if (!answered || CHOOSING.has(event.button)) {
        this.#steerButtons.set(event.button, action);
        // A short press may be over before the next tick could see it.
        if (!answered) this.dodgeEvent(source);
      }
      return;
    }
    if (!event.pressed || answered) return;
    // Any button dodges what lies on the road. It still does its own job, except that an item
    // is not used up by a rider who only wanted to get out of the way.
    if (action !== 'startPause' && this.dodgeEvent(source) && action === 'usePowerUp') return;
    switch (action) {
      case 'shiftUp':
        return this.shift(1, source);
      case 'shiftDown':
        return this.shift(-1, source);
      case 'gradientUp':
        this.setGradient(this.#gradePercent + 0.5);
        return;
      case 'gradientDown':
        this.setGradient(this.#gradePercent - 0.5);
        return;
      case 'startPause':
        this.toggleStartPause();
        return;
      case 'workoutSkip':
        return this.skipWorkoutSegment();
      case 'workoutBack':
        return this.restartWorkoutSegment();
      case 'intensityUp':
      case 'intensityDown': {
        const current = this.#plan?.runner?.currentIntensity ?? 1;
        this.setWorkoutIntensity(current + (action === 'intensityUp' ? 0.05 : -0.05));
        return;
      }
      case 'hardNow':
        this.hardNow(source);
        return;
      case 'groupTurn':
        this.answerTurn(true, source);
        return;
      case 'usePowerUp':
        // Rumble: the right grip's side button uses the right item, any other the left.
        if (this.#powerUps?.mode === 'rumble') {
          this.useItem(RIGHT_ITEM_BUTTONS.has(event.button) ? 1 : 0, source);
        } else this.usePowerUp(source);
        return;
      case 'none':
        this.#log.info(`button ${event.button} pressed: no action assigned`, {
          button: event.button,
          action: 'unmapped',
        });
    }
  }

  /** −1, 0 or 1 from held steer buttons; while the d-pad chooses on a card, it does not steer. */
  #buttonSteering(): number {
    const choosing = (this.#activePrompt()?.choice ?? null) !== null;
    const held = new Set<string>();
    for (const [button, action] of this.#steerButtons)
      if (!choosing || !CHOOSING.has(button)) held.add(action);
    return (held.has('steerRight') ? 1 : 0) - (held.has('steerLeft') ? 1 : 0);
  }

  /** Releases held steer buttons and returns both levers to rest (disconnect, detach). */
  #releaseController(): void {
    this.#steerButtons.clear();
    this.#paddles = { left: 0, right: 0 };
  }

  /**
   * Logs what the app made of the levers (debug, source "ride") whenever the
   * result changes by a visible step, so a capture shows the interpretation
   * next to the raw frames. At most 20 lines per 10 s; the rest is counted.
   */
  #logLevers(levers: LeverOutput, steering: number, braking: number): void {
    const step = (v: number): number => Math.round(v * 10) / 10;
    // Keyed on the levers only: steer buttons and the brake key do not add lines.
    const key = `${step(this.#paddles.left)}|${step(this.#paddles.right)}|${levers.steerActive}`;
    if (key === this.#lastLeverLog) return;
    const first = this.#lastLeverLog === '';
    this.#lastLeverLog = key;
    if (first && key === '0|0|false') return; // nothing happened yet
    const d = this.#leverLimit.take('lever');
    if (!d.allowed) return;
    const { left, right } = this.#settings.shifting.levers;
    this.#log.debug(`levers → steering ${step(levers.steering)}, braking ${step(levers.braking)}`, {
      left: round(this.#paddles.left, 2),
      right: round(this.#paddles.right, 2),
      // After combining with steer buttons and the brake key: what the ride uses.
      steering: round(steering, 2),
      braking: round(braking, 2),
      assignment: `left +${left.positive} −${left.negative}, right +${right.positive} −${right.negative}`,
      ...(d.suppressed ? { suppressedBefore: d.suppressed } : {}),
    });
  }

  /** Logs a trainer command; beyond 10 per 10 s only a count is kept and reported with the next one. */
  #logCommand(kind: string, context: Record<string, unknown>): void {
    const d = this.#commandLimit.take(kind);
    if (!d.allowed) return;
    this.#log.debug(
      `trainer ← ${kind}`,
      d.suppressed ? { ...context, suppressedBefore: d.suppressed } : context,
    );
  }

  #bike(): BikeParams {
    const { massKg, bikeMassKg } = this.#settings.rider;
    return { ...DEFAULT_BIKE, totalMassKg: massKg + bikeMassKg };
  }

  #newSession(name?: string): RideSession {
    return new RideSession({
      bike: this.#bike(),
      riderMassKg: this.#settings.rider.massKg,
      now: this.#now,
      name,
      // Energy estimates (docs/energy.md): FTP for the fat/carbohydrate split, age and sex for
      // the heart-rate estimate.
      energy: {
        ftpW: this.#settings.rider.ftpW,
        ageYears: this.#settings.rider.ageYears ?? null,
        sex: this.#settings.rider.sex ?? null,
      },
      powerSmoothingS: this.#powerSmoothingS(),
    });
  }

  /** Settings.ride.powerSmoothingS (display only); 0 = off. */
  #powerSmoothingS(): number {
    const s = this.#settings.ride?.powerSmoothingS;
    return typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : 0;
  }

  #difficulty(): number {
    const d = this.#settings.route?.difficulty;
    return typeof d === 'number' && Number.isFinite(d) ? Math.max(0, Math.min(100, d)) : 100;
  }

  /**
   * What the trainer is told for a road gradient: climbs × difficulty; descents × descentFeel,
   * but never below the floor, so there is something to push against (docs/routes.md).
   */
  #feltGrade(roadPercent: number): number {
    if (roadPercent >= 0) return Math.round(roadPercent * this.#difficulty()) / 100;
    const { descentFeel, descentFloorPercent } = this.#settings.route;
    const felt = Math.round(roadPercent * descentFeel) / 100;
    return Math.max(descentFloorPercent, felt) + 0; // + 0: never −0
  }

  /**
   * Route position for this tick (from the distance ridden so far); sets the road gradient for
   * the physics and, rate-limited, the felt gradient (#feltGrade) for the trainer.
   */
  #driveRoute(): RoutePosition | null {
    const route = this.#route;
    if (!route) return null;
    const pos = positionAt(route.track, this.#distanceM, route.offsetM);
    // The physics and the recording use the real road.
    this.#gradePercent = pos.gradePercent;
    if (pos.lap !== route.lastLap) {
      route.lastLap = pos.lap;
      this.#log.info(`route lap ${pos.lap}`, { distanceKm: round(this.#distanceM / 1000, 2) });
    }
    if (pos.finished && !route.finishedLogged) {
      route.finishedLogged = true;
      this.#log.info('route finished; the road continues flat', {
        distanceKm: round(route.track.totalDistanceM / 1000, 2),
      });
    }
    const target = this.#feltGrade(pos.gradePercent);
    const now = this.#now();
    const sent = route.sent;
    const diff = sent ? Math.abs(target - sent.gradePercent) : Infinity;
    const since = sent ? now - sent.at : Infinity;
    const jumped = route.sendNow;
    route.sendNow = false;
    if (route.ramping && diff < 0.01) route.ramping = false;
    if (
      diff > 0 &&
      ((jumped && diff >= 0.01) ||
        (diff >= ROUTE_GRADE_STEP - 1e-9 && since >= ROUTE_GRADE_MIN_INTERVAL_MS) ||
        (diff >= 0.01 && since >= ROUTE_GRADE_SETTLE_MS))
    ) {
      let next = target;
      // After a jump: one write per interval, at most JUMP_RAMP_STEP points each, until the
      // trainer is on the road again; then the normal policy takes over.
      if (route.ramping && sent) {
        const step = Math.max(
          -JUMP_RAMP_STEP,
          Math.min(JUMP_RAMP_STEP, target - sent.gradePercent),
        );
        next = Math.round((sent.gradePercent + step) * 100) / 100;
        if (Math.abs(target - next) < 0.01) {
          next = target;
          route.ramping = false;
        }
      } else route.ramping = false;
      route.sent = { gradePercent: next, at: now };
      const d = this.#routeLimit.take('route-gradient');
      if (d.allowed) {
        this.#log.debug(`route gradient → ${round(next, 2)} %`, {
          roadPercent: round(pos.gradePercent, 2),
          difficulty: this.#difficulty(),
          distanceKm: round(pos.distanceM / 1000, 3),
          erg: this.#ergActive,
          ...(next !== target ? { easingTowardPercent: round(target, 2) } : {}),
          ...(jumped ? { afterJump: true } : {}),
          ...(d.suppressed ? { suppressedBefore: d.suppressed } : {}),
        });
      }
      // In ERG the shifter's sink drops the write; leaving ERG resyncs with this gradient.
      this.#shifter.setGradient(next);
    }
    return pos;
  }

  #routeControl(): RouteControl {
    return {
      gradientLocked: true,
      difficulty: this.#difficulty(),
      trainerGradePercent: this.#ergActive ? null : (this.#route?.sent?.gradePercent ?? null),
      startM: this.#route?.startM ?? 0,
      jumps: this.#route?.jumps ?? 0,
      lastJumpM: this.#route?.lastJumpM ?? null,
    };
  }

  /** What the trainer should feel now: the route's (scaled) gradient, or the manual one. */
  #trainerGrade(): number {
    return this.#route ? (this.#route.sent?.gradePercent ?? 0) : this.#gradePercent;
  }

  /** True while the trainer is (or should be) holding a workout's target power. */
  get #ergActive(): boolean {
    return this.#plan?.applied?.mode === 'erg';
  }

  #resyncTrainer(): void {
    // In ERG the next tick re-sends the target; sending the road would leave ERG.
    if (this.#plan?.applied) this.#plan.applied = null;
    else this.#shifter.resync();
  }

  /** Advances the workout and tells the trainer when the target or mode changed. */
  #driveWorkout(ride: RideSnapshot): WorkoutLive | null {
    const plan = this.#plan;
    if (!plan) return null;
    const base = {
      id: plan.workout.id,
      name: plan.workout.name,
      totalDurationS: plan.timeline.totalDurationS,
      ftpTest: plan.ftpTest?.kind,
    };
    const runner = plan.runner;
    if (!runner) {
      // Selected, ride not started: show what is coming.
      const first = plan.timeline.segments[0];
      return {
        ...base,
        mode: 'free',
        label: first?.label ?? '',
        targetPowerW: null,
        elapsedS: 0,
        segmentElapsedS: 0,
        segmentRemainingS: first ? first.endS - first.startS : 0,
        totalRemainingS: plan.timeline.totalDurationS,
        intensity: 1,
        finished: false,
        started: false,
        ...(plan.episode ? { episode: this.#episodeLive(plan, false) } : {}),
      };
    }

    const update = runner.update(ride.elapsedS);
    const segmentKey = `${update.label}|${update.mode}`;
    if (segmentKey !== this.#lastSegment) {
      this.#lastSegment = segmentKey;
      this.#log.info(`workout segment: ${update.label}`, {
        mode: update.mode,
        targetPowerW: update.targetPowerW,
        gradePercent: update.gradePercent,
        segmentRemainingS: Math.round(update.segmentRemainingS),
        elapsedS: Math.round(update.elapsedS),
        finished: update.finished,
      });
    }

    if (plan.ftpTest?.openEnded && !plan.endedEarly && ride.state === 'riding') {
      const second = Math.floor(ride.elapsedS);
      if (second > plan.lastFailureCheckS) {
        plan.lastFailureCheckS = second;
        const window = ftpTestEffortWindow(plan.ftpTest);
        plan.endedEarly = detectRampFailure(
          this.#session.toRecordedRide().samples,
          plan.timeline,
          this.#settings.rider.ftpW,
          ride.elapsedS,
          { fromS: window.startS, intensity: update.intensity },
        );
      }
    }

    const finished = update.finished || plan.endedEarly;
    const mode = finished ? 'free' : update.mode;
    const targetPowerW = mode === 'erg' ? update.targetPowerW : null;
    const gradePercent = mode === 'free' && !finished ? update.gradePercent : undefined;

    const applied = plan.applied;
    const trainer = this.#devices.trainer;
    if (ride.state !== 'idle' && trainer?.state === 'connected') {
      if (mode === 'erg' && targetPowerW !== null) {
        if (applied?.mode !== 'erg' || applied.targetPowerW !== targetPowerW) {
          plan.applied = { mode, targetPowerW };
          this.#logCommand('target power', { targetPowerW });
          trainer.setTargetPower(targetPowerW).catch((err: unknown) => {
            this.#log.warn('trainer rejected target power', { targetPowerW, error: err });
            this.#options.onError?.(`Trainer rejected target power: ${String(err)}`);
          });
        }
      } else if (applied?.mode !== 'free' || applied.gradePercent !== gradePercent) {
        plan.applied = { mode: 'free', targetPowerW: null, gradePercent };
        // With a route, the route sets the gradient of free segments.
        if (gradePercent !== undefined && !this.#route) this.setGradient(gradePercent);
        this.#shifter.resync();
      }
    }

    return {
      ...base,
      mode,
      label: finished ? 'Workout complete' : update.label,
      targetPowerW,
      cadenceRpm: finished ? undefined : update.cadenceRpm,
      elapsedS: update.elapsedS,
      segmentElapsedS: update.segmentElapsedS,
      segmentRemainingS: finished ? 0 : update.segmentRemainingS,
      totalRemainingS: finished ? 0 : update.totalRemainingS,
      next: finished ? undefined : update.next,
      cue: finished ? undefined : update.cue?.message,
      intensity: update.intensity,
      finished,
      started: true,
      ...(plan.episode ? { episode: this.#episodeLive(plan, !finished) } : {}),
    };
  }

  #evaluateFtpTest(protocol: FtpTestProtocol, ride: RecordedRide): FtpTestOutcome {
    const window = ftpTestEffortWindow(protocol);
    const previousFtpW = this.#settings.rider.ftpW;
    if (protocol.kind === 'ramp') {
      const r = evaluateRampTest(ride.samples, window.startS);
      return {
        kind: 'ramp',
        valid: r.valid,
        reason: r.reason ? (INVALID_REASONS[r.reason] ?? r.reason) : undefined,
        ftpW: r.ftpW,
        basisPowerW: r.bestOneMinutePowerW,
        previousFtpW,
      };
    }
    const r = evaluateTwentyMinuteTest(ride.samples, window.startS, window.endS);
    return {
      kind: 'twentyMinute',
      valid: r.valid,
      reason: r.reason ? (INVALID_REASONS[r.reason] ?? r.reason) : undefined,
      ftpW: r.ftpW,
      basisPowerW: r.averagePowerW,
      previousFtpW,
    };
  }

  #newShifter(initialGear?: number): SoftwareShifter {
    const shifter = new SoftwareShifter(
      (params) => {
        const trainer = this.#devices.trainer;
        // Without a connected trainer there is nothing to tell; resync() runs on connect.
        if (!trainer || trainer.state !== 'connected') return Promise.resolve();
        // In ERG the trainer holds a power target; simulation parameters would end that.
        if (this.#ergActive) return Promise.resolve();
        this.#logCommand('simulation', {
          gradePercent: round(params.gradePercent, 2),
          crr: round(params.crr, 5),
          windResistanceKgM: round(params.windResistanceKgM, 3),
          windSpeedMps: round(params.windSpeedMps, 2),
          gear: this.#shifter?.gear,
        });
        return trainer.setSimulation(params);
      },
      {
        bike: this.#bike(),
        physicalRatio: this.#settings.shifting.physicalRatio,
        trainerMassKg: this.#settings.shifting.trainerMassKg ?? undefined,
        initialGear,
      },
    );
    shifter.setGradient(this.#trainerGrade());
    shifter.onError((err) => {
      this.#log.warn('trainer rejected simulation parameters', { error: err });
      this.#options.onError?.(`Trainer rejected resistance: ${String(err)}`);
    });
    return shifter;
  }
}

/** Whether simulated groups are on for a ride: the rider's word, else in rides without workout. */
export function groupsOnFor(
  settings: DraftingSettings | undefined,
  word: boolean | null,
  workout: boolean,
): boolean {
  if (!settings?.enabled || settings.groups === 'off') return false;
  return word ?? !workout;
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function status(device: Device | undefined): DeviceStatus | null {
  if (!device) return null;
  const battery = device.battery;
  return battery
    ? { name: device.name, state: device.state, battery }
    : { name: device.name, state: device.state };
}

/** The energy estimates as published in the live state (docs/energy.md). */
function liveEnergy(e: EnergyTotals): LiveEnergy {
  return {
    kcal: e.kcal,
    source: e.source,
    kcalPower: e.kcalPower,
    kcalHr: e.kcalHr,
    fatG: e.fatG,
    carbG: e.carbG,
  };
}
