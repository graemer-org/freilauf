/** Pure helpers for the overlay (no React, no DOM) — unit-tested directly. */
import { DRAFT_SHOWN, draftText, groupCard } from '../../../shared/drafting';
import type { ConnectionState, DeviceKind } from '@freilauf/devices';
import type { RideSnapshot } from '@freilauf/session';
import type { Bounds, LiveState } from '../../../shared/contract';
import type { PowerUpKind } from '../../../shared/powerUps';
import {
  HIDDEN_GAP,
  ITEM_KEYS,
  RUMBLE_NAME,
  POWER_UP_INFO,
  POWER_UP_KEY,
  formatSignedM,
  gapsHidden,
  ROUGH_LABEL,
} from '../../../shared/powerUps';
import { reminderTitle } from '../../../shared/reminders';
import { eventAsk, eventResult, RIDE_EVENT_INFO } from '../../../shared/rideEvents';
import { aheadCue, episodeProgress } from '../../main/ui/episodeView';
import { formatGap } from '../../main/ui/format';
import { ghostPill } from '../../main/ui/ghostView';
import { windIndicator } from '../../main/ui/weatherView';

/** The ghost rider's pill (docs/ghost.md): "Ghost  +12 m · +2.1 s"; null without a race. */
export function overlayGhostPill(live: LiveState | null | undefined) {
  if (!live || live.ride.state === 'idle') return null;
  return ghostPill(live.ghost);
}

/** The wind pill while riding a route with a day's wind: "Wind · Headwind 14 km/h". */
export function overlayWindPill(
  live: LiveState | null | undefined,
): { text: string; detail: string; kind: string } | null {
  if (!live || live.ride.state === 'idle') return null;
  const ind = windIndicator(live.wind);
  if (!ind || !live.wind?.active) return null;
  return { text: 'Wind', detail: ind.text, kind: ind.kind };
}

/**
 * Friends watching and the cheer of the moment (docs/companion.md): "2 watching" and, while a
 * cheer is shown, "👏 Anna · Clap". Display only.
 */
export function overlaySocialPills(live: LiveState | null | undefined): {
  watching: string | null;
  cheer: { id: number; text: string; detail: string } | null;
  /** A chalk message just ridden over: "✎ Anna: Auf geht’s!" (ADR 0014). */
  chalk?: { id: number; text: string } | null;
} {
  const social = live?.social;
  if (!social) return { watching: null, cheer: null };
  const k = social.chalk;
  const chalk =
    k && Number.isFinite(k.id) && typeof k.text === 'string' && k.text.trim()
      ? { id: k.id, text: [...k.text.replace(/[\u0000-\u001f\u007f]/g, ' ')].slice(0, 80).join('') }
      : null;
  const n = Number.isFinite(social.watching) ? Math.max(0, Math.floor(social.watching)) : 0;
  const c = social.cheer;
  return {
    watching: n > 0 ? `${n} watching` : null,
    cheer: c
      ? {
          id: c.id,
          text: `${c.emoji} ${c.from}`,
          detail: c.count > 1 ? `${c.text} ×${c.count}` : c.text,
        }
      : null,
    ...(chalk ? { chalk } : {}),
  };
}

export const MIN_WIDTH = 160;
export const MIN_HEIGHT = 80;
export const MAX_GROUP_ROWS = 8;

/**
 * New window bounds while dragging the bottom-right resize grip. Position is
 * kept; size follows the pointer's screen-space delta, clamped to the minimum.
 */
export function computeResizeBounds(
  start: Bounds,
  startPointer: { screenX: number; screenY: number },
  pointer: { screenX: number; screenY: number },
): Bounds {
  const dx = pointer.screenX - startPointer.screenX;
  const dy = pointer.screenY - startPointer.screenY;
  return {
    ...start,
    width: Math.max(MIN_WIDTH, Math.round(start.width + dx)),
    height: Math.max(MIN_HEIGHT, Math.round(start.height + dy)),
  };
}

/** Shown in edit mode before any live data so the user sees what they are positioning. */
export const PLACEHOLDER_RIDE: RideSnapshot = {
  state: 'riding',
  elapsedS: 1834,
  distanceM: 14_250,
  speedMps: 9.2,
  powerW: 245,
  power3sW: 248,
  displayPowerW: 247,
  avgPowerW: 231,
  wattsPerKg: 3.3,
  cadenceRpm: 88,
  heartRateBpm: 142,
  gear: 12,
  gearCount: 24,
  gradePercent: 2.5,
};

export const PLACEHOLDER_LIVE: LiveState = {
  ride: PLACEHOLDER_RIDE,
  devices: {
    trainer: { name: 'Trainer', state: 'connected' },
    heartRate: { name: 'HR strap', state: 'connected' },
    controller: null,
  },
  group: {
    roomCode: 'EDIT',
    riders: [
      {
        peerId: 'placeholder-a',
        name: 'Rider ahead',
        distanceM: 14_330,
        speedMps: 9.4,
        powerW: 262,
        cadenceRpm: 90,
        heartRateBpm: 150,
        gear: 13,
        gapM: 80,
        stale: false,
      },
      {
        peerId: 'placeholder-b',
        name: 'Rider behind',
        distanceM: 14_200,
        speedMps: 9.0,
        powerW: 231,
        cadenceRpm: 84,
        heartRateBpm: null,
        gear: 11,
        gapM: -50,
        stale: true,
      },
    ],
  },
  localName: 'You',
  // Sample energy so calorie / fat tiles show something while arranging the overlay.
  energy: { kcal: 612, source: 'power', kcalPower: 612, kcalHr: null, fatG: 31, carbG: 79 },
};

const DEVICE_LABEL: Record<DeviceKind, string> = {
  trainer: 'Trainer',
  heartRate: 'Heart rate',
  controller: 'Controller',
};

const DEVICE_KINDS: readonly DeviceKind[] = ['trainer', 'heartRate', 'controller'];

export interface DeviceWarning {
  kind: DeviceKind;
  text: string;
}

function isTrouble(state: ConnectionState): state is 'reconnecting' | 'disconnected' {
  return state === 'reconnecting' || state === 'disconnected';
}

/**
 * Warnings for devices in trouble. The trainer always counts (riding without
 * it is pointless); other devices only once they were seen connected, so an
 * unused HR strap does not nag.
 */
export function deviceWarnings(
  devices: LiveState['devices'] | undefined,
  everConnected: ReadonlySet<DeviceKind>,
): DeviceWarning[] {
  if (!devices) return [];
  const out: DeviceWarning[] = [];
  for (const kind of DEVICE_KINDS) {
    const status = devices[kind];
    if (!status || !isTrouble(status.state)) continue;
    if (kind !== 'trainer' && !everConnected.has(kind)) continue;
    const label = DEVICE_LABEL[kind];
    out.push({
      kind,
      text: status.state === 'reconnecting' ? `${label} reconnecting…` : `${label} disconnected`,
    });
  }
  return out;
}

export interface GroupRow {
  key: string;
  name: string;
  gapM: number;
  /** The gap as shown: "+12 m", or "?" while hornets buzz around the local rider (Rumble). */
  gapText: string;
  powerW: number;
  heartRateBpm: number | null;
  stale: boolean;
  local: boolean;
}

/**
 * Group rows sorted by position (furthest ahead first), including the local
 * rider at gap 0. Capped at `max` rows; the local rider is always kept.
 */
export function groupRows(live: LiveState, max = MAX_GROUP_ROWS): GroupRow[] {
  const riders = live.group?.riders ?? [];
  const hidden = gapsHidden(live.powerUps);
  const rows: GroupRow[] = riders.map((r) => ({
    key: r.peerId,
    name: r.name,
    gapM: Number.isFinite(r.gapM) ? r.gapM : 0,
    gapText: hidden ? HIDDEN_GAP : formatGap(Number.isFinite(r.gapM) ? r.gapM : 0),
    powerW: r.powerW,
    heartRateBpm: r.heartRateBpm,
    stale: r.stale,
    local: false,
  }));
  rows.push({
    key: '__local__',
    name: live.localName,
    gapM: 0,
    gapText: formatGap(0),
    powerW: live.ride.displayPowerW ?? live.ride.powerW,
    heartRateBpm: live.ride.heartRateBpm,
    stale: false,
    local: true,
  });
  // Stable sort; on equal gap the local rider goes first.
  rows.sort((a, b) => b.gapM - a.gapM || Number(b.local) - Number(a.local));
  if (rows.length <= max) return rows;
  const top = rows.slice(0, max);
  if (top.some((r) => r.local)) return top;
  const local = rows.find((r) => r.local);
  return local ? [...rows.slice(0, max - 1), local] : top;
}

export interface WorkoutStrip {
  label: string;
  /** "240 W", "Free ride" or "Done". */
  target: string;
  /** Step countdown, e.g. "3:12"; empty once finished. */
  countdown: string;
  /** Progress through the current step, 0…1. */
  progress: number;
  cue: string | null;
  finished: boolean;
  /**
   * Episode workouts: what comes next, shortly before it ("in 10 s: 3 min hard · 250 W"), or the
   * note after "hard now"; null otherwise.
   */
  ahead: { text: string; tone: 'cue' | 'info' | 'warn' } | null;
  /** Episode workouts: a thin line for the whole episode and the time left. */
  episode: { progress: number; left: string } | null;
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** What the overlay's workout strip shows; null when there is no running workout. */
export function workoutStrip(workout: LiveState['workout']): WorkoutStrip | null {
  if (!workout || !workout.started) return null;
  if (workout.finished) {
    return {
      label: 'Workout complete',
      target: 'Done',
      countdown: '',
      progress: 1,
      cue: null,
      finished: true,
      ahead: null,
      episode: episodeProgress(workout),
    };
  }
  const span = workout.segmentElapsedS + workout.segmentRemainingS;
  const progress = span > 0 ? Math.min(1, Math.max(0, workout.segmentElapsedS / span)) : 0;
  const target =
    workout.mode === 'erg' && workout.targetPowerW !== null && Number.isFinite(workout.targetPowerW)
      ? `${Math.round(workout.targetPowerW)} W`
      : 'Free ride';
  return {
    label: workout.label,
    target,
    countdown: clock(workout.segmentRemainingS),
    progress,
    cue: workout.cue ? workout.cue : null,
    finished: false,
    ahead: aheadOf(workout),
    episode: episodeProgress(workout),
  };
}

function aheadOf(workout: NonNullable<LiveState['workout']>): WorkoutStrip['ahead'] {
  const notice = workout.episode?.notice;
  if (notice) return { text: notice.text, tone: notice.tone };
  const cue = aheadCue(workout);
  return cue ? { text: cue, tone: 'cue' } : null;
}

export interface RouteStrip {
  name: string;
  /** "12.4 km to go", or "Route complete". */
  left: string;
  /** Climbing still to come, e.g. "↑ 320 m"; empty once done. */
  climb: string;
  /** The gradient under the rider, e.g. "+4.5 %". */
  grade: string;
  /** "Lap 2" on a loop after the first lap; empty otherwise. */
  lap: string;
  finished: boolean;
}

function km(m: number): string {
  const v = Math.max(0, Number.isFinite(m) ? m : 0);
  return v < 1000 ? `${Math.round(v / 10) * 10} m` : `${(v / 1000).toFixed(1)} km`;
}

function gradeText(g: number): string {
  if (!Number.isFinite(g)) return '–';
  const r = Math.round(g * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(1)} %`;
}

/** What the overlay's route strip shows; null without a route. */
export function routeStrip(route: LiveState['route']): RouteStrip | null {
  if (!route) return null;
  if (route.finished) {
    return {
      name: route.name,
      left: 'Route complete',
      climb: '',
      grade: '',
      lap: '',
      finished: true,
    };
  }
  return {
    name: route.name,
    left: `${km(route.remainingM)} to go`,
    climb: `↑ ${Math.round(Math.max(0, route.ascentRemainingM))} m`,
    grade: gradeText(route.gradePercent),
    lap: route.lap > 1 ? `Lap ${route.lap}` : '',
    finished: false,
  };
}

/** One compact power-up line for the overlay: what is held, running or asked for. */
export interface PowerUpPill {
  key:
    | 'group'
    | 'draft'
    | 'reminder'
    | 'event'
    | 'challenge'
    | 'effect'
    | 'held'
    | 'hit'
    | 'slots'
    | 'guard'
    | 'puddle'
    | 'terrain';
  kind: PowerUpKind | null;
  text: string;
  /** Quieter second part, e.g. "212 W now", "+38 m". */
  detail: string;
  /** Highlighted (a power-up ready to use, a target being met). */
  active: boolean;
  /** Rumble: the colour of the marker (the text says what it is too). */
  tone?: 'attack' | 'guard';
}

/** The group panel's heading in a Rumble (absent in a normal ride). */
export function groupModeLabel(live: LiveState | null): string | null {
  return live?.group?.mode === 'rumble' ? RUMBLE_NAME : null;
}

/**
 * Freilauf Rumble in the overlay (at most four pills): a hit slowing the rider ("Water bottle
 * from Ben · 7 s"), the two slots ("L Water bottle · R Rain cape", with the keys when one can
 * be used), the own boost or the challenge (or a puddle just ahead), and the cape or
 * protection; the race offset rides along once.
 */
export function rumblePills(pu: LiveState['powerUps']): PowerUpPill[] {
  const c = pu?.rumble;
  if (!pu || !c) return [];
  const out: PowerUpPill[] = [];
  if (c.hit?.repair) {
    out.push({
      key: 'hit',
      kind: 'tool',
      text: c.hit.kind === 'chain' ? 'Chain going back on' : 'Fixing the flat',
      detail: `${Math.ceil(c.hit.repair.remainingS)} s`,
      active: true,
      tone: 'guard',
    });
  } else if (c.hit) {
    const k = c.hit.kind;
    const name = k === 'tacks' ? 'Flat tyre' : k === 'chain' ? 'Chain off' : POWER_UP_INFO[k].label;
    out.push({
      key: 'hit',
      kind: k,
      text: `${name} from ${c.hit.by}`,
      detail: `${k === 'hornets' ? 'gaps hidden · ' : ''}${Math.ceil(c.hit.remainingS)} s`,
      active: true,
      tone: 'attack',
    });
  }
  if (c.terrain) {
    out.push({
      key: 'terrain',
      kind: 'rough',
      text: ROUGH_LABEL[c.terrain.variant],
      detail: `${c.terrain.by}’s rough section`,
      active: true,
      tone: 'attack',
    });
  }
  const label = (k: PowerUpKind | null) => (k ? POWER_UP_INFO[k].label : '–');
  const ready = c.slots.map((k, i) => k !== null && c.slotNotes[i] === null);
  out.push({
    key: 'slots',
    kind: c.slots[0] ?? c.slots[1] ?? null,
    text: `L ${label(c.slots[0] ?? null)} · R ${label(c.slots[1] ?? null)}`,
    detail:
      ready[0] && ready[1]
        ? `${ITEM_KEYS.left} / ${ITEM_KEYS.right}`
        : ready[0]
          ? ITEM_KEYS.left
          : ready[1]
            ? ITEM_KEYS.right
            : '',
    active: ready.some(Boolean),
  });
  const offset = Math.round(pu.raceOffsetM) !== 0 ? formatSignedM(pu.raceOffsetM) : '';
  const guard: PowerUpPill | null = c.cape
    ? {
        key: 'guard',
        kind: 'cape',
        text: `Rain cape · ${Math.ceil(c.cape.remainingS)} s`,
        detail: '',
        active: true,
        tone: 'guard',
      }
    : c.protection
      ? {
          key: 'guard',
          kind: null,
          text: `Protected · ${Math.ceil(c.protection.remainingS)} s`,
          detail: '',
          active: true,
          tone: 'guard',
        }
      : null;
  const puddle = c.puddles.find((p) => !p.own && p.aheadM > 0 && p.aheadM <= 150);
  if (pu.challenge) {
    out.push({
      key: 'challenge',
      kind: null,
      text: `Hold ${pu.challenge.targetW} W · ${Math.ceil(pu.challenge.remainingS)} s`,
      detail: `${pu.challenge.powerW} W now`,
      active: pu.challenge.powerW >= pu.challenge.targetW * 0.95,
    });
  } else if (pu.effect) {
    out.push({
      key: 'effect',
      kind: pu.effect.kind,
      text:
        pu.effect.phase === 'armed'
          ? `${POWER_UP_INFO[pu.effect.kind].label} · armed`
          : `${POWER_UP_INFO[pu.effect.kind].label} · ${Math.ceil(pu.effect.remainingS)} s`,
      detail: offset,
      active: pu.effect.phase === 'active',
    });
  } else if (puddle) {
    const tacks = puddle.kind === 'tacks';
    out.push({
      key: 'puddle',
      kind: tacks ? 'tacks' : 'puddle',
      text: `${tacks ? 'Tacks' : 'Mud puddle'} ahead · ${Math.max(1, Math.round(puddle.aheadM))} m`,
      detail: offset,
      active: false,
      tone: 'attack',
    });
  } else if (offset && !guard) {
    out.push({ key: 'effect', kind: null, text: 'Race', detail: offset, active: false });
  }
  if (guard) out.push({ ...guard, detail: out.some((p) => p.detail === offset) ? '' : offset });
  return out.slice(0, 4);
}

/** The quick event of the moment (docs/events.md) as a pill; [] without one. */
export function eventPill(events: LiveState['events']): PowerUpPill[] {
  const e = events?.active;
  if (!events || !e) return [];
  const info = RIDE_EVENT_INFO[e.kind];
  const open = e.phase === 'announce' || e.phase === 'act';
  return [
    {
      key: 'event',
      kind: null,
      text: open ? info.title : e.phase === 'made' ? info.made : info.missed,
      detail: open ? eventAsk(e) : eventResult(e, events.streak, events.missCostM),
      active: open || e.phase === 'made',
    },
  ];
}

/**
 * A simulated group (what its card says) and the draft as pills; [] without either. While the
 * draft lasts, it stands next to what the group is up to.
 */
export function draftingPills(live: LiveState | null | undefined): PowerUpPill[] {
  const out: PowerUpPill[] = [];
  const d = live?.draft;
  const drafted = !!d && d.saving >= DRAFT_SHOWN;
  const g = live?.passing?.active;
  const card = g ? groupCard(g, drafted) : null;
  if (card)
    out.push({
      key: 'group',
      kind: null,
      text: card.title,
      detail: card.line,
      active: card.tone !== 'quiet',
    });
  if (d && drafted)
    out.push({
      key: 'draft',
      kind: null,
      text: draftText(d),
      detail: d.savedW > 0 ? `${d.savedW} W saved` : '',
      active: false,
    });
  return out;
}

/** The drink or eat reminder on screen (docs/reminders.md) as a pill; [] without one. */
export function reminderPill(reminders: LiveState['reminders']): PowerUpPill[] {
  const r = reminders?.active;
  if (!r) return [];
  return [
    {
      key: 'reminder',
      kind: null,
      text: reminderTitle(r.kinds),
      detail: r.text,
      active: true,
      tone: 'guard',
    },
  ];
}

/** What the overlay shows about power-ups (at most two pills); [] without any. */
export function powerUpPills(pu: LiveState['powerUps']): PowerUpPill[] {
  if (!pu) return [];
  if (pu.rumble) return rumblePills(pu);
  const out: PowerUpPill[] = [];
  const ch = pu.challenge;
  if (ch) {
    const s = Math.ceil(ch.remainingS);
    out.push({
      key: 'challenge',
      kind: null,
      text: `Hold ${ch.targetW} W · ${s} s`,
      detail: `${ch.powerW} W now`,
      active: ch.powerW >= ch.targetW * 0.95,
    });
  }
  const gain = pu.raceOffsetM >= 1 ? `+${Math.round(pu.raceOffsetM)} m` : '';
  if (pu.effect) {
    const name = POWER_UP_INFO[pu.effect.kind].label;
    out.push({
      key: 'effect',
      kind: pu.effect.kind,
      text:
        pu.effect.phase === 'armed'
          ? `${name} · armed`
          : `${name} · ${Math.ceil(pu.effect.remainingS)} s`,
      detail: gain,
      active: pu.effect.phase === 'active',
    });
  } else if (pu.held) {
    out.push({
      key: 'held',
      kind: pu.held,
      text: `${POWER_UP_INFO[pu.held].label}${pu.canActivate ? ' ready' : ''}`,
      detail: pu.canActivate ? `side button / ${POWER_UP_KEY}` : gain,
      active: pu.canActivate,
    });
  } else if (gain) {
    out.push({ key: 'effect', kind: null, text: 'Power-ups', detail: gain, active: false });
  }
  return out.slice(0, 2);
}
