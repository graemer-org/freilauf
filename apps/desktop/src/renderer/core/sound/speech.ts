/**
 * Spoken announcements for workout changes (docs/sound.md "Spoken announcements"): the phrases
 * (pure) and a thin, forgiving layer over the platform's speech synthesis. Only voices that run
 * on this computer are used: some browsers also offer voices that send the text to a server.
 */

export type StepAnnouncement =
  | { kind: 'finished' }
  | {
      kind: 'step';
      /** Said ahead of the change ("Next: …") rather than at it. */
      upcoming: boolean;
      durationS: number;
      /** null: the rider paces themself. */
      targetW: number | null;
      recovery: boolean;
      last: boolean;
    };

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** "4 minutes", "1 minute 30 seconds", "1 hour 15 minutes"; seconds are dropped from an hour on. */
export function spokenDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(plural(h, 'hour'));
  if (m > 0) parts.push(plural(m, 'minute'));
  if (h === 0 && (rest > 0 || m === 0)) parts.push(plural(rest, 'second'));
  return parts.join(' ');
}

/** "Next: 4 minutes at 220 watts" · "Recovery, 2 minutes" · "Last step: 5 minutes at 120 watts". */
export function announcementText(a: StepAnnouncement): string {
  if (a.kind === 'finished') return 'Workout complete';
  const time = spokenDuration(a.durationS);
  if (a.recovery && !a.last) return `Recovery, ${time}`;
  const lead = a.last ? 'Last step: ' : a.upcoming ? 'Next: ' : '';
  const effort = a.targetW === null ? 'at your own pace' : `at ${Math.round(a.targetW)} watts`;
  return `${lead}${time} ${effort}`;
}

export interface VoiceOption {
  /** voiceURI: what Settings.sound.voice stores. */
  id: string;
  name: string;
}

type SynthLike = Pick<SpeechSynthesis, 'speak' | 'cancel' | 'getVoices'> &
  Partial<Pick<SpeechSynthesis, 'addEventListener' | 'removeEventListener'>>;

function platformSynth(): SynthLike | null {
  try {
    const s = globalThis.speechSynthesis;
    return s && typeof globalThis.SpeechSynthesisUtterance === 'function' ? s : null;
  } catch {
    return null;
  }
}

export class Speaker {
  readonly #synth: SynthLike | null;
  readonly #utterance: (text: string) => SpeechSynthesisUtterance;

  constructor(
    synth: SynthLike | null = platformSynth(),
    utterance = (text: string) => new SpeechSynthesisUtterance(text),
  ) {
    this.#synth = synth;
    this.#utterance = utterance;
  }

  /** English voices on this computer, by name. */
  voices(): VoiceOption[] {
    return this.#usable()
      .map((v) => ({ id: v.voiceURI, name: v.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The list arrives late on some platforms. Returns an unsubscribe function. */
  onVoicesChanged(listener: () => void): () => void {
    this.#synth?.addEventListener?.('voiceschanged', listener);
    return () => this.#synth?.removeEventListener?.('voiceschanged', listener);
  }

  /** Says it instead of whatever is being said. False when there is no usable voice. */
  say(text: string, voiceId: string | null, volume: number): boolean {
    try {
      const voices = this.#usable();
      const voice =
        voices.find((v) => v.voiceURI === voiceId) ?? voices.find((v) => v.default) ?? voices[0];
      if (!voice || !this.#synth) return false;
      const u = this.#utterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.volume = Math.max(0, Math.min(1, volume));
      this.#synth.cancel();
      this.#synth.speak(u);
      return true;
    } catch {
      return false;
    }
  }

  stop(): void {
    try {
      this.#synth?.cancel();
    } catch {
      // Nothing was speaking, or the platform refused; both are fine.
    }
  }

  #usable(): SpeechSynthesisVoice[] {
    try {
      return (this.#synth?.getVoices() ?? []).filter(
        (v) => v.localService && /^en([-_]|$)/i.test(v.lang),
      );
    } catch {
      return [];
    }
  }
}
