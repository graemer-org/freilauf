/**
 * Drawing for Freilauf Wrap (docs/wrap.md): the charts and pictograms of the cards, and whole
 * cards as images (1080 × 1920 portrait, 1080 × 1080 square) for "Save as image". Canvas 2D
 * only — the same functions draw the charts on screen and in the PNG, made locally.
 * Colours come from the app's tokens (main.css), so both follow the light and dark themes.
 */
import type { WrapAccent, WrapCard, WrapChart } from '../../../core/wrap/cards';
import { posterFacts } from '../../../core/wrap/cards';
import type { PersonaId } from '../../../core/wrap/persona';
import type { WrapStats } from '../../../core/wrap/stats';
import type { Rgb } from '../scene/palette';
import { css, mix, parseColor } from '../scene/palette';

export interface WrapPalette {
  dark: boolean;
  bg: string;
  surface: string;
  text: string;
  text2: string;
  text3: string;
  accent: string;
  accentSoft: string;
  accentFaint: string;
  track: string;
  zones: string[];
  font: string;
}

export type ImageFormat = 'portrait' | 'square';

export const IMAGE_SIZES: Record<ImageFormat, { width: number; height: number }> = {
  portrait: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
};

const FALLBACK = {
  bg: '#f3f3f6',
  surface: '#ffffff',
  text: '#1b1b1f',
  text2: '#63636b',
  text3: '#a3a3aa',
  accent: '#0b63d1',
  zones: ['#b9c2cd', '#6aa6e0', '#3f9d6b', '#ecb22e', '#ee8445', '#c8323f', '#5d2a8c'],
};

const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif";

/** Any CSS colour → #rrggbb / rgba() through a canvas (null outside a DOM). */
function normaliser(): (c: string) => string {
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return (c) => c;
    return (c) => {
      ctx.fillStyle = '#000';
      ctx.fillStyle = c;
      return String(ctx.fillStyle);
    };
  } catch {
    return (c) => c;
  }
}

/** Builds the palette from token values (pure; tested). */
export function buildWrapPalette(
  tokens: Partial<Record<'bg' | 'surface' | 'text' | 'text2' | 'text3' | 'accent', string>> & {
    zones?: string[];
  },
  normalise: (c: string) => string = (c) => c,
): WrapPalette {
  const read = (v: string | undefined, fb: string): Rgb =>
    parseColor(normalise((v ?? '').trim() || fb)) ?? parseColor(fb)!;
  const bg = read(tokens.bg, FALLBACK.bg);
  const surface = read(tokens.surface, FALLBACK.surface);
  const text = read(tokens.text, FALLBACK.text);
  const accent = read(tokens.accent, FALLBACK.accent);
  const lum = (c: Rgb): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const dark = lum(surface) < lum(text);
  return {
    dark,
    bg: css(mix(bg, accent, dark ? 0.1 : 0.07)),
    surface: css(surface),
    text: css(text),
    text2: css(read(tokens.text2, FALLBACK.text2)),
    text3: css(read(tokens.text3, FALLBACK.text3)),
    accent: css(accent),
    accentSoft: css(accent, dark ? 0.3 : 0.2),
    accentFaint: css(accent, dark ? 0.14 : 0.09),
    track: css(mix(surface, text, dark ? 0.16 : 0.1)),
    zones: FALLBACK.zones.map((z, i) => css(read(tokens.zones?.[i], z))),
    font: FONT,
  };
}

/** The palette of a card from the live tokens of the page. */
export function readWrapPalette(
  accent: WrapAccent,
  el: Element = document.documentElement,
): WrapPalette {
  const style = getComputedStyle(el);
  const v = (name: string): string => style.getPropertyValue(name).trim();
  return buildWrapPalette(
    {
      bg: v('--bg'),
      surface: v('--surface'),
      text: v('--text'),
      text2: v('--text-2'),
      text3: v('--text-3'),
      accent: v(`--${accent}`),
      zones: [1, 2, 3, 4, 5, 6, 7].map((z) => v(`--zone-${z}`)),
    },
    normaliser(),
  );
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Ctx = CanvasRenderingContext2D;

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function font(p: WrapPalette, px: number, weight = 600): string {
  return `${weight} ${Math.round(px)}px ${p.font}`;
}

/** Splits text into lines that fit `maxW` (at most `maxLines`, the last one ellipsised). */
export function wrapText(
  measure: (s: string) => number,
  text: string,
  maxW: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (measure(next) <= maxW || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last.length > 1 && measure(`${last}…`) > maxW) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

// ───────────── charts ─────────────

/** Draws a card's chart into `r`. */
export function drawChart(ctx: Ctx, chart: WrapChart, r: Rect, p: WrapPalette): void {
  ctx.save();
  switch (chart.kind) {
    case 'bars':
      drawBars(ctx, chart.values, chart.labels, chart.highlight, r, p);
      break;
    case 'clock':
      drawClock(ctx, chart.hours, r, p);
      break;
    case 'mountain':
      drawMountains(ctx, chart.ratio, r, p);
      break;
    case 'journey':
      drawJourney(ctx, chart.ratio, r, p);
      break;
    case 'streak':
      drawStreak(ctx, chart.length, chart.weeks, r, p);
      break;
    case 'zones':
      drawBars(ctx, chart.values, ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'], null, r, p, p.zones);
      break;
    case 'versus':
      drawVersus(ctx, chart.left, chart.right, r, p);
      break;
    case 'laps':
      drawLaps(ctx, chart.count, r, p);
      break;
    case 'power':
      drawBars(
        ctx,
        chart.values.map((v) => v.w),
        chart.values.map((v) => v.label),
        null,
        r,
        p,
        undefined,
        chart.values.map((v) => `${v.w} W`),
      );
      break;
    case 'slices':
      drawSlices(ctx, chart.count, r, p);
      break;
    case 'spark':
      drawSpark(ctx, chart.values, r, p);
      break;
    case 'badge':
      drawBadge(ctx, chart.persona as PersonaId, r, p);
      break;
  }
  ctx.restore();
}

function drawBars(
  ctx: Ctx,
  values: readonly number[],
  labels: readonly string[],
  highlight: number | null,
  r: Rect,
  p: WrapPalette,
  colours?: readonly string[],
  valueLabels?: readonly string[],
): void {
  const n = values.length;
  if (n === 0) return;
  const max = Math.max(1, ...values);
  const labelH = Math.max(14, r.h * 0.12);
  const topH = valueLabels ? labelH : 0;
  const gap = Math.max(2, (r.w / n) * 0.22);
  const bw = (r.w - gap * (n - 1)) / n;
  const chartH = r.h - labelH - topH - 6;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (let i = 0; i < n; i++) {
    const x = r.x + i * (bw + gap);
    const h = Math.max(values[i]! > 0 ? 3 : 1.5, (values[i]! / max) * chartH);
    const y = r.y + topH + chartH - h;
    ctx.fillStyle =
      colours?.[i] ?? (highlight === null || highlight === i ? p.accent : p.accentSoft);
    roundRect(ctx, x, y, bw, h, Math.min(bw / 2, 10));
    ctx.fill();
    ctx.fillStyle = p.text2;
    ctx.font = font(p, Math.min(labelH * 0.8, bw * 0.9 + 6), 600);
    ctx.fillText(labels[i] ?? '', x + bw / 2, r.y + r.h - 2);
    if (valueLabels) {
      ctx.fillStyle = p.text;
      ctx.font = font(p, labelH * 0.8, 700);
      ctx.fillText(valueLabels[i] ?? '', x + bw / 2, y - 6);
    }
  }
}

function drawClock(ctx: Ctx, hours: readonly number[], r: Rect, p: WrapPalette): void {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R = Math.min(r.w, r.h) / 2 - 4;
  const inner = R * 0.36;
  const max = Math.max(1, ...hours);
  ctx.strokeStyle = p.track;
  ctx.lineWidth = Math.max(1, R * 0.012);
  ctx.beginPath();
  ctx.arc(cx, cy, inner, 0, Math.PI * 2);
  ctx.stroke();
  const top = hours.indexOf(max);
  for (let h = 0; h < 24; h++) {
    const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
    const len = inner + 6 + (hours[h]! / max) * (R - inner - 6);
    ctx.strokeStyle = h === top ? p.accent : hours[h]! > 0 ? p.accentSoft : p.track;
    ctx.lineWidth = Math.max(3, R * 0.07);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (inner + 6), cy + Math.sin(a) * (inner + 6));
    ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
    ctx.stroke();
  }
  ctx.fillStyle = p.text2;
  ctx.font = font(p, Math.max(11, R * 0.1), 700);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [h, label] of [
    [0, '0'],
    [6, '6'],
    [12, '12'],
    [18, '18'],
  ] as const) {
    const a = (h / 24) * Math.PI * 2 - Math.PI / 2;
    ctx.fillText(label, cx + Math.cos(a) * inner * 0.68, cy + Math.sin(a) * inner * 0.68);
  }
}

function mountainPath(ctx: Ctx, x: number, base: number, w: number, h: number): void {
  ctx.beginPath();
  ctx.moveTo(x, base);
  ctx.lineTo(x + w * 0.38, base - h * 0.72);
  ctx.lineTo(x + w * 0.48, base - h * 0.62);
  ctx.lineTo(x + w * 0.62, base - h);
  ctx.lineTo(x + w, base);
  ctx.closePath();
}

function drawMountains(ctx: Ctx, ratio: number, r: Rect, p: WrapPalette): void {
  const whole = Math.min(12, Math.floor(ratio));
  const part = ratio < 1 ? ratio : ratio - Math.floor(ratio);
  const count = Math.max(1, whole + (part > 0.05 && whole < 12 ? 1 : 0));
  const base = r.y + r.h - 4;
  const w = Math.min(r.w / Math.max(3, count * 0.72 + 0.28), r.h * 1.3);
  const step = count > 1 ? (r.w - w) / (count - 1) : 0;
  const x0 = count > 1 ? r.x : r.x + (r.w - w) / 2;
  for (let i = 0; i < count; i++) {
    const x = x0 + i * Math.min(step, w * 0.72);
    const full = i < whole;
    // The reference mountain's outline, filled up to the share climbed.
    mountainPath(ctx, x, base, w, r.h - 8);
    ctx.fillStyle = p.accentFaint;
    ctx.fill();
    ctx.save();
    mountainPath(ctx, x, base, w, r.h - 8);
    ctx.clip();
    const fillH = full ? r.h : (ratio < 1 ? ratio : part) * (r.h - 8);
    ctx.fillStyle = full ? p.accent : p.accentSoft;
    ctx.fillRect(x, base - fillH, w, fillH);
    // Snow cap.
    ctx.fillStyle = p.surface;
    ctx.globalAlpha = full ? 0.85 : 0.5;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.5, base - (r.h - 8) * 0.8);
    ctx.lineTo(x + w * 0.62, base - (r.h - 8));
    ctx.lineTo(x + w * 0.76, base - (r.h - 8) * 0.62);
    ctx.lineTo(x + w * 0.64, base - (r.h - 8) * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function drawJourney(ctx: Ctx, ratio: number, r: Rect, p: WrapPalette): void {
  const laps = Math.min(8, Math.max(1, Math.ceil(ratio)));
  const rowH = r.h / Math.max(3, laps);
  for (let i = 0; i < laps; i++) {
    const y = r.y + rowH * (i + 0.5);
    const share = Math.min(1, Math.max(0, ratio - i));
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(4, rowH * 0.28);
    ctx.strokeStyle = p.track;
    ctx.beginPath();
    ctx.moveTo(r.x + 12, y);
    ctx.lineTo(r.x + r.w - 12, y);
    ctx.stroke();
    ctx.strokeStyle = share >= 1 ? p.accent : p.accentSoft;
    ctx.beginPath();
    ctx.moveTo(r.x + 12, y);
    ctx.lineTo(r.x + 12 + (r.w - 24) * share, y);
    ctx.stroke();
    ctx.fillStyle = p.surface;
    for (const end of [r.x + 12, r.x + r.w - 12]) {
      ctx.beginPath();
      ctx.arc(end, y, ctx.lineWidth * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawStreak(ctx: Ctx, days: number, weeks: number, r: Rect, p: WrapPalette): void {
  const n = Math.min(35, Math.max(1, days));
  const cols = 7;
  const rows = Math.ceil(n / cols);
  const gap = 8;
  const size = Math.min(
    (r.w - gap * (cols - 1)) / cols,
    (r.h - gap * (rows - 1)) / Math.max(rows, 3),
  );
  const x0 = r.x + (r.w - (size * cols + gap * (cols - 1))) / 2;
  for (let i = 0; i < n; i++) {
    const cx = x0 + (i % cols) * (size + gap);
    const cy = r.y + Math.floor(i / cols) * (size + gap);
    ctx.fillStyle = i === n - 1 ? p.accent : p.accentSoft;
    roundRect(ctx, cx, cy, size, size, size * 0.22);
    ctx.fill();
  }
  if (weeks > 1) {
    const y = r.y + rows * (size + gap) + gap;
    const wn = Math.min(26, weeks);
    const w = (r.w - 4 * (wn - 1)) / wn;
    const h = Math.min(18, r.y + r.h - y);
    if (h > 4) {
      for (let i = 0; i < wn; i++) {
        ctx.fillStyle = p.accentFaint;
        roundRect(ctx, r.x + i * (w + 4), y, w, h, h / 2);
        ctx.fill();
      }
    }
  }
}

function drawVersus(
  ctx: Ctx,
  left: { label: string; value: number },
  right: { label: string; value: number },
  r: Rect,
  p: WrapPalette,
): void {
  const max = Math.max(1, left.value, right.value);
  const rowH = r.h / 2;
  for (const [i, side] of [left, right].entries()) {
    const y = r.y + rowH * i + rowH * 0.2;
    const h = rowH * 0.46;
    ctx.fillStyle = p.track;
    roundRect(ctx, r.x, y, r.w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = i === 0 ? p.accent : p.accentSoft;
    roundRect(ctx, r.x, y, Math.max(h, (side.value / max) * r.w), h, h / 2);
    ctx.fill();
    ctx.fillStyle = p.text;
    ctx.font = font(p, h * 0.5, 700);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(side.label, r.x + h * 0.45, y + h / 2);
    ctx.textAlign = 'right';
    ctx.fillText(String(side.value), r.x + r.w - h * 0.45, y + h / 2);
  }
}

function drawLaps(ctx: Ctx, count: number, r: Rect, p: WrapPalette): void {
  const n = Math.min(24, Math.max(1, count));
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R = Math.min(r.w, r.h) / 2 - 4;
  for (let i = 0; i < n; i++) {
    const k = 1 - i / Math.max(n, 6);
    ctx.strokeStyle = i === 0 ? p.accent : p.accentSoft;
    ctx.lineWidth = Math.max(2, (R / Math.max(n, 6)) * 0.55);
    ctx.beginPath();
    // A loop course, a little squashed: like a route ridden round and round.
    ctx.ellipse(cx, cy, R * k, R * k * 0.62, -0.18, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.arc(
    cx + R * Math.cos(-0.18),
    cy + R * Math.sin(-0.18) * 0.62,
    Math.max(4, R * 0.05),
    0,
    Math.PI * 2,
  );
  ctx.fill();
}

function drawSlices(ctx: Ctx, count: number, r: Rect, p: WrapPalette): void {
  const n = Math.min(48, Math.max(1, Math.round(count)));
  const cols = Math.min(12, Math.max(4, Math.ceil(Math.sqrt(n * 2.2))));
  const rows = Math.ceil(n / cols);
  const cell = Math.min(r.w / cols, r.h / Math.max(rows, 2));
  const x0 = r.x + (r.w - cell * cols) / 2;
  for (let i = 0; i < n; i++) {
    const x = x0 + (i % cols) * cell + cell / 2;
    const y = r.y + Math.floor(i / cols) * cell + cell / 2;
    const s = cell * 0.42;
    // A slice: crust on top, tip down, a few toppings.
    ctx.fillStyle = i % 2 === 0 ? p.accent : p.accentSoft;
    ctx.beginPath();
    ctx.moveTo(x - s, y - s * 0.7);
    ctx.quadraticCurveTo(x, y - s * 1.05, x + s, y - s * 0.7);
    ctx.lineTo(x, y + s);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = p.surface;
    ctx.globalAlpha = 0.8;
    for (const [dx, dy] of [
      [-0.35, -0.35],
      [0.3, -0.3],
      [0, 0.15],
    ] as const) {
      ctx.beginPath();
      ctx.arc(x + dx * s, y + dy * s, s * 0.12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

function drawSpark(ctx: Ctx, values: readonly number[], r: Rect, p: WrapPalette): void {
  if (values.length < 2) return;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = Math.max(1, max - min);
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = Math.max(3, r.h * 0.03);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = r.x + (i / (values.length - 1)) * r.w;
    const y = r.y + r.h - ((v - min) / span) * r.h;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

/** The rider type's emblem: a simple pictogram in a ring. */
export function drawBadge(ctx: Ctx, id: PersonaId, r: Rect, p: WrapPalette): void {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const R = Math.min(r.w, r.h) / 2 - 2;
  ctx.fillStyle = p.accentFaint;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = Math.max(2, R * 0.06);
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.92, 0, Math.PI * 2);
  ctx.stroke();
  const s = R * 0.5;
  ctx.fillStyle = p.accent;
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = Math.max(2, R * 0.07);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (id) {
    case 'binge': {
      roundRect(ctx, cx - s, cy - s * 0.7, s * 2, s * 1.3, s * 0.18);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.25, cy - s * 0.38);
      ctx.lineTo(cx + s * 0.38, cy - 0.05 * s);
      ctx.lineTo(cx - s * 0.25, cy + s * 0.28);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.4, cy + s * 0.9);
      ctx.lineTo(cx + s * 0.4, cy + s * 0.9);
      ctx.stroke();
      break;
    }
    case 'rowdy': {
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const rr = i % 2 === 0 ? s : s * 0.48;
        const x = cx + Math.cos(a) * rr;
        const y = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'ghostHunter': {
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.7, cy + s * 0.8);
      ctx.lineTo(cx - s * 0.7, cy - s * 0.1);
      ctx.arc(cx, cy - s * 0.1, s * 0.7, Math.PI, 0);
      ctx.lineTo(cx + s * 0.7, cy + s * 0.8);
      for (let i = 0; i < 3; i++) {
        const x1 = cx + s * 0.7 - (i + 0.5) * ((s * 1.4) / 3);
        ctx.quadraticCurveTo(x1, cy + s * 0.45, x1 - s * 0.23, cy + s * 0.8);
      }
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = p.surface;
      for (const dx of [-0.27, 0.27]) {
        ctx.beginPath();
        ctx.arc(cx + dx * s, cy - s * 0.15, s * 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'mountainGoat': {
      mountainPath(ctx, cx - s * 1.05, cy + s * 0.75, s * 1.4, s * 1.25);
      ctx.fill();
      ctx.globalAlpha = 0.55;
      mountainPath(ctx, cx - s * 0.2, cy + s * 0.75, s * 1.2, s * 0.9);
      ctx.fill();
      ctx.globalAlpha = 1;
      break;
    }
    case 'social': {
      for (const [dx, k] of [
        [-0.62, 0.75],
        [0.62, 0.75],
        [0, 1],
      ] as const) {
        ctx.globalAlpha = k === 1 ? 1 : 0.6;
        ctx.beginPath();
        ctx.arc(cx + dx * s, cy - s * 0.3 * k, s * 0.3 * k, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx + dx * s, cy + s * 0.75, s * 0.55 * k, Math.PI, 0);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'explorer': {
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.95, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.55, cy - s * 0.55);
      ctx.lineTo(cx + s * 0.12, cy + s * 0.12);
      ctx.lineTo(cx - s * 0.12, cy - s * 0.12);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.55, cy + s * 0.55);
      ctx.lineTo(cx - s * 0.12, cy - s * 0.12);
      ctx.lineTo(cx + s * 0.12, cy + s * 0.12);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      break;
    }
    case 'sprinter': {
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.2, cy - s);
      ctx.lineTo(cx - s * 0.55, cy + s * 0.12);
      ctx.lineTo(cx - s * 0.02, cy + s * 0.12);
      ctx.lineTo(cx - s * 0.2, cy + s);
      ctx.lineTo(cx + s * 0.55, cy - s * 0.15);
      ctx.lineTo(cx + s * 0.02, cy - s * 0.15);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'earlyBird': {
      ctx.beginPath();
      ctx.arc(cx, cy + s * 0.35, s * 0.55, Math.PI, 0);
      ctx.fill();
      for (let i = 0; i < 7; i++) {
        const a = Math.PI + (i / 6) * Math.PI;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * s * 0.75, cy + s * 0.35 + Math.sin(a) * s * 0.75);
        ctx.lineTo(cx + Math.cos(a) * s * 1.0, cy + s * 0.35 + Math.sin(a) * s * 1.0);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx - s, cy + s * 0.55);
      ctx.lineTo(cx + s, cy + s * 0.55);
      ctx.stroke();
      break;
    }
    case 'nightOwl': {
      ctx.beginPath();
      ctx.arc(cx - s * 0.1, cy, s * 0.75, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.arc(cx + s * 0.22, cy - s * 0.2, s * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      for (const [dx, dy, k] of [
        [0.6, -0.6, 0.12],
        [0.8, 0.2, 0.08],
      ] as const) {
        ctx.beginPath();
        ctx.arc(cx + dx * s, cy + dy * s, s * k, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'diesel': {
      ctx.beginPath();
      ctx.arc(cx, cy + s * 0.35, s * 0.9, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy + s * 0.35);
      ctx.lineTo(cx + s * 0.45, cy - s * 0.25);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + s * 0.35, s * 0.14, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
}

// ───────────── whole cards as images ─────────────

/** The quiet road that runs through every card: Freilauf's own motif. */
function drawRoad(ctx: Ctx, w: number, h: number, p: WrapPalette): void {
  ctx.save();
  ctx.lineCap = 'round';
  const path = (): void => {
    ctx.beginPath();
    ctx.moveTo(w * 1.05, h * 0.08);
    ctx.bezierCurveTo(w * 0.55, h * 0.12, w * 0.95, h * 0.42, w * 0.45, h * 0.5);
    ctx.bezierCurveTo(w * 0.05, h * 0.56, w * 0.25, h * 0.86, -w * 0.05, h * 0.96);
  };
  path();
  ctx.strokeStyle = p.accentFaint;
  ctx.lineWidth = w * 0.16;
  ctx.stroke();
  path();
  ctx.strokeStyle = p.surface;
  ctx.globalAlpha = p.dark ? 0.12 : 0.6;
  ctx.lineWidth = Math.max(2, w * 0.006);
  ctx.setLineDash([w * 0.03, w * 0.03]);
  ctx.stroke();
  ctx.restore();
}

export interface CardImageOptions {
  format: ImageFormat;
  palette: WrapPalette;
  /** The period's label, for the footer. */
  label: string;
  demo?: boolean;
}

/** Draws a whole card (or the summary poster) onto a canvas of the format's size. */
export function drawCardImage(
  ctx: Ctx,
  card: WrapCard,
  stats: WrapStats,
  o: CardImageOptions,
): void {
  const { width: W, height: H } = IMAGE_SIZES[o.format];
  const p = o.palette;
  const sq = o.format === 'square';
  const pad = sq ? 72 : 96;
  ctx.save();
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, W, H);
  drawRoad(ctx, W, H, p);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const measure = (f: string) => (s: string) => {
    ctx.font = f;
    return ctx.measureText(s).width;
  };
  let y = pad + (sq ? 40 : 70);

  ctx.fillStyle = p.accent;
  ctx.font = font(p, sq ? 30 : 38, 800);
  ctx.fillText(card.kicker.toUpperCase(), pad, y);
  y += sq ? 24 : 40;

  if (card.id === 'poster') {
    drawPosterBody(ctx, stats, { pad, y, W, H, sq, p, measure });
  } else {
    const titleFont = font(p, sq ? 56 : 76, 800);
    const titleLines = wrapText(measure(titleFont), card.title, W - pad * 2, sq ? 2 : 3);
    ctx.font = titleFont;
    ctx.fillStyle = p.text;
    for (const line of titleLines) {
      y += sq ? 64 : 88;
      ctx.fillText(line, pad, y);
    }
    if (card.big) {
      const numText = new Intl.NumberFormat('en-GB', {
        minimumFractionDigits: card.big.decimals,
        maximumFractionDigits: card.big.decimals,
      }).format(card.big.value);
      const bigPx = sq ? 170 : 240;
      y += bigPx * 1.02;
      ctx.font = font(p, bigPx, 800);
      ctx.fillStyle = p.accent;
      // Shrink a long number to fit.
      let px = bigPx;
      while (px > 60 && ctx.measureText(numText).width > W - pad * 2 - 40) {
        px -= 8;
        ctx.font = font(p, px, 800);
      }
      ctx.fillText(numText, pad - 6, y);
      const nw = ctx.measureText(numText).width;
      ctx.font = font(p, sq ? 46 : 62, 700);
      ctx.fillStyle = p.text;
      const unitW = ctx.measureText(card.big.unit).width;
      if (pad + nw + 24 + unitW <= W - pad) ctx.fillText(card.big.unit, pad + nw + 20, y);
      else {
        y += sq ? 56 : 72;
        ctx.fillText(card.big.unit, pad, y);
      }
    }
    const lineFont = font(p, sq ? 34 : 42, 500);
    ctx.font = lineFont;
    ctx.fillStyle = p.text2;
    y += sq ? 22 : 36;
    let shown = 0;
    for (const line of card.lines) {
      for (const l of wrapText(measure(lineFont), line, W - pad * 2, 2)) {
        if (shown >= (sq ? 3 : 6)) break;
        y += sq ? 46 : 58;
        ctx.font = lineFont;
        ctx.fillText(l, pad, y);
        shown++;
      }
    }
    if (card.chart) {
      const top = Math.max(y + (sq ? 30 : 60), sq ? 660 : 1160);
      const bottom = H - pad - (sq ? 70 : 110);
      if (bottom - top > 80) {
        const r = { x: pad, y: top, w: W - pad * 2, h: bottom - top };
        const square =
          card.chart.kind === 'badge' || card.chart.kind === 'clock' || card.chart.kind === 'laps';
        drawChart(
          ctx,
          card.chart,
          square
            ? {
                x: r.x + (r.w - Math.min(r.w, r.h)) / 2,
                y: r.y,
                w: Math.min(r.w, r.h),
                h: Math.min(r.w, r.h),
              }
            : r,
          p,
        );
      }
    }
  }

  // Footer: the name of the feature and the period; "Demo" for the demo history.
  ctx.font = font(p, sq ? 30 : 36, 800);
  ctx.fillStyle = p.text;
  ctx.textAlign = 'left';
  ctx.fillText('Freilauf Wrap', pad, H - pad + (sq ? 20 : 10));
  ctx.font = font(p, sq ? 28 : 34, 600);
  ctx.fillStyle = p.text2;
  ctx.textAlign = 'right';
  ctx.fillText(o.demo ? `${o.label} · Demo` : o.label, W - pad, H - pad + (sq ? 20 : 10));
  ctx.restore();
}

function drawPosterBody(
  ctx: Ctx,
  stats: WrapStats,
  g: {
    pad: number;
    y: number;
    W: number;
    H: number;
    sq: boolean;
    p: WrapPalette;
    measure: (f: string) => (s: string) => number;
  },
): void {
  const { pad, W, sq, p } = g;
  let y = g.y;
  ctx.font = font(p, sq ? 72 : 110, 800);
  ctx.fillStyle = p.text;
  y += sq ? 78 : 120;
  ctx.fillText(stats.label, pad, y);
  const facts = posterFacts(stats);
  const cols = 2;
  const colW = (W - pad * 2) / cols;
  const rowH = sq ? 112 : 168;
  y += sq ? 40 : 70;
  facts.forEach((f, i) => {
    const x = pad + (i % cols) * colW;
    const top = y + Math.floor(i / cols) * rowH;
    ctx.fillStyle = p.text2;
    ctx.font = font(p, sq ? 26 : 34, 600);
    ctx.fillText(f.label, x, top + (sq ? 30 : 40));
    // A long value (a route name) shrinks to fit before it is shortened.
    const maxW = colW - 24;
    const full = sq ? 48 : 68;
    let px = full;
    let vf = font(p, px, 800);
    while (px > full * 0.6 && g.measure(vf)(f.value) > maxW) {
      px -= 2;
      vf = font(p, px, 800);
    }
    const v = wrapText(g.measure(vf), f.value, maxW, 1)[0] ?? '';
    ctx.font = vf;
    ctx.fillStyle = i === 0 ? p.accent : p.text;
    ctx.fillText(v, x, top + (sq ? 84 : 118));
  });
  const after = y + Math.ceil(facts.length / cols) * rowH + (sq ? 10 : 40);
  if (stats.persona) {
    const size = sq ? 150 : 240;
    const bottom = g.H - pad - (sq ? 60 : 110);
    const top = Math.min(after, bottom - size);
    drawBadge(ctx, stats.persona.id, { x: pad, y: top, w: size, h: size }, p);
    ctx.textAlign = 'left';
    ctx.fillStyle = p.text2;
    ctx.font = font(p, sq ? 26 : 34, 600);
    ctx.fillText('Rider type', pad + size + 36, top + size / 2 - (sq ? 14 : 22));
    ctx.fillStyle = p.text;
    ctx.font = font(p, sq ? 50 : 72, 800);
    ctx.fillText(stats.persona.name, pad + size + 36, top + size / 2 + (sq ? 36 : 52));
  }
}

/** Encodes a canvas as PNG bytes. */
export function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('The image could not be made.'));
        return;
      }
      blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
    }, 'image/png');
  });
}

/** Renders a card to a PNG of the format's exact size. */
export async function cardPng(
  card: WrapCard,
  stats: WrapStats,
  o: CardImageOptions,
): Promise<Uint8Array> {
  const { width, height } = IMAGE_SIZES[o.format];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Drawing is not available here.');
  drawCardImage(ctx, card, stats, o);
  return canvasPng(canvas);
}

/** `freilauf-wrap-2026-poster-portrait.png`. */
export function imageFileName(periodKey: string, cardId: string, format: ImageFormat): string {
  return `freilauf-wrap-${periodKey}-${cardId}-${format}.png`;
}
