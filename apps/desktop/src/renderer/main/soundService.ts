/**
 * Sound for the main window (docs/sound.md, ADR 0018): listens to the store, lets `CueDetector`
 * find the moments and plays them. It only reads; a failure here never reaches the ride. Other
 * features play their own cues through `playCue`.
 */
import type { DeviceKind } from '@freilauf/devices';
import type { EpisodePlan } from '@freilauf/workouts';
import type { SoundSettings } from '../../shared/contract';
import type { StoreApi } from 'zustand/vanilla';
import { chalkInView } from '../core/chalk';
import type { ScopedLog } from '../core/logger';
import type { SoundBackend } from '../core/sound/backend';
import { WebAudioBackend } from '../core/sound/backend';
import { CueDetector } from '../core/sound/cueDetector';
import type { CueInput } from '../core/sound/cueDetector';
import type { CueInfo, CueName } from '../core/sound/cues';
import { SoundEngine } from '../core/sound/soundEngine';
import type { PlayCueOptions, PlayCueResult } from '../core/sound/soundEngine';
import { Speaker, announcementText } from '../core/sound/speech';
import type { SoundCategory } from '../core/sound/types';
import type { AppState } from './appStore';
import { lowBatteries } from './batteryStatus';

export interface SoundServiceOptions {
  store: StoreApi<AppState>;
  log: ScopedLog;
  backend?: SoundBackend;
  speaker?: Speaker;
  now?: () => number;
}

/** Whether an episode plan's step at a workout second is a hard one. */
export function hardAt(plan: Pick<EpisodePlan, 'workout' | 'blocks'>, workoutS: number): boolean {
  let end = 0;
  for (const [i, step] of plan.workout.steps.entries()) {
    if (step.kind !== 'steady' && step.kind !== 'ramp') return false; // not made by the generator
    end += step.durationS;
    if (workoutS < end) return plan.blocks[i] === 'hard' || plan.blocks[i] === 'hardNow';
  }
  return false;
}

/** The next chalk message in view ahead, as a key per message and lap; null without one. */
function chalkAhead(s: AppState): string | null {
  const route = s.live?.route;
  const chalk = s.companion?.chalk;
  const track = s.routeTrack;
  if (!route || !track || !chalk?.shown || !chalk.route) return null;
  const inView = chalkInView(chalk.route.items, route.distanceM, {
    lengthM: route.totalDistanceM,
    loop: track.loop,
  }).filter((c) => c.aheadM > 0);
  const next = inView.at(-1); // sorted far to near
  if (!next) return null;
  const lap = route.lap + (next.item.atM < route.distanceM ? 1 : 0);
  return `${next.item.key}|${lap}`;
}

const DEVICES: readonly DeviceKind[] = ['trainer', 'heartRate', 'controller'];

/** What the detector needs from the app's state; null before the first live state. */
export function cueInput(s: AppState): CueInput | null {
  if (!s.live) return null;
  const plan = s.live.workout?.episode ? s.episodePlan : null;
  const low = lowBatteries(s.live.devices);
  return {
    live: s.live,
    ftpW: s.settings?.rider.ftpW ?? 200,
    hardAt: plan ? (t) => hardAt(plan, t) : null,
    peers: s.group.phase === 'joined' ? s.group.peers.map((p) => p.peerId) : null,
    friends: s.companion?.meetingPoint.status === 'ready' ? s.companion.meetingPoint.members : null,
    chalkAhead: chalkAhead(s),
    lowBatteries: DEVICES.filter((k) => low.some((b) => b.kind === k)),
  };
}

export class SoundService {
  readonly #store: StoreApi<AppState>;
  readonly #log: ScopedLog;
  readonly #engine: SoundEngine;
  readonly #speaker: Speaker;
  readonly #detector = new CueDetector();
  readonly #now: () => number;
  #settings: SoundSettings | null = null;
  #cleanup: (() => void)[] = [];
  #failed = false;

  constructor(options: SoundServiceOptions) {
    this.#store = options.store;
    this.#log = options.log;
    this.#now = options.now ?? (() => performance.now());
    this.#speaker = options.speaker ?? new Speaker();
    this.#engine = new SoundEngine({
      backend:
        options.backend ??
        new WebAudioBackend({
          onError: (message, error) => this.#log.warn(message, { error: String(error) }),
        }),
      now: this.#now,
    });
    this.#cleanup.push(this.#store.subscribe((next, prev) => this.#onState(next, prev)));
    const target = globalThis.window as Window | undefined;
    if (typeof target?.addEventListener === 'function') {
      // Browsers start audio only after a click or key; cheap once it runs.
      const unlock = (): void => {
        if (this.#settings?.enabled) this.#engine.unlock();
      };
      for (const type of ['pointerdown', 'keydown'] as const) {
        target.addEventListener(type, unlock, { capture: true, passive: true });
        this.#cleanup.push(() => target.removeEventListener(type, unlock, { capture: true }));
      }
      const media = target.navigator?.mediaDevices as MediaDevices | undefined;
      const rides = (): void => {
        if ((this.#store.getState().live?.ride.state ?? 'idle') !== 'idle') unlock();
      };
      media?.addEventListener?.('devicechange', rides);
      this.#cleanup.push(() => media?.removeEventListener?.('devicechange', rides));
    }
  }

  /** The one call for other features. Never throws; the result says why a cue did not sound. */
  playCue(name: CueName | (string & {}), options?: PlayCueOptions): PlayCueResult {
    return this.#engine.playCue(name, options);
  }

  /** Ends and unbooks the cues played with this `group`. */
  cancelCues(group: string): void {
    this.#engine.cancel(group);
  }

  /** The quick mute (M): until it is pressed again or the app restarts; Settings stay as they are. */
  setMuted(muted: boolean): void {
    this.#engine.setMuted(muted);
    if (muted) this.#speaker.stop();
    this.#store.setState({ soundMuted: muted });
  }

  toggleMute(): void {
    // Switched off in Settings there is nothing to mute.
    if (this.#settings?.enabled) this.setMuted(!this.#engine.muted);
  }

  // ───────────── Settings → Sound ─────────────

  playThrough(
    which: SoundCategory | readonly string[],
    onCue: (cue: CueInfo | null) => void,
  ): () => void {
    return this.#engine.playThrough(which, onCue);
  }

  get speaker(): Speaker {
    return this.#speaker;
  }

  /** "Test" next to the voice; false when this computer has no usable voice. */
  testVoice(): boolean {
    const s = this.#settings;
    const announcement = {
      kind: 'step',
      upcoming: true,
      durationS: 240,
      targetW: 220,
      recovery: false,
      last: false,
    } as const;
    return this.#speaker.say(announcementText(announcement), s?.voice ?? null, s?.volume ?? 1);
  }

  dispose(): void {
    for (const off of this.#cleanup) off();
    this.#cleanup = [];
    this.#speaker.stop();
    this.#engine.dispose();
  }

  #onState(next: AppState, prev: AppState): void {
    try {
      const sound = next.settings?.sound;
      if (sound && sound !== this.#settings) {
        this.#settings = sound;
        this.#engine.setSettings(sound);
        if (!sound.enabled || !sound.speech) this.#speaker.stop();
      }
      if (next.live === prev.live && next.group === prev.group && next.companion === prev.companion)
        return;
      const input = cueInput(next);
      if (!input) return;
      for (const a of this.#detector.update(input, this.#now())) {
        if (a.type === 'cancel') this.#engine.cancel(a.group);
        else if (a.type === 'say') this.#say(announcementText(a.announcement));
        else {
          this.#engine.playCue(a.cue, {
            ...(a.delayS !== undefined ? { delayS: a.delayS } : {}),
            ...(a.group !== undefined ? { group: a.group } : {}),
            ...(a.timed ? { timed: true } : {}),
          });
        }
      }
    } catch (err) {
      // Sound is an extra: say so once in the log and let the ride go on.
      if (!this.#failed) this.#log.error('sound failed', { error: String(err) });
      this.#failed = true;
    }
  }

  #say(text: string): void {
    const s = this.#settings;
    if (!s?.speech || !this.#engine.audible('workout')) return;
    this.#speaker.say(text, s.voice, s.volume);
  }
}
