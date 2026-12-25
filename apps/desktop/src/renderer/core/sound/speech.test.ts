import { describe, expect, it, vi } from 'vitest';
import type { StepAnnouncement } from './speech';
import { Speaker, announcementText, spokenDuration } from './speech';

const step = (over: Partial<Extract<StepAnnouncement, { kind: 'step' }>> = {}) =>
  announcementText({
    kind: 'step',
    upcoming: true,
    durationS: 240,
    targetW: 220,
    recovery: false,
    last: false,
    ...over,
  });

describe('spoken announcements', () => {
  it('says durations in words', () => {
    expect(spokenDuration(240)).toBe('4 minutes');
    expect(spokenDuration(60)).toBe('1 minute');
    expect(spokenDuration(90)).toBe('1 minute 30 seconds');
    expect(spokenDuration(1)).toBe('1 second');
    expect(spokenDuration(0)).toBe('0 seconds');
    expect(spokenDuration(4500)).toBe('1 hour 15 minutes');
    expect(spokenDuration(3601)).toBe('1 hour');
    expect(spokenDuration(Number.NaN)).toBe('0 seconds');
  });

  it('builds the phrases', () => {
    expect(step()).toBe('Next: 4 minutes at 220 watts');
    expect(step({ upcoming: false, targetW: 219.6 })).toBe('4 minutes at 220 watts');
    expect(step({ recovery: true, durationS: 120, targetW: 100 })).toBe('Recovery, 2 minutes');
    expect(step({ last: true, recovery: true, durationS: 300, targetW: 100 })).toBe(
      'Last step: 5 minutes at 100 watts',
    );
    expect(step({ targetW: null, durationS: 1200 })).toBe('Next: 20 minutes at your own pace');
    expect(announcementText({ kind: 'finished' })).toBe('Workout complete');
  });

  const voice = (over: Partial<SpeechSynthesisVoice>): SpeechSynthesisVoice => ({
    voiceURI: 'v',
    name: 'V',
    lang: 'en-GB',
    localService: true,
    default: false,
    ...over,
  });
  const synth = (voices: SpeechSynthesisVoice[]) => ({
    speak: vi.fn(),
    cancel: vi.fn(),
    getVoices: () => voices,
  });
  const utter = (text: string) => ({ text }) as SpeechSynthesisUtterance;

  it('offers and uses only English voices of this computer', () => {
    const s = synth([
      voice({ voiceURI: 'cloud', localService: false }),
      voice({ voiceURI: 'de', lang: 'de-DE' }),
      voice({ voiceURI: 'b', name: 'B' }),
      voice({ voiceURI: 'a', name: 'A', lang: 'en_US' }),
    ]);
    const speaker = new Speaker(s, utter);
    expect(speaker.voices().map((v) => v.id)).toEqual(['a', 'b']);
    expect(speaker.say('hi', 'cloud', 0.5)).toBe(true);
    expect(s.speak.mock.calls[0]![0]).toMatchObject({ text: 'hi', volume: 0.5 });
    expect(s.speak.mock.calls[0]![0].voice.voiceURI).toBe('b');
    speaker.say('hi', 'a', 1);
    expect(s.speak.mock.calls[1]![0].voice.voiceURI).toBe('a');
  });

  it('does nothing without speech synthesis or a usable voice', () => {
    expect(new Speaker(null, utter).say('hi', null, 1)).toBe(false);
    expect(new Speaker(synth([]), utter).say('hi', null, 1)).toBe(false);
    const broken = {
      ...synth([voice({})]),
      speak: () => {
        throw new Error('no');
      },
    };
    expect(new Speaker(broken, utter).say('hi', null, 1)).toBe(false);
  });
});
