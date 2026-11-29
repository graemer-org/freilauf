/**
 * Chalk messages painted on the road in the perspective view (ADR 0014): each text is drawn once
 * into a small offscreen canvas with a chalky, speckled look, then mapped onto the asphalt in
 * thin slices along the road (one affine transform per slice), so it lies flat, bends with the
 * road and foreshortens like a real road marking. Lines read far to near like a page; the
 * author's name is small, nearest to the rider.
 */
import type { ChalkStyle } from '@freilauf/p2p';
import type { RoadStrip, ScreenPoint, Viewport, Camera } from './roadMath';
import { CAMERA, ROAD, createScreenPoint } from './roadMath';

/** One text to draw this frame (from chalkInView). */
export interface RoadChalkDraw {
  key: string;
  text: string;
  author: string;
  style: ChalkStyle;
  more: number;
  /** Metres ahead of the rider. */
  aheadM: number;
  /** 0…1 (fade-in). */
  alpha: number;
}

/** Along the road, metres per line of text and for the author's line (stretched like road markings). */
export const CHALK_LINE_M = 9;
export const CHALK_AUTHOR_M = 3.4;
/** Across the road: the text keeps this far inside the asphalt's edges. */
const EDGE_M = 0.5;
const TEX_W = 512;
const SLICES = 18;

/**
 * Breaks a text into at most three lines of about `perLine` characters, at spaces where it can
 * (long words are split). Pure; tested.
 */
export function wrapChalkLines(text: string, perLine = 14, maxLines = 3): string[] {
  const chars = [...text];
  if (chars.length <= perLine) return [text];
  const target = Math.max(perLine, Math.ceil(chars.length / maxLines));
  const words = text.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    let w = word;
    while ([...w].length > target) {
      const head = [...w].slice(0, target).join('');
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(head);
      w = [...w].slice(target).join('');
    }
    const next = line ? `${line} ${w}` : w;
    if ([...next].length > target && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(' ')];
}

/** Chalk colours: light chalk on the dark theme's road, darker pastels on the light one. */
export function chalkColour(style: ChalkStyle, dark: boolean): string {
  const light: Record<ChalkStyle, string> = {
    white: '#55555d',
    yellow: '#a87600',
    pink: '#b93d74',
    blue: '#2766b0',
    green: '#2b7f3f',
  };
  const night: Record<ChalkStyle, string> = {
    white: '#f1f1ea',
    yellow: '#f3d36b',
    pink: '#f29ac0',
    blue: '#8cc6f3',
    green: '#9fe09b',
  };
  return (dark ? night : light)[style] ?? (dark ? night.white : light.white);
}

function seeded(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

interface Texture {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  /** Length along the road (m). */
  lenM: number;
}

/** Textures of the texts in view, rebuilt when the theme or the text changes. */
export class ChalkTextures {
  #cache = new Map<string, Texture>();
  #theme = '';

  get(item: RoadChalkDraw, dark: boolean, family: string): Texture | null {
    const theme = `${dark ? 'd' : 'l'}|${family}`;
    if (theme !== this.#theme) {
      this.#cache.clear();
      this.#theme = theme;
    }
    const id = `${item.key}|${item.text}|${item.author}|${item.style}|${item.more}`;
    let t = this.#cache.get(id);
    if (!t) {
      const built = buildTexture(item, dark, family);
      if (!built) return null;
      t = built;
      if (this.#cache.size > 24) this.#cache.delete(this.#cache.keys().next().value!);
      this.#cache.set(id, t);
    }
    return t;
  }
}

function buildTexture(item: RoadChalkDraw, dark: boolean, family: string): Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const lines = wrapChalkLines(item.text);
  const pad = 18;
  const weight = 800;
  // The font size that fits the widest line into the texture's width (capped).
  ctx.font = `${weight} 100px ${family}`;
  const widest = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
  const fs = Math.max(34, Math.min(150, ((TEX_W - 2 * pad) / widest) * 100));
  const lineH = Math.round(fs * 1.08);
  const authorFs = Math.round(Math.max(26, Math.min(46, fs * 0.42)));
  const authorH = Math.round(authorFs * 1.6);
  const h = lineH * lines.length + authorH;
  canvas.width = TEX_W;
  canvas.height = h;
  const colour = chalkColour(item.style, dark);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colour;
  ctx.font = `${weight} ${fs}px ${family}`;
  const rnd = seeded(item.key);
  lines.forEach((line, i) => {
    const y = lineH * i + lineH / 2;
    // A second, offset pass at low opacity roughens the strokes like chalk on asphalt.
    ctx.globalAlpha = 0.35;
    ctx.fillText(line, TEX_W / 2 + (rnd() - 0.5) * 5, y + (rnd() - 0.5) * 5, TEX_W - pad);
    ctx.globalAlpha = 0.92;
    ctx.fillText(line, TEX_W / 2, y, TEX_W - pad);
  });
  ctx.globalAlpha = 0.85;
  ctx.font = `650 ${authorFs}px ${family}`;
  const by = `— ${item.author}${item.more > 0 ? ` · +${item.more} more` : ''}`;
  ctx.fillText(by, TEX_W / 2, lineH * lines.length + authorH / 2, TEX_W - pad);
  // Speckles where the chalk did not take (the asphalt's grain shows through).
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = 1;
  const dots = Math.round((TEX_W * h) / 90);
  for (let i = 0; i < dots; i++) {
    const s = 1 + rnd() * 2.6;
    ctx.globalAlpha = 0.35 + rnd() * 0.65;
    ctx.fillRect(rnd() * TEX_W, rnd() * h, s, s * (0.6 + rnd()));
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const lenM = lines.length * CHALK_LINE_M + CHALK_AUTHOR_M;
  return { canvas, w: TEX_W, h, lenM };
}

const A: ScreenPoint = createScreenPoint();
const B: ScreenPoint = createScreenPoint();
const C: ScreenPoint = createScreenPoint();

/**
 * Draws the texts flat on the asphalt, farthest first. Slices behind a crest are skipped, the
 * far ones fade into the haze. Returns how many texts were (at least partly) drawn.
 */
export function drawChalkOnRoad(
  ctx: CanvasRenderingContext2D,
  strip: RoadStrip,
  vp: Viewport,
  cam: Camera,
  dpr: number,
  items: readonly RoadChalkDraw[],
  textures: ChalkTextures,
  dark: boolean,
  family: string,
): number {
  const d = cam.distanceM;
  const hw = ROAD.halfWidthM - EDGE_M;
  let drawn = 0;
  for (const item of items) {
    const tex = textures.get(item, dark, family);
    if (!tex || item.alpha <= 0) continue;
    const near = d + item.aheadM;
    const sliceH = tex.h / SLICES;
    let any = false;
    ctx.save();
    for (let i = 0; i < SLICES; i++) {
      const sFar = near + tex.lenM * (1 - i / SLICES);
      const sNear = near + tex.lenM * (1 - (i + 1) / SLICES);
      if (sNear < d - CAMERA.backM + CAMERA.nearM + 0.4) continue;
      const k = strip.pointAt(vp, cam, sFar, -hw, 0, A);
      if (k === 0 || strip.pointAt(vp, cam, sFar, hw, 0, B) === 0) continue;
      const kn = strip.pointAt(vp, cam, sNear, -hw, 0, C);
      if (kn === 0 || strip.hiddenAt(k, A.y) || strip.hiddenAt(kn, C.y)) continue;
      const fade = Math.max(0.25, 1 - A.depth / 160);
      ctx.globalAlpha = item.alpha * fade;
      ctx.setTransform(
        (dpr * (B.x - A.x)) / tex.w,
        (dpr * (B.y - A.y)) / tex.w,
        (dpr * (C.x - A.x)) / sliceH,
        (dpr * (C.y - A.y)) / sliceH,
        dpr * A.x,
        dpr * A.y,
      );
      // A hair of overlap so no seam shows between slices.
      ctx.drawImage(tex.canvas, 0, i * sliceH, tex.w, sliceH + 0.6, 0, 0, tex.w, sliceH + 0.6);
      any = true;
    }
    ctx.restore();
    if (any) drawn++;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return drawn;
}
