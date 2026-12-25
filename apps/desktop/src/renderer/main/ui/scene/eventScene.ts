/**
 * Quick events in the ride scenes (docs/events.md): what of the live state is drawn between two
 * samples, and where whatever comes with an event is at a moment. Pure; positions are metres
 * ahead of the rider and right of the road's centre. Nothing here ever comes into the rider's
 * own line: what is level with them passes on the other lane or on the verge.
 */
import type {
  RideEventKind,
  RideEventLive,
  RideEventPhase,
  RideEventsLive,
} from '../../../../shared/rideEvents';
import { clamp01, ramp } from './roadOrder';

export interface EventSceneFrame {
  seq: number;
  kind: RideEventKind;
  phase: RideEventPhase;
  /** Seconds since the phase began, running on between two samples. */
  t: number;
  /** Seconds left to react. */
  leftS: number;
  windowS: number;
  /** How much of the reaction is done, 0 … 1. */
  progress: number;
  /** The place on the route it belongs to (m, continuous over laps); null: it moves along. */
  atM: number | null;
  /** A light, crossing or sign of the map: the surroundings draw it. */
  mapped: boolean;
}

/** The longest a sample is run on (s): it comes four times a second. */
const RUN_ON_S = 0.6;

export class EventSceneState {
  #live: RideEventLive | null = null;
  #atM: number | null = null;
  #sampledMs = 0;
  #riding = false;

  setLive(
    events: RideEventsLive | null | undefined,
    distanceM: number,
    nowMs: number,
    riding = true,
  ): void {
    const e = events?.active ?? null;
    this.#live = e;
    this.#sampledMs = nowMs;
    this.#riding = riding;
    this.#atM = e && e.aheadM !== null ? distanceM + e.aheadM : null;
  }

  update(nowMs: number): EventSceneFrame | null {
    const e = this.#live;
    if (!e) return null;
    const on = this.#riding ? Math.max(0, Math.min(RUN_ON_S, (nowMs - this.#sampledMs) / 1000)) : 0;
    return {
      seq: e.seq,
      kind: e.kind,
      phase: e.phase,
      t: e.ageS + on,
      leftS: Math.max(0, e.remainingS - (e.phase === 'act' ? on : 0)),
      windowS: e.windowS,
      progress: e.progress,
      atM: this.#atM,
      mapped: e.mapped,
    };
  }
}

/** What makes a frame of an event another picture when motion is reduced. */
export const eventKey = (e: EventSceneFrame | null): string =>
  e ? `${e.seq}${e.phase}${Math.round(e.progress * 4)}${Math.round(e.leftS)}` : '';

export interface Actor {
  /** Metres ahead of the rider (negative: behind) and right of the centre of the road. */
  aheadM: number;
  lat: number;
  alpha: number;
}

const ease = (v: number): number => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Beside the rider, on the other side of the centre line. */
const DOG_LAT = -0.4;

/** The dog comes up on the other lane; it drops back, or trots off ahead with the bottle. */
export function dogAt(e: EventSceneFrame, reduced: boolean): Actor {
  switch (e.phase) {
    case 'announce': {
      const t = reduced ? 1 : ease(e.t / 1.6);
      return { aheadM: mix(-2.6, 0.3, t), lat: DOG_LAT, alpha: reduced ? 1 : ramp(t, 0, 0.3) };
    }
    case 'act':
      return { aheadM: mix(0.6, -1.2, e.progress), lat: DOG_LAT, alpha: 1 };
    case 'made': {
      const t = clamp01(e.t / 1.6);
      return { aheadM: mix(-1.2, -2.8, t), lat: DOG_LAT - 0.1 * t, alpha: 1 - ramp(t, 0.35, 1) };
    }
    case 'missed': {
      const t = reduced ? 0.45 : clamp01(e.t / 3.2);
      return {
        aheadM: mix(0.6, 16, t),
        lat: mix(DOG_LAT, -3.9, t * t),
        alpha: 1 - ramp(t, 0.8, 1),
      };
    }
  }
}

/** The tractor is ahead on the rider's lane, pulls over for whoever pushes, and is passed. */
export function tractorAt(e: EventSceneFrame, reduced: boolean): Actor {
  const aside = 4.3;
  const lane = 1.45;
  switch (e.phase) {
    case 'announce':
      return {
        aheadM: reduced ? 26 : mix(52, 26, ease(e.t / 2.4)),
        lat: lane,
        alpha: reduced ? 1 : ramp(e.t, 0, 0.5),
      };
    case 'act':
      return {
        aheadM: mix(26, 12, e.progress),
        lat: mix(lane, aside, ease(e.progress)),
        alpha: 1,
      };
    case 'made': {
      const aheadM = reduced ? 7 : 12 - 5.5 * e.t;
      return { aheadM, lat: aside, alpha: ramp(aheadM, -2.6, -0.5) };
    }
    case 'missed': {
      const t = reduced ? 0 : e.t;
      return {
        aheadM: 26 + 2 * t * t,
        lat: lane,
        alpha: 1 - ramp(t, 2.6, 3.8),
      };
    }
  }
}

/** A car waits behind (only its lights show) and passes on the other lane. */
export function carAt(e: EventSceneFrame, reduced: boolean): Actor | null {
  if (e.phase === 'announce' || e.phase === 'act') return null;
  const t = reduced ? 1.3 : e.t;
  const aheadM = -3.4 + 7 * t + 3.5 * t * t;
  return { aheadM, lat: -1.62, alpha: 1 - ramp(aheadM, 45, 60) };
}

/** How brightly the lights of the car behind lie on the road, 0 … 1. */
export function headlights(e: EventSceneFrame): number {
  if (e.kind !== 'car') return 0;
  if (e.phase === 'announce') return ramp(e.t, 0, 1.2) * 0.7;
  if (e.phase === 'act') return 0.7 + 0.3 * e.progress;
  return 1 - ramp(e.t, 0, 0.5);
}

/** The cow stands across the lane and has walked on before the rider is there. */
export function cowAt(e: EventSceneFrame, distanceM: number): Actor | null {
  if (e.atM === null) return null;
  const aheadM = e.atM - distanceM;
  const away = Math.max(
    ramp(aheadM, 18, 7),
    e.phase === 'made' || e.phase === 'missed' ? ease(e.t / 2.5) : 0,
  );
  return { aheadM, lat: mix(0.9, 5.4, away), alpha: ramp(aheadM, 0.5, 2.5) };
}

/** Degrees the booms stand up from the road: closing for as long as there is time. */
export function boomAngle(e: EventSceneFrame, reduced: boolean): number {
  switch (e.phase) {
    case 'announce':
      return 82;
    case 'act':
      return mix(30, 82, clamp01(e.leftS / e.windowS));
    case 'made':
      return 34;
    case 'missed': {
      // Down, and once more up: it bounced.
      const bounce = reduced ? 0 : Math.abs(Math.sin(e.t * 5)) * 16 * Math.exp(-e.t * 1.6);
      return 4 + bounce;
    }
  }
}

/** What the light of the event shows; the green wave has the rest. */
export function eventLight(e: EventSceneFrame): 'green' | 'amber' {
  if (e.phase === 'missed') return 'amber';
  return e.phase === 'act' && e.leftS < 2 ? 'amber' : 'green';
}

/** The swerve round a pothole or a branch, metres to the left (0 without motion). */
export function swerveM(e: EventSceneFrame | null, distanceM: number, reduced: boolean): number {
  if (!e || reduced || e.atM === null || e.phase === 'missed' || e.progress < 1) return 0;
  if (e.kind !== 'pothole' && e.kind !== 'branch') return 0;
  const rel = e.atM - distanceM;
  return 1.05 * ease(ramp(rel, 16, 3)) * ease(ramp(rel, -9, -1.5));
}
