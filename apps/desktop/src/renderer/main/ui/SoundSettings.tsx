/** Settings → Sound (docs/sound.md), and the mute mark in the ride view. */
import { useEffect, useRef, useState } from 'react';
import type { SoundSettings as SoundPrefs } from '../../../shared/contract';
import { listCues } from '../../core/sound/cues';
import type { SoundCategory } from '../../core/sound/types';
import type { VoiceOption } from '../../core/sound/speech';
import { RangeField, Toggle } from './fields';
import { useApp, useAppState } from './hooks';
import './sound.css';

const CATEGORIES: { id: SoundCategory; label: string; hint: string }[] = [
  {
    id: 'workout',
    label: 'Ride and workout',
    hint: 'Start, pause and finish; three ticks and a tone when the workout step changes.',
  },
  {
    id: 'powerUps',
    label: 'Power-ups and Rumble',
    hint: 'Collecting, using, being hit, and when an effect is over.',
  },
  {
    id: 'events',
    label: 'Quick events and groups',
    hint: 'What is coming and how to react; a group behind you, and in or out of the draft.',
  },
  {
    id: 'reminders',
    label: 'Drink and eat reminders',
    hint: 'What to remind you of, and how often, is under Reminders.',
  },
  { id: 'ghost', label: 'Ghost rider', hint: 'Passing, being passed, and the finish.' },
  { id: 'social', label: 'Friends', hint: 'Cheers, chalk on the road, riders joining or leaving.' },
  {
    id: 'devices',
    label: 'Device warnings',
    hint: 'A device disconnects or comes back, or its battery is low.',
  },
];

export function SoundSettings() {
  const app = useApp();
  const sound = useAppState((s) => s.settings?.sound ?? null);
  // What "Test" is playing now: the category and the cue's name.
  const [playing, setPlaying] = useState<{ category: SoundCategory; name: string } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  if (!sound) return null;
  const update = (patch: Partial<SoundPrefs>): void => void app.updateSettings({ sound: patch });

  const play = (category: SoundCategory, names?: readonly string[]): void => {
    stop.current = app.sound.playThrough(names ?? category, (cue) =>
      setPlaying(cue ? { category, name: cue.name } : null),
    );
  };

  return (
    <section className="settings-section" aria-labelledby="set-sound" data-testid="settings-sound">
      <h2 id="set-sound" className="section-title section-head">
        Sound
      </h2>
      <div className="card rows">
        <Toggle
          label="Sound cues"
          testId="settings-sound-enabled"
          checked={sound.enabled}
          hint={
            <>
              Short sounds tell you what happens, so you need not watch the screen. During a ride,{' '}
              <kbd>M</kbd> mutes them.
            </>
          }
          onChange={(enabled) => update({ enabled })}
        />
        <RangeField
          label="Volume"
          testId="settings-sound-volume"
          value={sound.volume}
          min={0}
          max={1}
          step={0.05}
          format={(v) => `${Math.round(v * 100)} %`}
          onCommit={(volume) => update({ volume })}
        />
        {CATEGORIES.map(({ id, label, hint }) => {
          const active = playing?.category === id ? playing.name : null;
          return (
            <div key={id} className="sound-category" data-testid={`settings-sound-${id}`}>
              <Toggle
                label={label}
                testId={`settings-sound-${id}-enabled`}
                checked={sound.categories[id]}
                disabled={!sound.enabled}
                hint={hint}
                onChange={(on) => void app.updateSettings({ sound: { categories: { [id]: on } } })}
              />
              <details className="sound-cues">
                <summary data-testid={`settings-sound-${id}-open`}>Learn these sounds</summary>
                <button
                  type="button"
                  className="btn btn-small"
                  data-testid={`settings-sound-${id}-test`}
                  onClick={() => (active ? stop.current?.() : play(id))}
                >
                  {active ? 'Stop' : 'Test: play all'}
                </button>
                <ul className="sound-cue-list">
                  {listCues(id).map((cue) => (
                    <li key={cue.name}>
                      <button
                        type="button"
                        className={`sound-cue${active === cue.name ? ' is-playing' : ''}`}
                        data-testid={`sound-cue-${cue.name}`}
                        data-playing={active === cue.name}
                        onClick={() => play(id, [cue.name])}
                      >
                        <span className="sound-cue-mark" aria-hidden="true">
                          ▶
                        </span>
                        <span>
                          <strong>{cue.label}</strong>
                          <span className="hint">{cue.meaning}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          );
        })}
        <SpeechSettings sound={sound} update={update} />
      </div>
      <p className="hint section-foot">
        The volume is Freilauf’s own; it does not turn down a film or music in another app.
      </p>
    </section>
  );
}

function SpeechSettings({
  sound,
  update,
}: {
  sound: SoundPrefs;
  update: (patch: Partial<SoundPrefs>) => void;
}) {
  const app = useApp();
  // Read in an effect: the list belongs to the platform and may arrive late.
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  useEffect(() => {
    const speaker = app.sound.speaker;
    const read = (): void => setVoices(speaker.voices());
    read();
    return speaker.onVoicesChanged(read);
  }, [app]);
  const none = voices.length === 0;
  return (
    <>
      <Toggle
        label="Say workout changes aloud"
        testId="settings-sound-speech"
        checked={sound.speech}
        disabled={!sound.enabled}
        hint={
          none
            ? 'This computer offers no English voice, so nothing is said. Install one in the system’s speech settings.'
            : 'For example “Next: 4 minutes at 220 watts”, 10 seconds ahead. In English, with a voice of this computer.'
        }
        onChange={(speech) => update({ speech })}
      />
      {sound.speech && !none && (
        <div className="field">
          <div className="field-text">
            <label htmlFor="set-sound-voice">Voice</label>
          </div>
          <div className="field-control sound-voice">
            <select
              id="set-sound-voice"
              data-testid="settings-sound-voice"
              value={voices.some((v) => v.id === sound.voice) ? sound.voice! : ''}
              onChange={(e) => update({ voice: e.currentTarget.value || null })}
            >
              <option value="">Default</option>
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-small"
              data-testid="settings-sound-voice-test"
              onClick={() => app.sound.testVoice()}
            >
              Test
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Ride toolbar: only there while muted; a click brings the sound back. */
export function MutedMark() {
  const app = useApp();
  const muted = useAppState((s) => s.soundMuted === true && s.settings?.sound?.enabled === true);
  if (!muted) return null;
  return (
    <button
      type="button"
      className="tool"
      data-testid="sound-muted"
      title="Sound is muted (M)"
      aria-keyshortcuts="M"
      onClick={() => app.sound.setMuted(false)}
    >
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none">
        <path d="M3 7.5v5h3l4 3.5v-12l-4 3.5z" fill="currentColor" />
        <path d="m13 8 4 4m0-4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <span className="tool-label">Muted</span>
    </button>
  );
}
