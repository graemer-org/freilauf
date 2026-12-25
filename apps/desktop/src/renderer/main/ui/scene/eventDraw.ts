/**
 * What comes with a quick event (docs/events.md), as flat shapes like the rest of the scene:
 * a dog and a tractor from behind, a pothole and a branch on the road, a level-crossing boom, a
 * cap in the wind. Plain canvas calls; place and size come from the renderer.
 */
import type { ScenePalette } from './palette';
import { hash01 } from './sceneMath';

const TAU = Math.PI * 2;
/** Tyres and holes are dark by day and by night (the palette's own tyres turn pale at night). */
const RUBBER = '#1c1c20';
type Ctx = CanvasRenderingContext2D;

/** A dog running away from the camera, `k` pixels per metre, standing on (x, y). */
export function drawDog(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  k: number,
  timeS: number,
  reduced: boolean,
  bottle: boolean,
): void {
  const run = reduced ? 0.6 : timeS * 15;
  const hop = reduced ? 0 : Math.abs(Math.sin(run / 2)) * 0.06;
  const X = (m: number): number => x + m * k;
  const Y = (m: number): number => y - (m + hop) * k;
  const oval = (mx: number, my: number, rx: number, ry: number, c: string, tilt = 0): void => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.ellipse(X(mx), Y(my), rx * k, ry * k, tilt, 0, TAU);
    ctx.fill();
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.fillStyle = p.shadow;
  ctx.beginPath();
  ctx.ellipse(x, y, 0.32 * k, 0.07 * k, 0, 0, TAU);
  ctx.fill();
  // Legs: the front pair a little further in.
  ctx.strokeStyle = p.hideDark;
  ctx.lineWidth = 0.09 * k;
  for (const [m, ph] of [
    [-0.13, 0],
    [0.13, Math.PI],
  ] as const) {
    const lift = reduced ? 0.03 : Math.max(0, Math.sin(run + ph)) * 0.14;
    ctx.beginPath();
    ctx.moveTo(X(m), Y(0.34));
    ctx.lineTo(X(m * 1.35), y - lift * k);
    ctx.stroke();
  }
  // Head with ears beyond the back, then the body, the tail nearest.
  oval(0, 0.75, 0.15, 0.15, p.hide);
  oval(-0.15, 0.78, 0.06, 0.13, p.hideDark, 0.35);
  oval(0.15, 0.78, 0.06, 0.13, p.hideDark, -0.35);
  if (bottle) {
    ctx.fillStyle = p.water;
    ctx.beginPath();
    ctx.roundRect(X(0.12), Y(0.74), 0.34 * k, 0.13 * k, 0.04 * k);
    ctx.fill();
    ctx.fillStyle = p.ink2;
    ctx.fillRect(X(0.46), Y(0.71), 0.06 * k, 0.07 * k);
  }
  oval(0, 0.47, 0.2, 0.24, p.hide);
  oval(0, 0.36, 0.1, 0.09, p.sheep);
  const wag = reduced ? 0.12 : Math.sin(timeS * 20) * 0.16;
  ctx.strokeStyle = p.hideDark;
  ctx.lineWidth = 0.08 * k;
  ctx.beginPath();
  ctx.moveTo(X(0), Y(0.58));
  ctx.quadraticCurveTo(X(wag * 0.4), Y(0.8), X(wag), Y(0.92));
  ctx.stroke();
  ctx.restore();
}

/** Width of the tractor (m), and its height with the exhaust. */
export const TRACTOR = { halfM: 1.05, heightM: 2.75 } as const;

/** A tractor from behind; `smoke` seconds of black clouds, or −1. */
export function drawTractor(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  k: number,
  timeS: number,
  reduced: boolean,
  smoke: number,
): void {
  const jolt = reduced ? 0 : Math.sin(timeS * 23) * 0.012;
  const X = (m: number): number => x + m * k;
  const Y = (m: number): number => y - (m + jolt) * k;
  const box = (x0: number, y0: number, w: number, h: number, r: number, c: string): void => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.roundRect(X(x0), Y(y0 + h), w * k, h * k, r * k);
    ctx.fill();
  };
  ctx.save();
  ctx.fillStyle = p.shadow;
  ctx.beginPath();
  ctx.ellipse(x, y, 1.15 * k, 0.12 * k, 0, 0, TAU);
  ctx.fill();
  // Exhaust and its clouds, beyond the cab.
  box(0.62, 1.4, 0.09, 1.2, 0.03, RUBBER);
  const puffs = smoke >= 0 ? 5 : 2;
  for (let i = 0; i < puffs; i++) {
    const t = reduced ? (i + 0.5) / puffs : (timeS * (smoke >= 0 ? 0.9 : 0.6) + i / puffs) % 1;
    ctx.globalAlpha = (1 - t) * (smoke >= 0 ? 0.6 : 0.3);
    ctx.fillStyle = p.ink2;
    ctx.beginPath();
    ctx.arc(
      X(0.66 + t * 0.5),
      Y(2.65 + t * 0.9),
      (0.1 + t * (smoke >= 0 ? 0.42 : 0.2)) * k,
      0,
      TAU,
    );
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Cab with its window, the body, the red triangle for slow vehicles.
  box(-0.52, 1.2, 1.04, 1.15, 0.12, p.lampGreen);
  box(-0.42, 1.5, 0.84, 0.68, 0.07, p.glass);
  box(-0.6, 2.32, 1.2, 0.12, 0.05, p.ink2);
  box(-0.5, 0.55, 1.0, 0.75, 0.08, p.leafDark);
  // Great rear wheels.
  box(-1.05, 0, 0.44, 1.5, 0.16, RUBBER);
  box(0.61, 0, 0.44, 1.5, 0.16, RUBBER);
  ctx.strokeStyle = p.metal;
  ctx.lineWidth = Math.max(0.6, 0.03 * k);
  if (k > 14)
    for (const side of [-0.83, 0.83])
      for (let i = 0; i < 5; i++) {
        const u = reduced ? i / 5 : (i / 5 + timeS * 0.9) % 1;
        ctx.beginPath();
        ctx.moveTo(X(side - 0.17), Y(0.12 + u * 1.26));
        ctx.lineTo(X(side + 0.17), Y(0.2 + u * 1.2));
        ctx.stroke();
      }
  ctx.fillStyle = p.lampRed;
  ctx.beginPath();
  ctx.moveTo(X(0), Y(1.2));
  ctx.lineTo(X(-0.24), Y(0.8));
  ctx.lineTo(X(0.24), Y(0.8));
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.lampAmber;
  for (const side of [-0.42, 0.42]) {
    ctx.beginPath();
    ctx.arc(X(side), Y(0.95), 0.07 * k, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** A hole in the asphalt with crumbs round it. */
export function drawPothole(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  rx: number,
  ry: number,
): void {
  ctx.fillStyle = p.dark ? p.metal : p.stoneLine;
  ctx.beginPath();
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU;
    const r = 0.92 + hash01(i, 5) * 0.22;
    ctx.lineTo(x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = RUBBER;
  ctx.beginPath();
  ctx.ellipse(x, y + ry * 0.08, rx * 0.78, ry * 0.72, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = p.gravel;
  for (let i = 0; i < 7; i++) {
    const a = hash01(i, 6) * TAU;
    ctx.beginPath();
    ctx.ellipse(
      x + Math.cos(a) * rx * 1.25,
      y + Math.sin(a) * ry * 1.3,
      Math.max(0.6, rx * 0.06),
      Math.max(0.5, ry * 0.1),
      0,
      0,
      TAU,
    );
    ctx.fill();
  }
}

/** A branch across the lane, with twigs and a few leaves; `k` pixels per metre. */
export function drawBranch(ctx: Ctx, p: ScenePalette, x: number, y: number, k: number): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.fillStyle = p.shadow;
  ctx.beginPath();
  ctx.ellipse(x, y, 1.05 * k, 0.1 * k, 0, 0, TAU);
  ctx.fill();
  const line = (x0: number, y0: number, x1: number, y1: number, w: number): void => {
    ctx.strokeStyle = p.bark;
    ctx.lineWidth = Math.max(1, w * k);
    ctx.beginPath();
    ctx.moveTo(x + x0 * k, y - y0 * k);
    ctx.lineTo(x + x1 * k, y - y1 * k);
    ctx.stroke();
  };
  line(-1, 0.08, 0.95, 0.16, 0.15);
  line(0.2, 0.13, 0.62, 0.5, 0.07);
  line(-0.35, 0.1, -0.62, 0.42, 0.07);
  line(0.62, 0.15, 1.05, 0.36, 0.06);
  for (const [mx, my, c] of [
    [0.64, 0.54, p.leaf1],
    [0.5, 0.42, p.leaf2],
    [-0.64, 0.46, p.leaf2],
    [-0.5, 0.36, p.leaf1],
    [1.07, 0.39, p.leaf1],
    [0.92, 0.28, p.leaf2],
  ] as const) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.ellipse(x + mx * k, y - my * k, 0.13 * k, 0.08 * k, mx, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** One boom with its post: the post at (x, y), the boom `lengthM` towards `dir`. */
export function drawBoom(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  k: number,
  dir: 1 | -1,
  lengthM: number,
  angleDeg: number,
  lit: 0 | 1 | null,
): void {
  const a = (angleDeg * Math.PI) / 180;
  const hy = y - 1.05 * k;
  const dx = dir * Math.cos(a);
  const dy = -Math.sin(a);
  const w = Math.max(1.6, 0.15 * k);
  ctx.save();
  ctx.fillStyle = p.metal;
  ctx.fillRect(x - 0.11 * k, y - 1.2 * k, 0.22 * k, 1.2 * k);
  ctx.lineCap = 'butt';
  // A dark edge, so that the white parts show against a pale sky.
  ctx.strokeStyle = p.metal;
  ctx.lineWidth = w * 1.35;
  ctx.beginPath();
  ctx.moveTo(x, hy);
  ctx.lineTo(x + dx * lengthM * k, hy + dy * lengthM * k);
  ctx.stroke();
  ctx.lineWidth = w;
  const n = 6;
  for (let i = 0; i < n; i++) {
    const u0 = (i / n) * lengthM * k;
    const u1 = ((i + 1) / n) * lengthM * k;
    ctx.strokeStyle = i % 2 ? p.sheep : p.lampRed;
    ctx.beginPath();
    ctx.moveTo(x + dx * u0, hy + dy * u0);
    ctx.lineTo(x + dx * u1, hy + dy * u1);
    ctx.stroke();
  }
  // Two red lamps, one lit after the other.
  ctx.fillStyle = p.lamp;
  ctx.beginPath();
  ctx.roundRect(x - 0.36 * k, y - 1.95 * k, 0.72 * k, 0.4 * k, 0.1 * k);
  ctx.fill();
  for (const i of [0, 1] as const) {
    ctx.fillStyle = lit === null || lit === i ? p.lampRed : p.lampOff;
    ctx.beginPath();
    ctx.arc(x + (i ? 0.17 : -0.17) * k, y - 1.75 * k, 0.13 * k, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** Air and leaves blown across the picture from the left. */
export function drawGust(
  ctx: Ctx,
  p: ScenePalette,
  w: number,
  h: number,
  timeS: number,
  strength: number,
  reduced: boolean,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = p.ink2;
  ctx.lineWidth = Math.max(1.2, h * 0.006);
  for (let i = 0; i < 9; i++) {
    const t = reduced ? hash01(i, 21) : (timeS * (0.55 + hash01(i, 22) * 0.4) + hash01(i, 21)) % 1;
    const y = h * (0.2 + 0.68 * hash01(i, 23));
    const x = -0.25 * w + t * 1.5 * w;
    const len = w * (0.12 + 0.1 * hash01(i, 24));
    ctx.globalAlpha = strength * 0.45 * Math.sin(Math.PI * t);
    ctx.beginPath();
    ctx.moveTo(x - len, y);
    ctx.quadraticCurveTo(x - len * 0.3, y - h * 0.03, x, y);
    ctx.stroke();
  }
  for (let i = 0; i < 10; i++) {
    const t = reduced ? hash01(i, 31) : (timeS * (0.45 + hash01(i, 32) * 0.4) + hash01(i, 31)) % 1;
    const x = -0.1 * w + t * 1.2 * w;
    const y = h * (0.25 + 0.6 * hash01(i, 33)) + Math.sin(t * 9 + i) * h * 0.03;
    const r = Math.max(2.5, h * 0.018);
    ctx.globalAlpha = strength * 0.95 * Math.sin(Math.PI * t);
    ctx.fillStyle = i % 2 ? p.leaf1 : p.roof;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.55, t * 14 + i, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** The rider's cap, flown off: up and away to the right. */
export function drawCap(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  k: number,
  spin: number,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(spin);
  ctx.fillStyle = p.jersey;
  ctx.beginPath();
  ctx.arc(0, 0, 0.17 * k, Math.PI, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.ink2;
  ctx.beginPath();
  ctx.ellipse(0.17 * k, 0, 0.17 * k, 0.04 * k, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Short rays round the rider for a moment: it went well. `t` 0 … 1. */
export function drawRays(
  ctx: Ctx,
  colour: string,
  x: number,
  y: number,
  k: number,
  t: number,
  reduced: boolean,
): void {
  const from = reduced ? 1.15 : 0.85 + t * 0.75;
  ctx.save();
  ctx.globalAlpha = reduced ? 0.8 : 1 - t;
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1.5, 0.07 * k);
  ctx.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.02 + (i / 8) * 0.96);
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * from * k, y + Math.sin(a) * from * k);
    ctx.lineTo(x + Math.cos(a) * (from + 0.28) * k, y + Math.sin(a) * (from + 0.28) * k);
    ctx.stroke();
  }
  ctx.restore();
}

/** A hubcap-sized ring rolling off, with the stars one sees after a hole. */
export function drawClonk(
  ctx: Ctx,
  p: ScenePalette,
  x: number,
  y: number,
  k: number,
  t: number,
  reduced: boolean,
): void {
  ctx.save();
  ctx.globalAlpha = reduced ? 0.9 : 1 - Math.max(0, t - 0.6) / 0.4;
  for (let i = 0; i < 5; i++) {
    const a = Math.PI * (1.1 + (i / 4) * 0.8);
    const r = (1.25 + (reduced ? 0 : Math.sin(t * 9 + i) * 0.06)) * k;
    const sx = x + Math.cos(a) * r;
    const sy = y + Math.sin(a) * r * 0.9;
    ctx.fillStyle = p.lampAmber;
    ctx.beginPath();
    for (let j = 0; j < 10; j++) {
      const b = (j / 10) * TAU - Math.PI / 2;
      const s = (j % 2 ? 0.05 : 0.12) * k;
      ctx.lineTo(sx + Math.cos(b) * s, sy + Math.sin(b) * s);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** A snail in a hurry, from the side, with a laurel green shell band; heads right. */
export function drawSnail(ctx: Ctx, p: ScenePalette, x: number, y: number, k: number): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = p.skin;
  ctx.lineWidth = 0.14 * k;
  ctx.beginPath();
  ctx.moveTo(x - 0.45 * k, y - 0.07 * k);
  ctx.lineTo(x + 0.35 * k, y - 0.07 * k);
  ctx.quadraticCurveTo(x + 0.55 * k, y - 0.1 * k, x + 0.55 * k, y - 0.4 * k);
  ctx.stroke();
  ctx.lineWidth = 0.05 * k;
  for (const m of [0.5, 0.66]) {
    ctx.beginPath();
    ctx.moveTo(x + 0.55 * k, y - 0.42 * k);
    ctx.lineTo(x + m * k, y - 0.62 * k);
    ctx.stroke();
  }
  ctx.fillStyle = p.roof;
  ctx.beginPath();
  ctx.arc(x - 0.05 * k, y - 0.38 * k, 0.32 * k, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = p.sheep;
  ctx.lineWidth = 0.06 * k;
  ctx.beginPath();
  ctx.arc(x - 0.05 * k, y - 0.38 * k, 0.17 * k, 0.4, 5.2);
  ctx.stroke();
  ctx.restore();
}
