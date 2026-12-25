/**
 * Drafting and simulated passing groups (docs/drafting.md, ADR 0022): the data every window
 * shares. The groups are made up on this computer: they are never sent to anyone, never shown on
 * the public board and always called "simulated" where they are named.
 */
import type { EventFrequency } from './rideEvents';

/** Settings → Drafting. */
export interface DraftingSettings {
  /** Riding close behind someone saves drag and makes the trainer lighter. */
  enabled: boolean;
  /** Also behind the own ghost (off: the ghost is only raced). */
  ghost: boolean;
  /** How often a simulated group comes by. */
  groups: EventFrequency;
  /** A group may ask for a turn at the front. */
  turns: boolean;
}

export const DEFAULT_DRAFTING: DraftingSettings = {
  enabled: true,
  ghost: false,
  groups: 'normal',
  turns: true,
};

export type GroupKind = 'touring' | 'chainGang' | 'pair' | 'strongRider';
export const GROUP_KINDS: readonly GroupKind[] = ['touring', 'chainGang', 'pair', 'strongRider'];

/** The name of a kind; the size is said next to it. */
export const GROUP_LABEL: Record<GroupKind, string> = {
  touring: 'Touring group',
  chainGang: 'Chain gang',
  pair: 'Two riders',
  strongRider: 'Strong rider',
};

/**
 * `coming`: from behind, or still a way ahead; `passing`: beside the rider or a few metres ahead,
 * and the rider is not on the wheel; `in`: the rider rides with them; `leaving`: it is over.
 */
export type GroupPhase = 'coming' | 'passing' | 'in' | 'leaving';

/** A turn at the front: asked for, on the way there, there, and back in line. */
export type TurnPhase = 'asked' | 'toFront' | 'front' | 'back';

export interface PassingRider {
  /** Metres ahead (+) or behind (−) of the rider. */
  gapM: number;
  /** Metres beside the rider's usual line, + to the right. */
  sideM: number;
}

export interface PassingGroupLive {
  /** Counts up per group of the ride. */
  seq: number;
  kind: GroupKind;
  /** Whether it comes from behind, or is caught up with. */
  from: 'behind' | 'ahead';
  phase: GroupPhase;
  /** Seconds since this phase (and since this turn's phase) began. */
  ageS: number;
  /** The front rider first. */
  riders: PassingRider[];
  speedMps: number;
  /** The rider rides with the group. */
  joined: boolean;
  /** Seconds with the group so far. */
  stayS: number;
  /** W that hold the group's speed alone in the wind: what hanging on takes for a moment. */
  holdW: number;
  turn: { phase: TurnPhase; ageS: number; remainingS: number; asked: boolean } | null;
  /** How it ended; null while it lasts and when it just rode on. */
  end: 'dropped' | 'rodeAway' | 'turnedOff' | null;
  /** 0 … 1: comes into and goes out of the picture. */
  fade: number;
  /** Picks the jersey colours, 0 … 1. */
  tone: number;
}

/** Why no group comes now. */
export type GroupsOff = 'settings' | 'ride' | 'workout' | 'interval' | 'test' | 'groupRide';

export interface PassingLive {
  /** null: groups come. */
  off: GroupsOff | null;
  /** They are switched on for this ride. */
  on: boolean;
  active: PassingGroupLive | null;
  /** Groups the rider hung on to, turns at the front, and the longest stay (s). */
  joined: number;
  pulls: number;
  longestS: number;
}

/** The draft the rider is in, as published. */
export interface DraftLive {
  /** Share of the drag saved now, 0 … 0.42 (smoothed: what physics and trainer use). */
  saving: number;
  /** W it saves at this speed. */
  savedW: number;
  /** Who gives it; the last one while it fades. */
  behind: 'rider' | 'group' | 'ghost' | null;
  /** In a draft of this ride so far. */
  timeS: number;
  distanceM: number;
  /** Someone is right ahead, but the rider steers beside their line. */
  outOfLine?: true;
}

export const GROUPS_SWITCH_KEY = 'G';
export const TURN_KEY = 'T';

/** From this saving on the indicator shows, and a cue says so (it leaves again below the half). */
export const DRAFT_SHOWN = 0.06;

export const riders = (n: number): string => `${n} ${n === 1 ? 'rider' : 'riders'}`;

/** "Draft −24 %". */
export const draftText = (d: Pick<DraftLive, 'saving'>): string =>
  `Draft −${Math.round(d.saving * 100)} %`;

/** What the card says now; null when there is nothing to say (a quiet stay in the group). */
export function groupCard(
  g: PassingGroupLive,
  drafted: boolean,
): { title: string; line: string; tone: 'news' | 'act' | 'good' | 'quiet' } | null {
  const what = `${GROUP_LABEL[g.kind]}, simulated`;
  const one = g.riders.length === 1;
  if (g.phase === 'coming') {
    if (g.from === 'behind')
      return {
        title: one ? 'Rider coming' : `Group coming – ${riders(g.riders.length)}`,
        line: what,
        tone: 'news',
      };
    return g.ageS < 6
      ? {
          title: one ? 'Rider ahead' : `Group ahead – ${riders(g.riders.length)}`,
          line: what,
          tone: 'news',
        }
      : null;
  }
  if (g.phase === 'passing') {
    if (g.from === 'ahead')
      return {
        title: one ? 'Sit in or ride past' : 'Join in or ride past',
        line: `They ride ${Math.round(g.speedMps * 3.6)} km/h`,
        tone: 'news',
      };
    const tail = g.riders.at(-1)?.gapM ?? 0;
    return {
      title: tail > 0.6 ? 'Hang on now!' : one ? 'Hang on to the wheel?' : 'Hang on to the last?',
      line: `About ${g.holdW} W for a moment`,
      tone: 'act',
    };
  }
  if (g.phase === 'leaving') {
    if (g.end === null || g.ageS >= 4) return null;
    return {
      title:
        g.end === 'dropped'
          ? 'You let them go'
          : g.end === 'rodeAway'
            ? 'You rode away'
            : 'They turn off',
      line: `${stay(g.stayS)} together`,
      tone: 'quiet',
    };
  }
  const t = g.turn;
  if (t?.phase === 'asked')
    return { title: 'Your turn at the front?', line: 'Or just stay in line', tone: 'act' };
  if (t?.phase === 'toFront')
    return { title: 'They let you through', line: 'Keep your pace', tone: 'news' };
  if (t?.phase === 'front')
    return {
      title: 'You lead',
      line: t.asked ? `${Math.ceil(t.remainingS)} s in the wind` : 'In the wind',
      tone: 'act',
    };
  if (t?.phase === 'back')
    return { title: 'Thanks! Ease off', line: 'Let them come past', tone: 'good' };
  const tail = g.riders.at(-1)?.gapM ?? 0;
  if (tail > 6 && g.stayS > 5)
    return { title: 'Close the gap', line: `${Math.round(tail)} m behind`, tone: 'act' };
  if (g.ageS < 5)
    return {
      title: 'On the wheel',
      line: drafted ? 'Out of the wind: ease off a little' : 'Stay close behind',
      tone: 'good',
    };
  return null;
}

/** "45 s", "12 min". */
export const stay = (s: number): string =>
  s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`;
