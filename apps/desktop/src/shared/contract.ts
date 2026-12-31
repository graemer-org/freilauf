/**
 * Contract between the Electron main process, the main window and the
 * overlay window. Types only (plus defaults) — importable from all three.
 */
import type {
  BatteryState,
  ConnectionState,
  ControllerButton,
  DeviceKind,
  RelayServiceKind,
} from '@freilauf/devices';
import type { GroupRider } from '@freilauf/p2p';
import type { RoutePosition } from '@freilauf/routes';
import type { RecordedRide, RideRouteInfo, RideSnapshot } from '@freilauf/session';
import type { PromptLive } from './prompt';
import type { EpisodeEffort, EpisodePattern } from '@freilauf/workouts';
import type { GroupMode, PowerUpLive } from './powerUps';
import type { DraftLive, DraftingSettings, PassingLive } from './drafting';
import { DEFAULT_DRAFTING } from './drafting';
import type { ReminderSettings, RemindersLive } from './reminders';
import { DEFAULT_REMINDERS } from './reminders';
import type { EventSettings, RideEventsLive } from './rideEvents';
import { DEFAULT_EVENTS } from './rideEvents';

export type StatId =
  | 'power'
  | 'power3s'
  | 'avgPower'
  | 'wattsPerKg'
  | 'cadence'
  | 'speed'
  | 'heartRate'
  | 'gear'
  | 'time'
  | 'distance'
  | 'gradient'
  | 'targetPower'
  | 'intervalRemaining'
  | 'routeRemaining'
  | 'ascentRemaining'
  | 'elevation'
  | 'calories'
  | 'fatGrams';

export const ALL_STATS: readonly StatId[] = [
  'power',
  'power3s',
  'avgPower',
  'wattsPerKg',
  'cadence',
  'speed',
  'heartRate',
  'gear',
  'time',
  'distance',
  'gradient',
  'targetPower',
  'intervalRemaining',
  'routeRemaining',
  'ascentRemaining',
  'elevation',
  'calories',
  'fatGrams',
];

export interface OverlayTile {
  stat: StatId;
  size: 's' | 'm' | 'l';
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlaySettings {
  visible: boolean;
  /** null until the user moved it; main picks a default on the primary display. */
  bounds: Bounds | null;
  /** Opacity of the dark tile backdrop, 0…1. Text is always fully opaque. */
  backdropOpacity: number;
  tiles: OverlayTile[];
  showGroup: boolean;
  /** Electron accelerator toggling edit mode (click-through off). */
  editHotkey: string;
}

export interface RememberedDevice {
  id: string;
  name: string;
}

/** What a controller button can do. Steering actions apply while the button is held. */
export type ControllerAction =
  | 'shiftUp'
  | 'shiftDown'
  | 'gradientUp'
  | 'gradientDown'
  | 'startPause'
  | 'workoutSkip'
  | 'workoutBack'
  | 'intensityUp'
  | 'intensityDown'
  | 'steerLeft'
  | 'steerRight'
  | 'usePowerUp'
  | 'hardNow'
  | 'groupTurn'
  | 'none';

/** @deprecated use ControllerAction */
export type ShiftAction = ControllerAction;

export const CONTROLLER_ACTION_LABELS: Record<ControllerAction, string> = {
  none: 'Nothing',
  shiftUp: 'Shift up (harder)',
  shiftDown: 'Shift down (easier)',
  gradientUp: 'Gradient +0.5 %',
  gradientDown: 'Gradient −0.5 %',
  startPause: 'Start / pause ride',
  workoutSkip: 'Workout: skip step',
  workoutBack: 'Workout: restart step',
  intensityUp: 'Workout: intensity +5 %',
  intensityDown: 'Workout: intensity −5 %',
  steerLeft: 'Steer left (hold)',
  steerRight: 'Steer right (hold)',
  usePowerUp: 'Use power-up',
  hardNow: 'Episode workout: hard now',
  groupTurn: 'Simulated group: take your turn',
};

/**
 * What one direction of a handlebar lever does. Each grip has one analog
 * lever that moves both ways (−100 … +100); each direction gets a function.
 */
export type LeverFunction = 'steerLeft' | 'steerRight' | 'brake' | 'none';

export const LEVER_FUNCTION_LABELS: Record<LeverFunction, string> = {
  none: 'Nothing',
  steerLeft: 'Steer left',
  steerRight: 'Steer right',
  brake: 'Brake',
};

/** The two directions of one grip's lever: towards + and towards −. */
export interface LeverAssignment {
  positive: LeverFunction;
  negative: LeverFunction;
}

export interface LeverSettings {
  left: LeverAssignment;
  right: LeverAssignment;
  /**
   * Fraction of full travel around rest that does nothing (0 … 0.5). The
   * levers jitter by ±1–2 % at rest; above the dead zone the output rises
   * proportionally to 100 % at full travel.
   */
  deadzone: number;
}

/**
 * Default lever meaning: worked out from one hardware capture and confirmed by the tester
 * (docs/protocols/zwift-ride.md), mirror-symmetric between the grips —
 * right lever + = steer right, − = brake; left lever − = steer left, + = brake.
 */
export const DEFAULT_LEVERS: LeverSettings = {
  left: { positive: 'brake', negative: 'steerLeft' },
  right: { positive: 'steerRight', negative: 'brake' },
  deadzone: 0.05,
};

/** Rider sex for the heart-rate energy estimate; 'undisclosed' = prefer not to say. */
export type RiderSex = 'female' | 'male' | 'undisclosed';

export interface Settings {
  rider: {
    name: string;
    massKg: number;
    bikeMassKg: number;
    /** Functional threshold power in watts; workouts are scaled by it. */
    ftpW: number;
    /**
     * Optional, only for the heart-rate energy estimate (docs/energy.md): age in years
     * (10–100) and sex. null = not given; then that estimate is not shown.
     */
    ageYears?: number | null;
    sex?: RiderSex | null;
  };
  /** Devices to reconnect to on start. */
  devices: Partial<Record<DeviceKind, RememberedDevice>>;
  shifting: {
    /** Chainring/cog ratio physically on the bike; see ADR 0002. */
    physicalRatio: number;
    /** Mass the trainer assumes in sim mode; null = same as rider + bike. */
    trainerMassKg: number | null;
    /** Controller button → action. Configurable because the bit table is unverified. */
    buttons: Partial<Record<ControllerButton, ShiftAction>>;
    /** What the two analog levers do, per direction. */
    levers: LeverSettings;
  };
  overlay: OverlaySettings;
  /**
   * Group rides. By default riders find each other through public relay
   * servers and need no setup (docs/group-rides.md). Advanced:
   * - `useOwnServer`: create rides on (and join bare codes through) the
   *   signalling server at `signallingUrl` instead. Old-style invite links
   *   (`…?s=<server>`) use their own server either way.
   * - `relayUrls`: relays to use instead of the built-in ones ([] = built-in).
   *   Every rider in a group needs at least one relay in common.
   */
  group: { useOwnServer: boolean; signallingUrl: string; relayUrls: string[] };
  /** Riding routes (docs/routes.md, docs/adr/0004-routes.md). */
  route: {
    /**
     * Trainer difficulty in percent (0 … 100, default 100): the share of each climb's gradient
     * the trainer makes the rider feel. Speed, distance and the recording always use the
     * real gradient. Descents have their own share, below.
     */
    difficulty: number;
    /** The share of a descent's gradient the trainer is told, percent (0 … 100, default 50). */
    descentFeel: number;
    /**
     * The steepest descent the trainer is ever told, percent (−10 … 0, default −0.5), so there
     * is something to push against downhill; 0 = descents feel flat.
     */
    descentFloorPercent: number;
  };
  /** Power-ups (docs/power-ups.md): never change the recording, only the race position. */
  powerUps: { enabled: boolean; challenges: boolean };
  /** Quick events on the road (docs/events.md): how often, and per workout whether at all. */
  events: EventSettings;
  /** Drafting and the simulated groups that come by (docs/drafting.md). */
  drafting: DraftingSettings;
  /** Drink and eat reminders during a ride (docs/reminders.md). */
  reminders: ReminderSettings;
  /** Riding: the countdown before a ride starts or resumes (docs/getting-started.md). */
  ride: {
    /** Seconds counted down after Start / Resume before time and recording begin; 0 = off. */
    countdownS: CountdownSeconds;
    /**
     * Display smoothing of power in seconds (0 = off, 1, 3 or 5; default 3): the big power
     * number, W/kg and the overlay show a moving average over this window. Recording, FIT,
     * trainer control, workouts, power-ups and the group broadcast use the readings unchanged.
     */
    powerSmoothingS: PowerSmoothingSeconds;
  };
  /** Share with my watch: publish the live values as Bluetooth sensors (docs/watch-relay.md). */
  watchRelay: WatchRelaySettings;
  /** Ghost rider (docs/ghost.md): race an earlier ride of the same route. */
  ghost: GhostSettings;
  /** Scenery from OpenStreetMap along routes (docs/routes.md, docs/adr/0011-osm-scenery.md). */
  scenery: ScenerySettings;
  /** The weather of a day along routes (docs/routes.md, docs/adr/0012-historical-wind.md). */
  weather: WeatherSettings;
  /** "Fit to an episode" (docs/workouts.md): the last choices, offered again next time. */
  episode: EpisodeSettings;
  /** Sound cues and spoken announcements (docs/sound.md). */
  sound: SoundSettings;
}

export interface SoundSettings {
  /** All cues and announcements (default on). */
  enabled: boolean;
  /** 0 … 1, the slider's position. */
  volume: number;
  /** Which cues play (all on by default); 'workout' includes the ride's start, pause and end. */
  categories: {
    workout: boolean;
    powerUps: boolean;
    events: boolean;
    reminders: boolean;
    ghost: boolean;
    social: boolean;
    devices: boolean;
  };
  /** Say workout changes aloud with a voice of this computer (default off). */
  speech: boolean;
  /** The chosen voice (its voiceURI); null = this computer's default English voice. */
  voice: string | null;
}

export const DEFAULT_SOUND: SoundSettings = {
  enabled: true,
  volume: 0.6,
  categories: {
    workout: true,
    powerUps: true,
    events: true,
    reminders: true,
    ghost: true,
    social: true,
    devices: true,
  },
  speech: false,
  voice: null,
};

/** The last "Fit to an episode" choices. */
export interface EpisodeSettings {
  /** Whole minutes, 10 … 180. */
  lengthMin: number;
  effort: EpisodeEffort;
  pattern: EpisodePattern;
}

export const DEFAULT_EPISODE: EpisodeSettings = {
  lengthMin: 42,
  effort: 'medium',
  pattern: 'spread',
};

/**
 * Scenery along routes. Loading it is always the rider's choice per route (on import or later
 * in the route's details); these settings only say whether stored scenery is drawn and which
 * server it is loaded from.
 */
export interface ScenerySettings {
  /** Draw stored scenery in the ride scenes (default on; routes without scenery look as before). */
  enabled: boolean;
  /**
   * The Overpass API endpoint scenery is loaded from: https, or http on this computer
   * (localhost / 127.0.0.1 / [::1]) for an own server. Default: the public main instance.
   */
  overpassUrl: string;
  /**
   * While that server is busy, ask the other well-known public ones (OVERPASS_FALLBACK_URLS in
   * packages/routes). Only together with a public server; an own server stays the only one.
   */
  useFallbackServers: boolean;
  /** Traffic lights turn green for the rider (off: they just stay green). Never slows anyone. */
  greenWave: boolean;
  /** The road view turns off at junctions as they are (off: a turn looks like a bend). */
  turns: boolean;
  /** What the ride scenes draw of the details along a route (docs/rendering.md), by group. */
  trees: boolean;
  sights: boolean;
  street: boolean;
  /** Cars, and people on cycle paths: made up, for the picture only. */
  traffic: boolean;
  animals: boolean;
  /** How much of all that at most. */
  density: SceneryDensity;
}

export const SCENERY_DENSITIES = ['low', 'normal', 'high'] as const;
export type SceneryDensity = (typeof SCENERY_DENSITIES)[number];

export const DEFAULT_OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

/**
 * The weather of a day along routes. Loading it is always the rider's choice per route (on
 * import or later in the route's details).
 */
export interface WeatherSettings {
  /**
   * The historical weather API (Open-Meteo archive format) it is loaded from: https, or http on
   * this computer. Default: the public archive.
   */
  archiveUrl: string;
  /**
   * "Ride with that day's wind", per route id, as last switched on the start screen (absent =
   * on: a route with stored weather is ridden with its wind). At most MAX_WIND_CHOICES entries.
   */
  rideWithWind: Record<string, boolean>;
}

export const DEFAULT_WEATHER_ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
/** Routes whose wind switch is remembered, at most (the oldest go first). */
export const MAX_WIND_CHOICES = 200;

/**
 * Which ghost to race on a route: 'best' (the fastest full ride), 'last' (the latest ride),
 * `ride:<id>` (one particular ride), or 'none'. A ride file imported as a ghost is not
 * remembered (it is kept in memory only).
 */
export type GhostChoice = 'best' | 'last' | 'none' | `ride:${string}`;

export interface GhostSettings {
  /** Race a ghost when one exists for the route (default on). */
  enabled: boolean;
  /** The last chosen source per route (routeBaseId → choice); at most MAX_GHOST_CHOICES. */
  sources: Record<string, GhostChoice>;
}

/** Remembered ghost choices kept at most (the oldest go first). */
export const MAX_GHOST_CHOICES = 200;

/** Which groups of live values to publish as a Bluetooth sensor; see docs/adr/0005-sensor-relay.md. */
export interface WatchRelaySettings {
  /** Off by default: the computer only advertises while this is on. */
  enabled: boolean;
  /**
   * heartRate: Heart Rate service. power: Cycling Power (power + cadence). speedCadence: Cycling
   * Speed and Cadence (virtual speed and distance + cadence). trainer: Fitness Machine (Indoor
   * Bike Data), off by default (see the ADR).
   */
  share: Record<RelayServiceKind, boolean>;
}

export const DEFAULT_WATCH_RELAY: WatchRelaySettings = {
  enabled: false,
  share: { heartRate: true, power: true, speedCadence: true, trainer: false },
};

/** What "Share with my watch" is doing right now (main → main window). */
export type WatchRelayStatus =
  /** Not possible in this build or on this operating system; the switch is disabled. */
  | { state: 'unavailable'; reason: string; browser?: boolean }
  | { state: 'off' }
  | { state: 'starting' }
  /** The helper ran but this computer's Bluetooth cannot act as a sensor. */
  | { state: 'unsupported'; reason: string }
  /** Advertising; `devices` watches are subscribed (0 = waiting for a watch). */
  | {
      state: 'sharing';
      devices: number;
      sharing: RelayServiceKind[];
      /** The name the watch most likely sees (the computer's name). */
      computerName: string;
    }
  | { state: 'error'; message: string; retrying: boolean };

export const DEFAULT_SETTINGS: Settings = {
  rider: { name: 'Rider', massKg: 75, bikeMassKg: 8, ftpW: 200, ageYears: null, sex: null },
  devices: {},
  shifting: {
    physicalRatio: 2.4,
    trainerMassKg: null,
    buttons: {
      shiftUpRight: 'shiftUp',
      shiftDownRight: 'shiftUp',
      shiftUpLeft: 'shiftDown',
      shiftDownLeft: 'shiftDown',
      up: 'gradientUp',
      down: 'gradientDown',
      left: 'steerLeft',
      right: 'steerRight',
      powerUpLeft: 'usePowerUp',
      powerUpRight: 'usePowerUp',
    },
    levers: DEFAULT_LEVERS,
  },
  overlay: {
    visible: true,
    bounds: null,
    backdropOpacity: 0.55,
    tiles: [
      { stat: 'power', size: 'l' },
      { stat: 'heartRate', size: 'm' },
      { stat: 'cadence', size: 'm' },
      { stat: 'speed', size: 'm' },
      { stat: 'gear', size: 'm' },
      { stat: 'time', size: 's' },
      { stat: 'distance', size: 's' },
    ],
    showGroup: true,
    editHotkey: 'CommandOrControl+Shift+O',
  },
  group: { useOwnServer: false, signallingUrl: '', relayUrls: [] },
  route: { difficulty: 100, descentFeel: 50, descentFloorPercent: -0.5 },
  powerUps: { enabled: true, challenges: true },
  events: DEFAULT_EVENTS,
  drafting: DEFAULT_DRAFTING,
  reminders: DEFAULT_REMINDERS,
  ride: { countdownS: 3, powerSmoothingS: 3 },
  watchRelay: DEFAULT_WATCH_RELAY,
  ghost: { enabled: true, sources: {} },
  scenery: {
    enabled: true,
    overpassUrl: DEFAULT_OVERPASS_URL,
    useFallbackServers: true,
    greenWave: true,
    turns: true,
    trees: true,
    sights: true,
    street: true,
    traffic: true,
    animals: true,
    density: 'normal',
  },
  weather: { archiveUrl: DEFAULT_WEATHER_ARCHIVE_URL, rideWithWind: {} },
  episode: DEFAULT_EPISODE,
  sound: DEFAULT_SOUND,
};

/**
 * The default until group rides got their setup screen. It only ever worked
 * for trying group rides on one computer, so settings that still hold it are
 * loaded as "not set up" (`migrateSettings` in main/settings.ts).
 */
export const LEGACY_DEFAULT_SIGNALLING_URL = 'ws://localhost:8787';

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export interface DeviceStatus {
  name: string;
  state: ConnectionState;
  /**
   * The device's last known battery level (percent = the lowest; left/right per
   * controller grip; updatedAt = when the last reading arrived). Absent for a
   * device without a battery level.
   */
  battery?: BatteryState;
}

/** The countdown lengths offered in Settings (0 = off). */
export const COUNTDOWN_CHOICES = [0, 3, 5, 10] as const;
export type CountdownSeconds = (typeof COUNTDOWN_CHOICES)[number];

/** The power smoothing windows offered in Settings (seconds, 0 = off). */
export const POWER_SMOOTHING_CHOICES = [0, 1, 3, 5] as const;
export type PowerSmoothingSeconds = (typeof POWER_SMOOTHING_CHOICES)[number];

/**
 * A countdown before the ride starts ('start'), resumes after a pause ('resume') or starts for
 * everyone in a group ('group', the synchronised "Start together"). Nothing is recorded while
 * it runs; the ride starts (or resumes) when it reaches zero.
 */
export interface RideCountdown {
  kind: 'start' | 'resume' | 'group';
  /** Seconds left (fractional; the digit shown is its ceiling). */
  remainingS: number;
  /** Seconds the countdown started from. */
  totalS: number;
}

/** Everything the overlay renders; published by the main window ~4×/s. */
export interface LiveState {
  ride: RideSnapshot;
  devices: Record<DeviceKind, DeviceStatus | null>;
  /** `mode`: how the group ride plays (the host's choice; absent = normal). */
  group: { roomCode: string; riders: GroupRider[]; mode?: GroupMode } | null;
  localName: string;
  /** Present while a structured workout is loaded for the current ride. */
  workout?: WorkoutLive | null;
  /**
   * Steering from the controller levers or held steer buttons, −1 (full left)
   * … 1 (full right); 0 without either.
   */
  steering?: number;
  /** Present while a route is loaded for the current ride. */
  route?: RoutePosition | null;
  /** Present while a route is loaded: how it drives the trainer (see RouteControl). */
  routeControl?: RouteControl | null;
  /** Brake from the controller levers or the brake key, 0 (none) … 1 (full). */
  braking?: number;
  /** Power-ups of the current ride (docs/power-ups.md); absent before the ride starts. */
  powerUps?: PowerUpLive | null;
  /** Quick events of the current ride (docs/events.md); absent before the ride starts. */
  events?: RideEventsLive | null;
  /** The draft the rider is in (docs/drafting.md); absent without any. */
  draft?: DraftLive | null;
  /**
   * Simulated groups of the current ride (docs/drafting.md); absent before the ride starts. Only
   * for the windows of this computer: never part of `group`, the group broadcast or the board.
   */
  passing?: PassingLive | null;
  /** Drink and eat reminders (docs/reminders.md); absent before the ride starts. */
  reminders?: RemindersLive | null;
  /** The card that controller and keyboard answer now (prompt.ts); absent without one. */
  prompt?: PromptLive | null;
  /** Energy estimates of the current ride so far (docs/energy.md); absent before the ride. */
  energy?: LiveEnergy | null;
  /** Present while a countdown runs before the ride starts or resumes. */
  countdown?: RideCountdown | null;
  /** The ghost rider of this route ride (docs/ghost.md); absent without one. */
  ghost?: GhostLive | null;
  /** The historical wind of this route ride (docs/routes.md); absent without one. */
  wind?: LiveWind | null;
  /**
   * Friends watching and the cheer to show now (docs/companion.md); absent when there is
   * neither. Display only: nothing in the ride reads it.
   */
  social?: LiveSocial | null;
}

/** Spectators and cheers as the overlay shows them. */
export interface LiveSocial {
  /** Friends watching this ride. */
  watching: number;
  /** The cheer to show now (one at a time, throttled); null when none. */
  cheer: { id: number; emoji: string; text: string; from: string; count: number } | null;
  /** A chalk message just ridden over: "✎ Anna: Auf geht’s!" (ADR 0014); absent on old apps. */
  chalk?: { id: number; text: string } | null;
}

/** The wind the rider feels on a route ridden with a day's weather (docs/adr/0012-historical-wind.md). */
export interface LiveWind {
  /** Head (+) / tail (−) wind at rider height as the physics uses it (m/s, smoothed). */
  headMps: number;
  /** Cross wind at rider height (+ from the right), shown only (m/s). */
  crossMps: number;
  /** Where the wind comes from relative to the direction of travel (°, 0 = ahead, + right). */
  relativeDeg: number;
  /** The reported wind at 10 m (m/s) and where it comes from (°, 0 = north). */
  speed10Mps: number;
  fromDeg: number;
  gustMps: number;
  tempC: number;
  precipMm: number;
  /** WMO weather code (−1 unknown). */
  code: number;
  /** "14 June 2025": whose weather it is. */
  label: string;
  /** False in a group ride, where the wind is not used (everyone rides the same air). */
  active: boolean;
}

/**
 * The race against the ghost. Gaps are signed for the rider: + = ahead of the ghost.
 * - ready: chosen, the ride has not started (the ghost starts when the countdown ends);
 * - waiting: the ghost's ride does not cover the rider's place yet (it joins further on);
 * - racing;
 * - finished: the rider passed the end of the ghost's ride (`gapS` is final);
 * - stopped: after a jump to a place the ghost never rode (it resumes on a jump back).
 */
export interface GhostLive {
  status: 'ready' | 'waiting' | 'racing' | 'finished' | 'stopped';
  /** What is raced, e.g. "Best time · 24:13". */
  label: string;
  /** Metres ahead (+) of or behind (−) the ghost; null when not comparable. */
  gapM: number | null;
  /** Seconds ahead (+) or behind (−): when the ghost was (or will be) where the rider is. */
  gapS: number | null;
  /** Where the ghost is relative to the rider (m, + = ahead) for the scenes; null = not shown. */
  aheadM: number | null;
  /** The ghost's speed (m/s), for its wheels; 0 while it waits. */
  speedMps: number;
  /** True once the ghost reached the end of its ride: it waits there. */
  ghostDone: boolean;
  /** A short explanation for waiting or stopped ("Ghost joins at km 4.0"); null otherwise. */
  note: string | null;
  /** Splits at laps (loop) or route quarters, oldest first: gap in seconds when crossing. */
  splits: GhostSplit[];
}

export interface GhostSplit {
  /** "Lap 1", "km 6.0". */
  label: string;
  /** Route position of the split (m, across laps). */
  atM: number;
  gapS: number;
  /** Ride time when it was crossed (s), to show the latest split for a while. */
  atS: number;
}

/**
 * Energy of the ride so far (EnergyTotals of @freilauf/session). `kcal` is the number to show
 * (from power, else from heart rate); null = nothing to show.
 */
export interface LiveEnergy {
  kcal: number | null;
  source: 'power' | 'heartRate' | null;
  kcalPower: number | null;
  kcalHr: number | null;
  fatG: number | null;
  carbG: number | null;
}

/** How a loaded route drives the trainer. */
export interface RouteControl {
  /**
   * Always true while a route is loaded: the route sets the gradient and the manual gradient
   * controls (buttons, keys, `setGradient`) are ignored.
   */
  gradientLocked: true;
  /** Settings.route.difficulty in effect, 0 … 100. */
  difficulty: number;
  /**
   * The gradient last sent to the trainer (climbs × difficulty, descents × descentFeel and
   * never below descentFloorPercent; before virtual gearing); null while an ERG workout segment holds the power instead.
   */
  trainerGradePercent: number | null;
  /** Where on the route this ride starts (or started), metres; 0 = the start (docs/routes.md). */
  startM: number;
  /** Jumps along the route during this ride; 0 before the ride. */
  jumps: number;
  /** Where the last jump went (m), or null. */
  lastJumpM: number | null;
}

/** The running workout as shown in the main window and overlay. */
export interface WorkoutLive {
  id: string;
  name: string;
  /** 'erg': the trainer holds targetPowerW. 'free': simulation mode, rider paces. */
  mode: 'erg' | 'free';
  /** e.g. "Interval 3/8 · on" */
  label: string;
  targetPowerW: number | null;
  cadenceRpm?: number;
  elapsedS: number;
  totalDurationS: number;
  segmentElapsedS: number;
  segmentRemainingS: number;
  totalRemainingS: number;
  next?: { label: string; targetPowerW: number | null; durationS: number };
  /** Coaching text to show right now, if any. */
  cue?: string;
  /** 1 = as written; the rider can scale all targets 0.5–1.5. */
  intensity: number;
  finished: boolean;
  /** Set when the workout is an FTP test. */
  ftpTest?: 'twentyMinute' | 'ramp';
  /** False before the ride starts (workout selected, waiting). */
  started: boolean;
  /** Present for a workout fitted to an episode (docs/workouts.md). */
  episode?: EpisodeLive;
}

/** The extras of an episode workout. */
export interface EpisodeLive {
  /** The episode length (= totalDurationS, never changed by "hard now"). */
  lengthS: number;
  /** +1 with every accepted "hard now": the plan (and its chart) changed. */
  revision: number;
  /** Whether "hard now" would be accepted right now, and if not, why (short, for a tooltip). */
  hardNow: { available: true } | { available: false; reason: string };
  /** Watts of the "hard now" block at the current FTP and intensity. */
  hardNowTargetW: number;
  /** A short note after "hard now" (accepted or refused), shown for a few seconds; else null. */
  notice: { text: string; tone: 'info' | 'warn' } | null;
}

/** Result of an FTP test, offered to the rider after the ride. */
export interface FtpTestOutcome {
  kind: 'twentyMinute' | 'ramp';
  valid: boolean;
  /** Why the result is not valid, in plain words. */
  reason?: string;
  ftpW: number;
  /** 20-minute average or best one-minute power, depending on the test. */
  basisPowerW: number;
  previousFtpW: number;
}

/** A device offered by Chromium's Bluetooth chooser (select-bluetooth-device). */
export interface PickerDevice {
  id: string;
  name: string;
}

export interface RideListItem {
  id: string;
  name: string;
  startedAt: number;
  durationS: number;
  distanceM: number;
  avgPowerW: number;
  /**
   * Energy from power in kcal (docs/energy.md); absent in lists saved before it existed and
   * for rides without power.
   */
  kcal?: number;
  /** False while the ride is still an autosave of a session in progress or crashed. */
  finished: boolean;
  /**
   * The route the ride followed (rides from before this was recorded have none) and what it
   * offers as a ghost (docs/ghost.md).
   */
  route?: RideRouteInfo;
  /** Ridden with the help of drafting (docs/drafting.md); absent = alone in the wind. */
  drafting?: true;
}

/** Exposed by the preload script as `window.freilauf` in both windows. */
/**
 * "Tell friends' phones when I start riding" (ADR 0015): one notification for one circle, sent
 * by the main process (the renderer's CSP and CORS keep it from reaching push services).
 */
export interface PushSendRequest {
  /** The circle's secret: main derives the VAPID key and the circle tag from it. */
  circleSecret: string;
  /** The phones' subscriptions (≤ 50; validated again in main). */
  subscriptions: unknown[];
  /** What the notification says (main adds the circle tag `c`). */
  payload: {
    name: string;
    mode: 'free' | 'route' | 'workout' | 'rumble' | 'group';
    route?: string;
    since: number;
    r: string;
    watch?: true;
  };
}

/**
 * sent: the push service accepted it; gone: 404/410, forget the subscription; backoff: 429/5xx
 * or that service is backing off; failed: network error, timeout or another status; refused: not
 * a valid subscription or not on a known push service.
 */
export type PushSendOutcome = 'sent' | 'gone' | 'backoff' | 'failed' | 'refused';

export interface PushSendResult {
  /** The subscription's id (the phone's member id). */
  id: string;
  outcome: PushSendOutcome;
  status?: number;
}

export interface FreilaufApi {
  /** True when started with FREILAUF_SIM=1: use simulated devices. */
  readonly simMode: boolean;
  readonly bleLogEnabled: boolean;
  readonly window: 'main' | 'overlay';

  settings: {
    get(): Promise<Settings>;
    /** Deep-merges the patch (arrays replace), persists, broadcasts. Returns the result. */
    update(patch: DeepPartial<Settings>): Promise<Settings>;
    /** Removes a remembered device (a DeepPartial patch cannot delete keys). */
    forgetDevice(kind: DeviceKind): Promise<Settings>;
    onChange(listener: (settings: Settings) => void): () => void;
  };

  live: {
    /** Main window → main process → overlay. */
    publish(state: LiveState): void;
    onState(listener: (state: LiveState) => void): () => void;
  };

  overlay: {
    setEditMode(edit: boolean): void;
    /** Fires on hotkey or setEditMode; also delivers the current value on subscribe. */
    onEditMode(listener: (edit: boolean) => void): () => void;
    /** Overlay window only, in edit mode: custom resize grip (transparent windows have no native one). */
    setBounds(bounds: Bounds): void;
    getBounds(): Promise<Bounds>;
  };

  bluetooth: {
    /**
     * Grants this window a transient user activation so requestDevice() can
     * be called without a click (used for reconnect on start).
     */
    grantUserGesture(): Promise<void>;
    /**
     * Tells main how to answer the NEXT chooser: with a device id, main
     * selects it as soon as it is seen (or cancels after timeoutMs); with
     * null the list is forwarded to onPickerDevices for the user to choose.
     */
    prepareChooser(autoSelect: { deviceId: string; timeoutMs: number } | null): Promise<void>;
    onPickerDevices(listener: (devices: PickerDevice[]) => void): () => void;
    pick(deviceId: string): void;
    cancelPicker(): void;
  };

  rides: {
    list(): Promise<RideListItem[]>;
    /**
     * The full recorded ride (all samples), or null if there is none with that id or its file
     * is unreadable. Used to compute community facts for rides saved before that feature.
     */
    load(id: string): Promise<RecordedRide | null>;
    /** Writes the ride JSON (atomic). Called periodically while riding and once at the end. */
    save(ride: RecordedRide, finished: boolean): Promise<void>;
    /** Encodes and writes the .fit next to the JSON, then offers "Save as…". Returns the path or null. */
    exportFit(id: string): Promise<string | null>;
    delete(id: string): Promise<void>;
    openFolder(): Promise<void>;
  };

  /**
   * Scenery along routes (docs/adr/0011-osm-scenery.md): the one network request it needs, and
   * where the result is kept (one file per route next to the routes; IndexedDB in the browser).
   */
  scenery: {
    /**
     * Sends one Overpass query (POST) and returns the answer. `server` is a place in the list
     * the host makes from the settings itself (`overpassServers`; 0 = the configured one): no
     * other address can be asked. `requestId` lets `cancelOverpass` abort it. Rejects on a
     * network failure, a timeout or a refused endpoint.
     */
    overpass(requestId: string, query: string, server: number): Promise<OverpassReply>;
    /** The same server's `/api/status` page (when may this computer ask again?). */
    overpassStatus(requestId: string, server: number): Promise<string>;
    cancelOverpass(requestId: string): void;
    /** The stored scenery text of a route, or null. */
    load(routeId: string): Promise<string | null>;
    /** Stores (replaces) a route's scenery; the text is validated first. */
    save(routeId: string, text: string): Promise<void>;
    remove(routeId: string): Promise<void>;
    /** Routes with stored scenery and its size. */
    list(): Promise<SceneryFileInfo[]>;
    /** Answers of an import that is not complete yet, one text per section of the route. */
    listParts(routeId: string): Promise<SceneryPartInfo[]>;
    loadPart(routeId: string, key: string): Promise<string | null>;
    savePart(routeId: string, key: string, text: string): Promise<void>;
    removeParts(routeId: string): Promise<void>;
  };

  /**
   * The weather of a day along routes (docs/adr/0012-historical-wind.md): the one request it
   * needs. The result is kept next to the route by the renderer (route storage).
   */
  weather: {
    /**
     * Sends one GET to Settings.weather.archiveUrl with `query` (the part after "?") and
     * returns the answer. `requestId` lets `cancelArchive` abort it. Rejects on a network
     * failure, a timeout or a refused endpoint.
     */
    archive(requestId: string, query: string): Promise<OverpassReply>;
    cancelArchive(requestId: string): void;
  };

  /**
   * Web Push to friends' phones (ADR 0015). Absent in the browser build: push services do not
   * allow cross-origin requests from web pages.
   */
  push?: {
    send(request: PushSendRequest): Promise<PushSendResult[]>;
  };

  /**
   * Freilauf Wrap's "Save as image" (docs/wrap.md): writes a PNG made in the window. On the
   * desktop a "Save as…" dialog asks where; in the browser it is a download. Returns where it
   * went (the file name in the browser), or null when cancelled. Absent where not possible.
   */
  images?: {
    savePng(fileName: string, bytes: Uint8Array): Promise<string | null>;
  };

  /** Share with my watch (desktop on Windows; the browser build reports it as unavailable). */
  watchRelay: {
    getStatus(): Promise<WatchRelayStatus>;
    /** Fires on every status change; also delivers the current value on subscribe. */
    onStatus(listener: (status: WatchRelayStatus) => void): () => void;
  };

  diagnostics: {
    /**
     * Appends a raw line to the diagnostic log at debug level (source "ble").
     * Kept for compatibility; prefer log().
     */
    bleLog(line: string): void;
    /** Path of the current log file (`userData/logs/freilauf.log`). */
    logFilePath(): Promise<string>;
    /**
     * Writes one event to the always-on diagnostic log. Fire-and-forget,
     * batched; never throws. `source` is a short lowercase tag such as
     * "ble", "ride", "p2p", "renderer". `context` must be JSON-serialisable;
     * it is redacted and truncated before it is written (docs/diagnostics.md).
     */
    log(level: LogLevel, source: string, message: string, context?: LogContext): void;
    /** Where the log files are and how big they are (current file first). */
    getLogInfo(): Promise<LogInfo>;
    /** Opens the log folder in the file manager. */
    openLogFolder(): Promise<void>;
    /**
     * Asks where to save, then writes one text file with the rotated logs and
     * the current one (oldest first, newest last). Returns the path, or null
     * when the user cancelled.
     */
    exportLog(): Promise<string | null>;
    /** The last `maxBytes` (capped at 1 MB) of the log, starting at a line boundary. */
    readRecent(maxBytes: number): Promise<string>;
  };
}

/** One Overpass answer as the host received it. */
export interface OverpassReply {
  status: number;
  text: string;
  /** Seconds from a Retry-After header, or null. */
  retryAfterS: number | null;
}

export interface SceneryFileInfo {
  routeId: string;
  bytes: number;
}

export interface SceneryPartInfo {
  key: string;
  savedAt: number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogContext = Record<string, unknown>;

export interface LogInfo {
  /** Folder that holds the log files. */
  directory: string;
  /** Current file first, then the rotated ones (newest to oldest). */
  files: { name: string; bytes: number }[];
}
