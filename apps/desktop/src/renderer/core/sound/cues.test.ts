import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_CUES, getCue, listCues, registerCue } from './cues';
import type { CueDef } from './types';
import { cueDuration } from './types';

const samplesDir = path.join(import.meta.dirname, 'samples');

describe('sound cues', () => {
  const all = Object.entries(BUILTIN_CUES) as [string, CueDef][];

  it.each(all)('%s is well-formed and short', (_name, def) => {
    expect(def.voices.length).toBeGreaterThan(0);
    for (const v of def.voices) {
      expect(v.dur).toBeGreaterThan(0);
      expect(v.at).toBeGreaterThanOrEqual(0);
      expect(v.gain).toBeGreaterThan(0);
      expect(v.gain).toBeLessThanOrEqual(1);
      expect(v.freq).toBeGreaterThan(100);
      expect(v.freq).toBeLessThan(10_000);
    }
    // The tones say it within a second; only applause rings on.
    expect(cueDuration({ voices: def.voices })).toBeLessThanOrEqual(1);
    expect(cueDuration(def)).toBeLessThanOrEqual(3);
  });

  it('most cues last under 600 ms', () => {
    const short = all.filter(([, d]) => cueDuration(d) <= 0.6).length;
    expect(short / all.length).toBeGreaterThan(0.55);
  });

  it('labels are unique and every category has cues', () => {
    const labels = all.map(([, d]) => d.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const c of [
      'workout',
      'powerUps',
      'events',
      'reminders',
      'ghost',
      'social',
      'devices',
    ] as const)
      expect(listCues(c).length).toBeGreaterThan(2);
  });

  it('the registry takes new cues and refuses a taken name', () => {
    const off = registerCue('test-cue', { ...BUILTIN_CUES.tick });
    expect(getCue('test-cue')?.label).toBe('Tick');
    expect(() => registerCue('test-cue', { ...BUILTIN_CUES.tick })).toThrow(/already exists/);
    off();
    expect(getCue('test-cue')).toBeUndefined();
  });

  it('every sample file has its row in ASSETS.md and the folder stays under 1 MB', () => {
    const files = readdirSync(samplesDir).filter((f) => !f.endsWith('.md'));
    const assets = readFileSync(path.join(samplesDir, 'ASSETS.md'), 'utf8');
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(assets).toContain(`\`${f}\``);
    const bytes = files.reduce((n, f) => n + statSync(path.join(samplesDir, f)).size, 0);
    expect(bytes).toBeLessThan(1_000_000);
  });

  it('every sample a cue names exists', () => {
    const files = readdirSync(samplesDir);
    for (const [, d] of all) if (d.sample) expect(files).toContain(`${d.sample.id}.mp3`);
  });
});
