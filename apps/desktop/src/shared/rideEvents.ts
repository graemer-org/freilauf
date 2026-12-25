/**
 * Quick events during a ride (docs/events.md, ADR 0021): the data every window shares — which
 * events there are, what they ask for and what the live state says about them. Events only score;
 * they never touch speed, resistance or the recording.
 */

/** How the rider reacts: a short push, a faster cadence, easing off, or a button press. */
export type EventReaction = 'sprint' | 'cadence' | 'ease' | 'dodge';

export type RideEventKind =
  | 'dog'
  | 'crossing'
  | 'light'
  | 'townSprint'
  | 'tractor'
  | 'car'
  | 'pothole'
  | 'branch'
  | 'gust'
  | 'cow';

export const RIDE_EVENT_KINDS: readonly RideEventKind[] = [
  'dog',
  'crossing',
  'light',
  'townSprint',
  'tractor',
  'car',
  'pothole',
  'branch',
  'gust',
  'cow',
];

/** Settings → Quick events. */
export type EventFrequency = 'off' | 'rare' | 'normal' | 'often';
export const EVENT_FREQUENCIES: readonly EventFrequency[] = ['off', 'rare', 'normal', 'often'];

export interface EventSettings {
  frequency: EventFrequency;
  /**
   * Rides with a structured workout: on or off per workout id (absent = off). Episode workouts
   * share one entry (EPISODE_EVENTS_KEY), as each is made anew.
   */
  workouts: Record<string, boolean>;
}

export const DEFAULT_EVENTS: EventSettings = { frequency: 'normal', workouts: {} };
export const EPISODE_EVENTS_KEY = 'episode';
/** Remembered choices; the oldest go first. */
export const MAX_EVENT_WORKOUTS = 200;

/** The key a workout's choice is remembered under. */
export function eventWorkoutKey(workoutId: string): string {
  return workoutId.startsWith('episode-') ? EPISODE_EVENTS_KEY : workoutId;
}

/** Whether a ride with this workout (null: without) starts with events on. */
export function eventsOnByDefault(
  settings: EventSettings | undefined,
  workoutId: string | null,
): boolean {
  if (!settings || settings.frequency === 'off') return false;
  return workoutId === null || settings.workouts[eventWorkoutKey(workoutId)] === true;
}

export interface RideEventInfo {
  /** In Settings, the summary and the Wrap. */
  label: string;
  reaction: EventReaction;
  /** The headline while it comes and while it lasts. */
  title: string;
  /** What it says when it went well or not. Friendly either way. */
  made: string;
  missed: string;
}

export const RIDE_EVENT_INFO: Record<RideEventKind, RideEventInfo> = {
  dog: {
    label: 'Dog on your heels',
    reaction: 'sprint',
    title: 'Dog behind you!',
    made: 'The dog gives up',
    missed: 'Dog got your bottle',
  },
  crossing: {
    label: 'Level crossing',
    reaction: 'sprint',
    title: 'Barrier closing!',
    made: 'Through in time',
    missed: 'Limbo dancing!',
  },
  light: {
    label: 'Traffic light',
    reaction: 'sprint',
    title: 'Light turning!',
    made: 'Made the green',
    missed: 'Amber. Nobody saw it',
  },
  townSprint: {
    label: 'Town-sign sprint',
    reaction: 'sprint',
    title: 'Town-sign sprint!',
    made: 'The sign is yours',
    missed: 'A snail was faster',
  },
  tractor: {
    label: 'Tractor ahead',
    reaction: 'sprint',
    title: 'Tractor! Get past',
    made: 'Past the tractor',
    missed: 'Stuck in the fumes',
  },
  car: {
    label: 'Car from behind',
    reaction: 'ease',
    title: 'Car behind you',
    made: 'The driver waves',
    missed: 'Honk honk!',
  },
  pothole: {
    label: 'Pothole',
    reaction: 'dodge',
    title: 'Pothole!',
    made: 'Dodged it',
    missed: 'Clonk! Teeth okay?',
  },
  branch: {
    label: 'Branch on the road',
    reaction: 'dodge',
    title: 'Branch!',
    made: 'Dodged it',
    missed: 'Crack! Free firewood',
  },
  gust: {
    label: 'Gust of wind',
    reaction: 'cadence',
    title: 'Gust of wind!',
    made: 'You spin through it',
    missed: 'There goes your cap',
  },
  cow: {
    label: 'Cow on the road',
    reaction: 'ease',
    title: 'Cow on the road',
    made: 'The cow nods',
    missed: 'Moo! How rude',
  },
};

export type RideEventPhase = 'announce' | 'act' | 'made' | 'missed';

/** The event of the moment. */
export interface RideEventLive {
  /** Counts up per event of the ride. */
  seq: number;
  kind: RideEventKind;
  reaction: EventReaction;
  phase: RideEventPhase;
  /** Seconds since this phase began. */
  ageS: number;
  /** Seconds left to react (0 once it is decided). */
  remainingS: number;
  windowS: number;
  /** What to reach: W for a push (at least) or easing off (at most), rpm for the cadence. */
  target: number | null;
  /** How much of the reaction is done, 0 … 1. */
  progress: number;
  /** Metres to its place on the road (negative: behind); null when it moves with the rider. */
  aheadM: number | null;
  /** It belongs to a place on the map (a real light, crossing or town sign). */
  mapped: boolean;
  /** The town of a town-sign sprint. */
  place?: string;
  /** Town-sign sprint, once decided: seconds for the last metres, and the best before it. */
  sprint?: { timeS: number; bestS: number | null };
  /** Points it brought (0 until made). */
  points: number;
}

/** Why no event comes now, for the switch in the ride view. */
export type EventsOff = 'settings' | 'ride' | 'workout' | 'interval' | 'test';

export interface RideEventsLive {
  /** null: events come. */
  off: EventsOff | null;
  /** They are switched on for this ride (even if a workout step holds them back now). */
  on: boolean;
  active: RideEventLive | null;
  seen: number;
  made: number;
  streak: number;
  bestStreak: number;
  points: number;
  /** Freilauf Rumble: metres of race position the last missed event cost (absent: none). */
  missCostM?: number;
}

/** The key that dodges, besides any button of the controller; and the switch for the ride. */
export const EVENT_DODGE_KEY = 'X';
export const EVENT_SWITCH_KEY = 'E';

/** What to do, in as few words as can be read at a glance. */
export function eventAsk(e: Pick<RideEventLive, 'reaction' | 'target'>): string {
  switch (e.reaction) {
    case 'sprint':
      return `Push! ${e.target ?? 0} W`;
    case 'cadence':
      return `Spin up! ${e.target ?? 0} rpm`;
    case 'ease':
      return `Ease off below ${e.target ?? 0} W`;
    case 'dodge':
      return 'Press any button';
  }
}

/** The small line under the headline of a finished event. */
export function eventResult(e: RideEventLive, streak: number, missCostM = 0): string {
  if (e.phase === 'missed')
    return missCostM > 0 ? `−${missCostM} m in the race` : 'Nothing lost. Next one!';
  const s = e.sprint;
  if (s && s.bestS !== null && s.timeS < s.bestS)
    return `New best: ${s.timeS.toFixed(1)} s (was ${s.bestS.toFixed(1)} s)`;
  if (s && s.bestS !== null) return `${s.timeS.toFixed(1)} s · your best ${s.bestS.toFixed(1)} s`;
  if (s) return `${s.timeS.toFixed(1)} s · your first time here`;
  return streak >= 2 ? `+${e.points} points · ${streak} in a row` : `+${e.points} points`;
}
