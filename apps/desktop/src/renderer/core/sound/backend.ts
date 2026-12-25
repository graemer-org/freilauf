/**
 * Playback: turns a cue definition into Web Audio nodes. `renderCue` works on any context, also
 * an offline one (tests render every cue with it). `WebAudioBackend` owns the live context and
 * never throws: a ride must not notice that there is no audio device.
 */
import type { CueDef, SampleId, Voice } from './types';

export type SampleBuffers = Partial<Record<SampleId, AudioBuffer>>;

export interface PlayingCue {
  /** Fades it out `inS` seconds from now; one that has not started by then never sounds. */
  stop(inS?: number): void;
}

/** What the engine needs from a sound output (tests inject their own). */
export interface SoundBackend {
  /** Plays a cue `delayS` from now at `gain`; null when there is no audio output. */
  play(def: CueDef, delayS: number, gain: number): PlayingCue | null;
  /** 0…1, as heard. */
  setVolume(volume: number): void;
  /** Call from a user gesture: browsers keep audio off until there was one. */
  unlock(): void;
  dispose(): void;
}

const SILENT = 0.0001;
const FADE_S = 0.03;
let noise: { rate: number; buffer: AudioBuffer } | null = null;

/** Two seconds of white noise, the same every time (seeded), shared by all noise voices. */
function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  if (noise?.rate === ctx.sampleRate) return noise.buffer;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x2f6e2b1;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    data[i] = seed / 2 ** 31;
  }
  noise = { rate: ctx.sampleRate, buffer };
  return buffer;
}

function playVoice(
  ctx: BaseAudioContext,
  v: Voice,
  t0: number,
  out: AudioNode,
): AudioScheduledSourceNode {
  const start = t0 + v.at;
  const end = start + v.dur;
  const env = ctx.createGain();
  const attack = Math.min(v.attack ?? 0.005, v.dur / 2);
  env.gain.setValueAtTime(SILENT, start);
  env.gain.exponentialRampToValueAtTime(Math.max(SILENT, v.gain), start + attack);
  env.gain.exponentialRampToValueAtTime(SILENT, end);
  env.connect(out);
  let source: AudioScheduledSourceNode;
  const glide = (p: AudioParam): void => {
    p.setValueAtTime(v.freq, start);
    if (v.toFreq !== undefined) p.exponentialRampToValueAtTime(v.toFreq, end);
  };
  if (v.kind === 'tone') {
    const osc = ctx.createOscillator();
    osc.type = v.wave;
    glide(osc.frequency);
    if (v.lowpass !== undefined) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = v.lowpass;
      osc.connect(f).connect(env);
    } else osc.connect(env);
    source = osc;
  } else {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = v.filter;
    f.Q.value = v.q ?? 0.7;
    glide(f.frequency);
    src.connect(f).connect(env);
    source = src;
  }
  source.start(start);
  source.stop(end + 0.01);
  return source;
}

/** Builds and starts a cue's nodes at context time `at`; returns its sources. */
export function renderCue(
  ctx: BaseAudioContext,
  def: CueDef,
  at: number,
  out: AudioNode,
  samples: SampleBuffers = {},
): AudioScheduledSourceNode[] {
  const sources = def.voices.map((v) => playVoice(ctx, v, at, out));
  const s = def.sample;
  const buffer = s && samples[s.id];
  if (s && buffer) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = s.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = s.gain;
    src.connect(g).connect(out);
    src.start(at + (s.at ?? 0));
    sources.push(src);
  }
  return sources;
}

/** The master chain: volume, then a compressor as a safety net against clipping. */
export function masterChain(ctx: BaseAudioContext): GainNode {
  const master = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  master.connect(limiter).connect(ctx.destination);
  return master;
}

/** The slider's position as a gain: quieter in finer steps, as loudness is heard. */
export const volumeGain = (volume: number): number => Math.max(0, Math.min(1, volume)) ** 2;

/** A cue that had to wait longer than this for the device to wake up is stale. */
const STALE_S = 0.4;

export interface WebAudioBackendOptions {
  createContext?: () => AudioContext;
  loadSamples?: () => Promise<[SampleId, ArrayBuffer][]>;
  onError?: (message: string, error: unknown) => void;
}

export class WebAudioBackend implements SoundBackend {
  readonly #options: WebAudioBackendOptions;
  #ctx: AudioContext | null = null;
  #master: GainNode | null = null;
  #samples: SampleBuffers = {};
  #files: Promise<[SampleId, ArrayBuffer][]> | null = null;
  #volume = 0.5;
  #failed = false;

  constructor(options: WebAudioBackendOptions = {}) {
    this.#options = options;
  }

  setVolume(volume: number): void {
    this.#volume = volume;
    if (this.#master) this.#master.gain.value = volumeGain(volume);
  }

  unlock(): void {
    const ctx = this.#ensure();
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => undefined);
  }

  play(def: CueDef, delayS: number, gain: number): PlayingCue | null {
    try {
      const ctx = this.#ensure();
      if (!ctx || !this.#master) return null;
      const askedAt = performance.now();
      let stopped: number | null = null;
      let stopNodes: ((inS: number) => void) | null = null;
      const begin = (lateS: number): void => {
        const master = this.#master;
        if (!master || this.#ctx !== ctx) return;
        const at = ctx.currentTime + Math.max(0, delayS - lateS) + 0.005;
        const bus = ctx.createGain();
        bus.gain.value = gain;
        bus.connect(master);
        const sources = renderCue(ctx, def, at, bus, this.#samples);
        let left = sources.length;
        for (const s of sources) {
          s.onended = () => {
            left -= 1;
            if (left === 0) bus.disconnect();
          };
        }
        stopNodes = (inS) => {
          const t = ctx.currentTime + Math.max(0, inS);
          bus.gain.setValueAtTime(gain, t);
          bus.gain.linearRampToValueAtTime(0, t + FADE_S);
          for (const s of sources) s.stop(t + FADE_S + 0.01);
        };
      };
      if (ctx.state === 'running') begin(0);
      else {
        // Suspended (no gesture yet, the device went away): wake it, and play only if it is
        // still the moment — a suspended clock would otherwise save cues up and play them late.
        ctx
          .resume()
          .then(() => {
            const lateS = (performance.now() - askedAt) / 1000;
            if (stopped !== null || lateS > delayS + STALE_S) return;
            begin(lateS);
          })
          .catch(() => undefined);
      }
      return {
        stop: (inS = 0) => {
          stopped = inS;
          try {
            stopNodes?.(inS);
          } catch {
            // Already over.
          }
        },
      };
    } catch (err) {
      this.#report('could not play a cue', err);
      return null;
    }
  }

  dispose(): void {
    const ctx = this.#ctx;
    this.#ctx = null;
    this.#master = null;
    if (ctx && ctx.state !== 'closed') ctx.close().catch(() => undefined);
  }

  /** The context, made on first use and again when it was closed or its device failed. */
  #ensure(): AudioContext | null {
    if (this.#ctx && this.#ctx.state !== 'closed') return this.#ctx;
    if (!this.#options.createContext && typeof globalThis.AudioContext !== 'function') return null;
    try {
      const ctx =
        this.#options.createContext?.() ?? new AudioContext({ latencyHint: 'interactive' });
      this.#ctx = ctx;
      this.#master = masterChain(ctx);
      this.#master.gain.value = volumeGain(this.#volume);
      // The output device failed (unplugged without a replacement): start afresh next time.
      ctx.addEventListener?.('error', () => {
        if (this.#ctx !== ctx) return;
        this.#report('the audio device failed', ctx.state);
        this.dispose();
      });
      this.#decode(ctx);
      return ctx;
    } catch (err) {
      this.#report('no audio output', err);
      return null;
    }
  }

  /** Decoded once per context, in the background; until then cues play without their sample. */
  #decode(ctx: AudioContext): void {
    this.#files ??= (
      this.#options.loadSamples ?? (() => import('./samples').then((m) => m.sampleFiles()))
    )();
    this.#samples = {};
    const samples = this.#samples;
    this.#files
      .then((files) =>
        Promise.all(
          files.map(async ([id, data]) => {
            // decodeAudioData takes the buffer away: give it a copy, keep the file.
            samples[id] = await ctx.decodeAudioData(data.slice(0));
          }),
        ),
      )
      .catch((err: unknown) => this.#report('samples not available', err));
  }

  /** Once: a machine without audio would otherwise fill the log. */
  #report(message: string, err: unknown): void {
    if (this.#failed) return;
    this.#failed = true;
    this.#options.onError?.(message, err);
  }
}
