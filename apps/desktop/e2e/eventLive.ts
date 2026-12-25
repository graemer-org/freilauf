/** Quick events as the live state has them, for the stage of the ride scenes (sceneStage.ts). */
import {
  RIDE_EVENT_INFO,
  type RideEventKind,
  type RideEventLive,
  type RideEventPhase,
} from '../src/shared/rideEvents';

/** Metres to the place of an event as each phase is pictured. */
const AHEAD: Record<RideEventPhase, number> = { announce: 48, act: 24, made: 7, missed: 5 };
const AGE: Record<RideEventPhase, number> = { announce: 1.8, act: 3, made: 0.7, missed: 0.9 };
const AT_SPOT: readonly RideEventKind[] = ['crossing', 'light', 'pothole', 'branch', 'cow'];

export function eventLive(
  kind: RideEventKind,
  phase: RideEventPhase,
  over: Partial<RideEventLive> = {},
): Record<string, unknown> {
  const { reaction } = RIDE_EVENT_INFO[kind];
  const done = phase === 'made' || phase === 'missed';
  const windowS = reaction === 'dodge' ? 3 : 8;
  const active: RideEventLive = {
    seq: 1,
    kind,
    reaction,
    phase,
    ageS: reaction === 'dodge' && phase === 'act' ? 1 : AGE[phase],
    remainingS: done ? 0 : phase === 'announce' ? windowS : windowS * 0.6,
    windowS,
    target: { sprint: 215, cadence: 96, ease: 95, dodge: null }[reaction],
    progress: phase === 'made' ? 1 : phase === 'act' && reaction !== 'dodge' ? 0.5 : 0,
    aheadM: AT_SPOT.includes(kind) || kind === 'townSprint' ? AHEAD[phase] : null,
    mapped: kind === 'townSprint',
    ...(kind === 'townSprint' ? { place: 'Oberau' } : {}),
    ...(kind === 'townSprint' && done ? { sprint: { timeS: 4.6, bestS: 4.9 } } : {}),
    points: phase === 'made' ? 14 : 0,
    ...over,
  };
  return {
    events: { off: null, on: true, active, seen: 4, made: 3, streak: 3, bestStreak: 3, points: 36 },
  };
}
