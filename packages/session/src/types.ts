/** One recorded data point (1 Hz). */
export interface RideSample {
  /** Unix epoch milliseconds. */
  timestamp: number;
  /** Seconds of moving/recorded time since the start of the ride. */
  elapsedS: number;
  powerW: number;
  cadenceRpm: number;
  heartRateBpm: number | null;
  speedMps: number;
  distanceM: number;
  gradePercent: number;
  /** 1-based virtual gear. */
  gear: number;
  /** Position on a route (degrees, WGS 84), when the ride followed one. */
  lat?: number;
  lon?: number;
  /** Elevation of the route at this point (m), when the ride followed one. */
  altitudeM?: number;
  /**
   * Route segment: 0 (or absent) from the start of the ride, +1 at every jump along the route
   * (docs/routes.md, "Choosing where to start, and jumping"). Positions within a segment are continuous; between segments
   * they are not, so the FIT file starts a new lap at each change and position-derived totals
   * (ascent, descent) never span two segments. Ridden distance stays continuous.
   */
  segment?: number;
}

/** Where on a route a distance is; see RideSession.setPositionSource. */
export interface RoutePositionFix {
  lat: number;
  lon: number;
  altitudeM: number;
  /** See RideSample.segment; omitted or 0 before the first jump. */
  segment?: number;
}

/**
 * The route a ride followed (docs/ghost.md): which one, and where on it each route segment
 * (RideSample.segment) started, so every sample's place along the route is known exactly:
 * `offsetsM[segment] + sample.distanceM`, counted from the route's start and continuing across
 * laps (lap 2 starts at `lengthM`). Nothing here is new information about the rider: the samples
 * already carry the positions; this only names the route they lie on.
 */
export interface RideRoute {
  /** routeBaseId of the route (shared copies of one route have the same base id). */
  id: string;
  lengthM: number;
  loop: boolean;
  /** Route position (m) at ridden distance 0 for each segment: [start point, after jump 1, …]. */
  offsetsM: number[];
  /**
   * Ridden with the historical wind of a day (docs/adr/0012-historical-wind.md): best times and
   * ghosts only compare rides with the same conditions. Absent = no wind.
   */
  weather?: RideWeather;
}

/** The conditions a ride was ridden in. */
export interface RideWeather {
  /** Which weather: the local start of its day's ride, "2025-06-14T09:12". */
  key: string;
  /** For people: "14 June 2025". */
  label: string;
}

/** How much of a ride was ridden in someone's slip (docs/drafting.md). */
export interface RideDrafting {
  timeS: number;
  distanceM: number;
}

export interface RecordedRide {
  id: string;
  name: string;
  /** Unix epoch milliseconds. */
  startedAt: number;
  riderMassKg: number;
  /**
   * The rider's FTP (W) when the ride was recorded, for the fat/carbohydrate estimate
   * (energy.ts). Absent in rides recorded before it was stored.
   */
  ftpW?: number;
  /** The route the ride followed; absent for free rides and rides recorded before it existed. */
  route?: RideRoute;
  /**
   * Ridden with the help of drafting (docs/drafting.md): behind other riders, a simulated group
   * or the ghost. Best times and ghosts only compare such a ride with others of its kind. Absent
   * = every metre was ridden alone in the wind.
   */
  drafting?: RideDrafting;
  samples: RideSample[];
  /**
   * Counters for Freilauf Wrap, the year in review (docs/wrap.md). Written once, when the ride
   * is finished; absent in autosaves and in rides recorded before it existed. Never part of the
   * FIT file, points or bests.
   */
  recap?: RideRecap;
}

/** Current version of RideRecap. Readers accept any version and use the fields they know. */
export const RIDE_RECAP_VERSION = 1;

/**
 * What happened around a ride that its samples do not show: counters only (docs/wrap.md). Every
 * field is optional and absent when it did not happen (no ghost, no Rumble, no cheers, …).
 */
export interface RideRecap {
  /** RIDE_RECAP_VERSION when written. */
  v: number;
  /** The computer's UTC offset (minutes east of UTC) when the ride started: its local time. */
  utcOffsetMin?: number;
  /** The route's name as the rider saw it (≤ 80 characters); absent without a route. */
  routeName?: string;
  /** A workout: which kind, and the minutes ridden with it. */
  workout?: { kind: 'workout' | 'episode' | 'ftpTest'; minutes: number };
  /** The race against the ghost: won (ahead at the end), by how many seconds (+ = ahead). */
  ghost?: { won: boolean; gapS: number; complete: boolean };
  /** Power-ups of a normal ride: picked up and used. */
  powerUps?: { picked: number; used: number };
  /**
   * Freilauf Rumble: items from feed bags, items used, hits landed on others and hits taken,
   * and how often each item kind was used.
   */
  rumble?: {
    feedBags: number;
    used: number;
    hitsGiven: number;
    hitsTaken: number;
    items?: Record<string, number>;
  };
  /**
   * Quick events on the road: how many came, how many were made, the longest run of them, and
   * how often each kind was made.
   */
  events?: { seen: number; made: number; bestStreak: number; kinds?: Record<string, number> };
  /**
   * Drafting (docs/drafting.md): time and distance in someone's slip; the simulated groups the
   * rider hung on to, the turns taken at their front and the longest stay with one.
   */
  drafting?: {
    timeS: number;
    distanceM: number;
    groups?: number;
    pulls?: number;
    longestS?: number;
  };
  /** Cheers received: from friends (by name) and anonymous ones from the public board. */
  cheers?: { named: number; anonymous: number; names?: string[] };
  /** Chalk messages on the road ridden over. */
  chalk?: { passed: number };
  /**
   * The ride had company (a group ride): how many others, and the names of those the rider
   * keeps as contacts (others are only counted).
   */
  company?: { riders: number; names?: string[] };
}

/** Live values shown in the main window and overlay. */
export interface RideSnapshot {
  state: 'idle' | 'riding' | 'paused';
  elapsedS: number;
  distanceM: number;
  speedMps: number;
  /** The fresh power reading (0 after a dropout); what is recorded, broadcast and used. */
  powerW: number;
  /** Rolling 3 s average while riding (else powerW); workouts and power-ups use it. */
  power3sW: number;
  /**
   * The power to show: powerW smoothed over Settings.ride.powerSmoothingS (powerSmoother.ts);
   * equals powerW when smoothing is off. Display only.
   */
  displayPowerW: number;
  /** Mean power of the samples recorded so far (as in the ride summary); 0 before any. */
  avgPowerW: number;
  /** displayPowerW per kg of rider. */
  wattsPerKg: number;
  cadenceRpm: number;
  heartRateBpm: number | null;
  gear: number;
  gearCount: number;
  gradePercent: number;
}
