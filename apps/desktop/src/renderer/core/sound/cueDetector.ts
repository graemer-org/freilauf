/**
 * Finds the moments worth a sound by comparing one published live state with the last (~4×/s).
 * Pure and read-only: nothing in the ride knows that it is listened to (docs/sound.md, ADR 0018).
 */
import type { DeviceKind } from '@freilauf/devices';
import type { LiveState, WorkoutLive } from '../../../shared/contract';
import type { PowerUpKind } from '../../../shared/powerUps';
import type { CueName } from './cues';
import { DRAFT_SHOWN } from '../../../shared/drafting';
import type { EventReaction } from '../../../shared/rideEvents';
import type { StepAnnouncement } from './speech';

export interface CueInput {
  live: LiveState;
  ftpW: number;
  /** Episode workouts: whether the step at this workout second is a hard one. */
  hardAt?: ((workoutS: number) => boolean) | null;
  /** The other riders in the group; null while not in a group. */
  peers?: readonly string[] | null;
  /** Friends at the meeting point; null while it is closed. */
  friends?: readonly { id: string; riding: boolean }[] | null;
  /** The next chalk message in view on the road (a key that changes per message and lap). */
  chalkAhead?: string | null;
  /** Connected devices whose battery is low. */
  lowBatteries?: readonly DeviceKind[];
}

export type SoundAction =
  | { type: 'play'; cue: CueName; delayS?: number; group?: string; timed?: boolean }
  /** Silences and unbooks everything of a group (a countdown that was cancelled). */
  | { type: 'cancel'; group: string }
  | { type: 'say'; announcement: StepAnnouncement };

/**
 * A pre-roll is booked this long ahead. More than the 3 s it needs, so it is still complete when
 * a browser slows the page's timers to one per second.
 */
export const PREROLL_LEAD_S = 4.5;
/** Steps shorter than this end without a pre-roll. */
export const PREROLL_MIN_STEP_S = 6;
/** Spoken this long before the change, as in the on-screen "in 10 s: …". */
export const SPEECH_LEAD_S = 10;
/** Target changes smaller than this count as "the same". */
const SAME_W = 3;
/** Up to this share of FTP an easier step is a recovery. */
const RECOVERY_FTP = 0.65;
/** The ghost has to be this far behind or ahead to count as passed (no flutter side by side). */
const GHOST_CLEAR_M = 3;
/** A rider who drops out of the group for less than this did not leave. */
export const LEAVE_GRACE_MS = 6_000;

/** At most one sound about the draft in this time. */
export const DRAFT_CUE_GAP_MS = 8_000;

/** Items to use against others; the rest helps the rider. */
const MISCHIEF: ReadonlySet<PowerUpKind> = new Set<PowerUpKind>([
  'bottle',
  'puddle',
  'hornets',
  'tacks',
  'chain',
  'rough',
]);

const HIT_CUE: Partial<Record<PowerUpKind, CueName>> = {
  hornets: 'hit-hornets',
  tacks: 'flat-tyre',
  chain: 'chain-off',
};

const LOST_CUE: Record<DeviceKind, CueName> = {
  trainer: 'trainer-lost',
  heartRate: 'heart-rate-lost',
  controller: 'controller-lost',
};

/** By what the rider does about it: the ear learns four sounds, not ten. */
const EVENT_CUES: Record<EventReaction, { announce: CueName; made: CueName; missed: CueName }> = {
  sprint: { announce: 'event-sprint', made: 'event-sprint-made', missed: 'event-sprint-missed' },
  cadence: {
    announce: 'event-cadence',
    made: 'event-cadence-made',
    missed: 'event-cadence-missed',
  },
  ease: { announce: 'event-ease', made: 'event-ease-made', missed: 'event-ease-missed' },
  dodge: { announce: 'event-dodge', made: 'event-dodge-made', missed: 'event-dodge-missed' },
};

const DEVICE_KINDS = Object.keys(LOST_CUE) as DeviceKind[];

const segmentStart = (w: WorkoutLive): number => w.elapsedS - w.segmentElapsedS;
const isLastStep = (w: WorkoutLive): boolean => w.next === undefined;

/** The tone for a change of step, from what is held now to what comes. */
export function stepCue(c: {
  fromW: number | null;
  toW: number | null;
  ftpW: number;
  last: boolean;
  fromHard: boolean;
  toHard: boolean;
}): CueName {
  if (c.toHard && !c.fromHard) return 'hard-start';
  if (c.fromHard && !c.toHard) return 'hard-end';
  if (c.last) return 'step-last';
  if (c.toW === null || c.fromW === null || Math.abs(c.toW - c.fromW) < SAME_W) return 'step-next';
  if (c.toW > c.fromW) return 'step-harder';
  return c.toW <= c.ftpW * RECOVERY_FTP ? 'step-recovery' : 'step-easier';
}

export class CueDetector {
  #prev: CueInput | null = null;
  /** The booked pre-roll of the current step: when (ms) its tone sounds. */
  #preroll: { startS: number; dueMs: number } | null = null;
  #countdown: { endsMs: number } | null = null;
  /** Start of the step that follows the last spoken announcement. */
  #announced: number | null = null;
  #ghostSide: 'ahead' | 'behind' | null = null;
  /** In the draft as far as the sounds know, and when one last said so. */
  #drafted = false;
  #draftCueAt = -Infinity;
  #lost = new Set<DeviceKind>();
  #batteryTold = new Set<DeviceKind>();
  #peers: Set<string> | null = null;
  #leaving = new Map<string, number>();
  #friends = new Map<string, boolean>();
  #chalk = new Set<string>();

  update(next: CueInput, nowMs: number): SoundAction[] {
    const prev = this.#prev;
    this.#prev = next;
    const out: SoundAction[] = [];
    this.#group(next, nowMs, out);
    this.#meetingPoint(next, out);
    if (!prev) return out; // the first state is where we start from, not news
    const was = prev.live.ride.state;
    const is = next.live.ride.state;
    if (was === 'idle' && is !== 'idle') this.#resetRide();

    this.#rideAndCountdown(prev, next, nowMs, out);
    this.#devices(prev, next, out);
    if (is !== 'idle' && was !== 'idle') {
      this.#workout(prev, next, nowMs, out);
      this.#powerUps(prev, next, out);
      this.#events(prev, next, out);
      this.#drafting(prev, next, nowMs, out);
      this.#reminders(prev, next, out);
      this.#ghost(prev, next, out);
    } else if (is === 'riding') this.#speakFirst(next, out);
    this.#social(prev, next, out);
    return out;
  }

  #resetRide(): void {
    this.#preroll = null;
    this.#announced = null;
    this.#ghostSide = null;
    this.#batteryTold.clear();
    this.#chalk.clear();
    this.#drafted = false;
    this.#draftCueAt = -Infinity;
  }

  // ───────────── ride and countdown ─────────────

  #rideAndCountdown(prev: CueInput, next: CueInput, nowMs: number, out: SoundAction[]): void {
    const was = prev.live.ride.state;
    const is = next.live.ride.state;
    const c = next.live.countdown ?? null;
    if (c) {
      if (c.kind === 'group' && prev.live.countdown?.kind !== 'group')
        out.push({ type: 'play', cue: 'group-start' });
      const endsMs = nowMs + c.remainingS * 1000;
      // Another countdown than the booked one (a group start replaced the local one).
      if (this.#countdown && Math.abs(endsMs - this.#countdown.endsMs) > 600) {
        out.push({ type: 'cancel', group: 'countdown' });
        this.#countdown = null;
      }
      if (!this.#countdown && c.remainingS <= PREROLL_LEAD_S) {
        this.#countdown = { endsMs };
        ticks(c.remainingS, 'countdown', out);
        out.push({
          type: 'play',
          cue: c.kind === 'resume' ? 'ride-resumed' : 'ride-start',
          delayS: c.remainingS,
          group: 'countdown',
          timed: true,
        });
      }
    }
    const booked = this.#countdown;
    if (!c && booked) {
      this.#countdown = null;
      // Reached zero (the booked tone plays), or cancelled.
      if (is !== 'riding' || was === 'riding') {
        out.push({ type: 'cancel', group: 'countdown' });
      } else return;
    }
    if (was === is) return;
    if (is === 'riding') {
      out.push({ type: 'play', cue: was === 'paused' ? 'ride-resumed' : 'ride-start' });
      return;
    }
    if (this.#preroll) {
      this.#preroll = null;
      out.push({ type: 'cancel', group: 'step' });
    }
    out.push({ type: 'play', cue: is === 'paused' ? 'ride-paused' : 'ride-finished' });
  }

  // ───────────── workout ─────────────

  #speakFirst(next: CueInput, out: SoundAction[]): void {
    const w = next.live.workout;
    if (!w?.started || w.finished) return;
    this.#announced = segmentStart(w);
    out.push({ type: 'say', announcement: current(w, null, next.ftpW) });
  }

  #workout(prev: CueInput, next: CueInput, nowMs: number, out: SoundAction[]): void {
    const p = prev.live.workout;
    const w = next.live.workout;
    if (!w?.started || !p?.started || p.id !== w.id) return;

    if (w.finished) {
      if (p.finished) return;
      const onTime = this.#onTime(nowMs);
      if (!onTime) {
        if (this.#preroll) out.push({ type: 'cancel', group: 'step' });
        out.push({ type: 'play', cue: 'workout-finished' });
      }
      this.#preroll = null;
      out.push({ type: 'say', announcement: { kind: 'finished' } });
      return;
    }

    const start = segmentStart(w);
    const entered =
      p.finished ||
      Math.abs(start - segmentStart(p)) > 0.5 ||
      w.segmentElapsedS < p.segmentElapsedS - 0.5;
    if (entered) {
      if (!this.#onTime(nowMs)) {
        // Skipped, restarted or "hard now": the booked pre-roll is for another moment.
        if (this.#preroll) out.push({ type: 'cancel', group: 'step' });
        out.push({
          type: 'play',
          cue: stepCue({
            fromW: p.targetPowerW,
            toW: w.targetPowerW,
            ftpW: next.ftpW,
            last: isLastStep(w) && !p.finished,
            fromHard: prev.hardAt?.(p.elapsedS) ?? false,
            toHard: next.hardAt?.(w.elapsedS) ?? false,
          }),
        });
      }
      this.#preroll = null;
      if (this.#announced === null || Math.abs(this.#announced - start) > 1)
        out.push({ type: 'say', announcement: current(w, p.targetPowerW, next.ftpW) });
      this.#announced = start;
    } else if (
      w.mode === 'erg' &&
      p.targetPowerW !== null &&
      w.targetPowerW !== null &&
      p.targetPowerW !== w.targetPowerW &&
      (p.intensity !== w.intensity || prev.ftpW !== next.ftpW)
    ) {
      // Not for a ramp, whose target moves all the time by itself.
      out.push({
        type: 'play',
        cue: w.targetPowerW > p.targetPowerW ? 'target-up' : 'target-down',
      });
    }

    if (next.live.ride.state !== 'riding') return;
    const remaining = w.segmentRemainingS;
    const stepS = w.segmentElapsedS + remaining;
    const end = start + stepS;
    if (
      w.next &&
      remaining <= SPEECH_LEAD_S &&
      remaining > PREROLL_LEAD_S &&
      stepS > SPEECH_LEAD_S + 5 &&
      (this.#announced === null || Math.abs(this.#announced - end) > 1)
    ) {
      this.#announced = end;
      out.push({
        type: 'say',
        announcement: {
          kind: 'step',
          upcoming: true,
          durationS: w.next.durationS,
          targetW: w.next.targetPowerW,
          recovery: isRecovery(w.next.targetPowerW, w.targetPowerW, next.ftpW),
          last: w.totalRemainingS - remaining - w.next.durationS < 1,
        },
      });
    }
    if (!this.#preroll && remaining <= PREROLL_LEAD_S && stepS >= PREROLL_MIN_STEP_S) {
      this.#preroll = { startS: start, dueMs: nowMs + remaining * 1000 };
      ticks(remaining, 'step', out);
      out.push({
        type: 'play',
        cue: w.next
          ? stepCue({
              fromW: w.targetPowerW,
              toW: w.next.targetPowerW,
              ftpW: next.ftpW,
              last: w.totalRemainingS - remaining - w.next.durationS < 1,
              fromHard: next.hardAt?.(w.elapsedS) ?? false,
              toHard: next.hardAt?.(end + 0.5) ?? false,
            })
          : 'workout-finished',
        delayS: remaining,
        group: 'step',
        timed: true,
      });
    }
  }

  /** Whether the step change seen now is the one the pre-roll was booked for. */
  #onTime(nowMs: number): boolean {
    return this.#preroll !== null && this.#preroll.dueMs - nowMs < 600;
  }

  // ───────────── power-ups ─────────────

  #powerUps(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    const p = prev.live.powerUps;
    const n = next.live.powerUps;
    if (!p || !n) return;
    const play = (cue: CueName): void => void out.push({ type: 'play', cue });
    const supplied = (n.rumble?.supply?.seq ?? 0) > (p.rumble?.supply?.seq ?? 0);

    if (supplied) play('team-car');
    else {
      if (n.used > p.used) {
        const kind = without(p.hand, n.hand) ?? n.event?.kind;
        play(kind && MISCHIEF.has(kind) ? 'attack-used' : 'item-used');
      } else if (p.effect?.phase === 'armed' && n.effect?.phase === 'active') play('item-used');
      if (n.picked > p.picked) {
        const kind = without(n.hand, p.hand) ?? n.event?.kind;
        play(kind && MISCHIEF.has(kind) ? 'hazard-collected' : 'item-collected');
      }
    }

    const ran = p.effect?.phase === 'active' ? p.effect.kind : null;
    if (ran && (n.effect?.phase !== 'active' || n.effect.kind !== ran))
      play(ran === 'energyBar' ? 'energy-low' : 'effect-ended');

    const hit = n.rumble?.hit ?? null;
    const hitBefore = p.rumble?.hit ?? null;
    if (hit && (!hitBefore || hitBefore.kind !== hit.kind)) play(HIT_CUE[hit.kind] ?? 'hit-splash');
    else if (hitBefore && !hit) play('effect-ended');
    const incoming = n.rumble?.incoming;
    if (incoming?.result === 'blocked' && incoming.seq !== p.rumble?.incoming?.seq)
      play('hit-blocked');

    const rough = n.rumble?.terrain ?? null;
    const roughBefore = p.rumble?.terrain ?? null;
    if (rough && !roughBefore) play('rough-start');
    else if (roughBefore && !rough) play('effect-ended');

    if (n.challenge?.phase === 'offered' && !p.challenge) play('challenge-offered');
  }

  // ───────────── quick events ─────────────

  #events(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    const e = next.live.events?.active;
    if (!e) return;
    const before = prev.live.events?.active;
    const phase = before?.seq === e.seq ? before.phase : null;
    const cues = EVENT_CUES[e.reaction];
    if (phase === null && e.phase === 'announce') out.push({ type: 'play', cue: cues.announce });
    else if (phase !== e.phase && (e.phase === 'made' || e.phase === 'missed'))
      out.push({ type: 'play', cue: cues[e.phase] });
  }

  // ───────────── drink and eat ─────────────

  #reminders(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    const r = next.live.reminders?.active;
    if (!r || r.seq === prev.live.reminders?.active?.seq || r.sounds.length === 0) return;
    out.push({
      type: 'play',
      cue:
        r.sounds.length > 1 ? 'remind-both' : r.sounds[0] === 'eat' ? 'remind-eat' : 'remind-drink',
    });
  }

  // ───────────── drafting and simulated groups ─────────────

  #drafting(prev: CueInput, next: CueInput, nowMs: number, out: SoundAction[]): void {
    const g = next.live.passing?.active;
    const before = prev.live.passing?.active;
    const same = before?.seq === g?.seq ? before : null;
    if (g && g.phase !== 'leaving') {
      if (!same && g.phase === 'coming') out.push({ type: 'play', cue: 'group-coming' });
      const turn = g.turn?.phase;
      if (turn !== same?.turn?.phase) {
        if (turn === 'asked') out.push({ type: 'play', cue: 'group-turn' });
        else if (turn === 'back') out.push({ type: 'play', cue: 'group-turn-done' });
      }
    }
    // In and out of the draft: clear of the edge, and not over and over beside a wheel.
    const saving = next.live.draft?.saving ?? 0;
    const inIt = this.#drafted ? saving >= DRAFT_SHOWN / 2 : saving >= DRAFT_SHOWN;
    if (inIt === this.#drafted) return;
    if (nowMs - this.#draftCueAt < DRAFT_CUE_GAP_MS) return;
    this.#drafted = inIt;
    this.#draftCueAt = nowMs;
    // At the front of a group, and when one is switched off, the card says it.
    if (inIt || !g?.turn) out.push({ type: 'play', cue: inIt ? 'draft-on' : 'draft-off' });
  }

  // ───────────── ghost ─────────────

  #ghost(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    const p = prev.live.ghost;
    const g = next.live.ghost;
    if (!g || !p || g.label !== p.label) {
      this.#ghostSide = null;
      return;
    }
    const jumped = (next.live.routeControl?.jumps ?? 0) !== (prev.live.routeControl?.jumps ?? 0);
    if (g.status === 'finished') {
      if (p.status === 'racing' && !g.ghostDone && g.gapS !== null && g.gapS >= 0)
        out.push({ type: 'play', cue: 'ghost-beaten' });
      else if (p.status === 'racing' && !p.ghostDone && (g.gapS ?? 0) < 0)
        out.push({ type: 'play', cue: 'ghost-home' });
      return;
    }
    if (g.status !== 'racing' || jumped) {
      this.#ghostSide = null;
      return;
    }
    if (g.ghostDone && !p.ghostDone) out.push({ type: 'play', cue: 'ghost-home' });
    if (g.gapM === null || g.ghostDone) return;
    const side = g.gapM >= GHOST_CLEAR_M ? 'ahead' : g.gapM <= -GHOST_CLEAR_M ? 'behind' : null;
    if (side === null || side === this.#ghostSide) return;
    // The first side after the start or a jump is not a pass.
    if (this.#ghostSide !== null)
      out.push({ type: 'play', cue: side === 'ahead' ? 'ghost-passed' : 'ghost-overtakes' });
    this.#ghostSide = side;
  }

  // ───────────── friends ─────────────

  #group(next: CueInput, nowMs: number, out: SoundAction[]): void {
    const peers = next.peers ?? null;
    if (peers === null) {
      this.#peers = null;
      this.#leaving.clear();
      return;
    }
    if (this.#peers === null) {
      this.#peers = new Set(peers); // who is there when this rider joins is not news
      return;
    }
    const known = this.#peers;
    for (const id of peers) {
      this.#leaving.delete(id);
      if (known.has(id)) continue;
      known.add(id);
      out.push({ type: 'play', cue: 'rider-joined' });
    }
    for (const id of known) {
      if (peers.includes(id)) continue;
      const since = this.#leaving.get(id);
      if (since === undefined) this.#leaving.set(id, nowMs);
      else if (nowMs - since >= LEAVE_GRACE_MS) {
        known.delete(id);
        this.#leaving.delete(id);
        out.push({ type: 'play', cue: 'rider-left' });
      }
    }
  }

  #meetingPoint(next: CueInput, out: SoundAction[]): void {
    if (!next.friends) {
      this.#friends.clear();
      return;
    }
    let started = false;
    for (const f of next.friends) {
      // Only a change seen here: a friend who already rides when they appear is not news.
      if (f.riding && this.#friends.get(f.id) === false) started = true;
      this.#friends.set(f.id, f.riding);
    }
    if (started) out.push({ type: 'play', cue: 'friend-riding' });
  }

  #social(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    const cheer = next.live.social?.cheer?.id;
    if (cheer !== undefined && cheer !== prev.live.social?.cheer?.id)
      out.push({ type: 'play', cue: 'cheer' });
    const chalk = next.chalkAhead ?? null;
    if (chalk !== null && next.live.ride.state === 'riding' && !this.#chalk.has(chalk)) {
      this.#chalk.add(chalk);
      out.push({ type: 'play', cue: 'chalk-ahead' });
    }
  }

  // ───────────── devices ─────────────

  /** Only during a ride: on the start screen, connecting and disconnecting is what one does. */
  #devices(prev: CueInput, next: CueInput, out: SoundAction[]): void {
    if (next.live.ride.state === 'idle') {
      this.#lost.clear();
      return;
    }
    for (const kind of DEVICE_KINDS) {
      const was = prev.live.devices[kind]?.state;
      const is = next.live.devices[kind]?.state;
      if (is === undefined)
        this.#lost.delete(kind); // forgotten on purpose
      else if (was === 'connected' && is !== 'connected') {
        this.#lost.add(kind);
        out.push({ type: 'play', cue: LOST_CUE[kind] });
      } else if (is === 'connected' && this.#lost.delete(kind))
        out.push({ type: 'play', cue: 'device-back' });
    }
    for (const kind of next.lowBatteries ?? []) {
      if (this.#batteryTold.has(kind)) continue;
      this.#batteryTold.add(kind);
      out.push({ type: 'play', cue: 'battery-low' });
    }
  }
}

/** Three, two, one: those that still lie ahead of a moment `remainingS` away. */
function ticks(remainingS: number, group: string, out: SoundAction[]): void {
  for (const k of [3, 2, 1]) {
    if (remainingS - k >= 0)
      out.push({ type: 'play', cue: 'tick', delayS: remainingS - k, group, timed: true });
  }
}

/** The first kind in `a` that `b` does not have (counting duplicates). */
function without(a: readonly PowerUpKind[], b: readonly PowerUpKind[]): PowerUpKind | undefined {
  const rest = [...b];
  for (const k of a) {
    const i = rest.indexOf(k);
    if (i < 0) return k;
    rest.splice(i, 1);
  }
  return undefined;
}

function isRecovery(toW: number | null, fromW: number | null, ftpW: number): boolean {
  return toW !== null && fromW !== null && toW < fromW - SAME_W && toW <= ftpW * RECOVERY_FTP;
}

/** The step just entered, as an announcement. */
function current(w: WorkoutLive, fromW: number | null, ftpW: number): StepAnnouncement {
  return {
    kind: 'step',
    upcoming: false,
    durationS: w.segmentElapsedS + w.segmentRemainingS,
    targetW: w.targetPowerW,
    recovery: isRecovery(w.targetPowerW, fromW, ftpW),
    last: isLastStep(w),
  };
}
