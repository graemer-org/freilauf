/**
 * Canvas layer of the perspective ride scene: fills the quads that
 * roadMath.ts lays out, plus the sky, a far silhouette that turns with the
 * camera, roadside trees and posts, gradient signs, other riders and the
 * rider seen from behind. Flat token-derived colours, few lines, no
 * textures — the same restrained style as the side-on scene.
 *
 * Per frame the work is a fixed number of batched paths (one per colour and
 * fog level); nothing here depends on frame timing.
 */
import type { RouteTrack, SceneryModel } from '@freilauf/routes';
import { css, mix, parseColor, type Rgb, type ScenePalette } from './palette';
import { computePose, createPose, type Pose } from './riderPose';
import {
  anchorCamera,
  CAMERA,
  type Camera,
  createScreenPoint,
  fogLevel,
  horizonLine,
  otherLateralM,
  ROAD,
  RoadStrip,
  type ScreenPoint,
  type Viewport,
  viewportFor,
} from './roadMath';
import { formatGrade, hash01, valueNoise } from './sceneMath';
import type { GradeSign } from './routeSample';
import { GATE_DRAW_M, type PowerUpSceneFrame, type RiderFx } from './powerUpScene';
import { ChalkTextures, drawChalkOnRoad, type RoadChalkDraw } from './chalkRoad';
import {
  cutAlong,
  type PlacedArm,
  type PlacedBuilding,
  roofOf,
  SCENERY_LIMITS,
  SceneryFrame,
  stretchBand,
} from './roadScenery';
import type { LightPhase } from './greenWave';
import {
  arcPoint,
  drawBottle,
  drawCape,
  drawDrips,
  drawFeedBag,
  drawMudSpatter,
  drawProtection,
  drawPuddle,
  drawRiderFx,
  drawEnergy,
  drawProgressRing,
  drawRoughPatch,
  drawSplash,
  drawSwarm,
  drawTacks,
  drawTeamCarBehind,
  drawWrench,
} from './rumbleFx';

const TAU = Math.PI * 2;

/** Rumble damage drawn on the local bike seen from behind: a flat rear tyre, the chain off. */
interface Damage {
  flat: boolean;
  chain: boolean;
  timeS: number;
  reduced: boolean;
}
/** Fog levels (each is one batch of fills). */
const FOG_LEVELS = 6;
/** How far the colours go towards the haze at the far end. */
const FOG_MAX = 0.88;
/** Slope shades: lighter downhill, darker the steeper uphill (ink mixed in per step). */
const SHADES = [-1, 0, 1, 2] as const;
const SHADE_STEP = 0.035;

/** Shade of a stretch of road by its gradient (percent). */
export function slopeShade(gradePercent: number): -1 | 0 | 1 | 2 {
  if (gradePercent >= 6) return 2;
  if (gradePercent >= 2.5) return 1;
  if (gradePercent <= -2.5) return -1;
  return 0;
}

export interface RoadRider {
  id: string;
  name: string;
  /** Metres ahead along the road. */
  gapM: number;
  stale: boolean;
  crank: number;
  /** Rumble effects on that rider, if any. */
  fx?: RiderFx;
  /** The ghost rider (docs/ghost.md): drawn translucent, labelled with its gap. */
  ghost?: boolean;
}

/** How opaque the ghost rider is drawn (both views). */
export const GHOST_ALPHA = 0.4;

export interface RoadFrame {
  track: RouteTrack;
  camera: Camera;
  state: 'idle' | 'riding' | 'paused';
  /** Lateral position of the rider, metres right of the road reference. */
  riderX: number;
  /** Lean in radians (+ = right): into the bend and into the steering. */
  lean: number;
  crank: number;
  standing: number;
  tuck: number;
  /** Gradient under the rider for the label, percent. */
  gradeLabel: number;
  /** The next gradient sign ahead (for the label), if any. */
  next: (GradeSign & { inM: number }) | null;
  /** All gradient signs of the route (route distance). */
  signs: readonly GradeSign[];
  /** Route distance(s) of a finish or lap line, or NaN. */
  finishM: number;
  others: readonly RoadRider[];
  reducedMotion: boolean;
  /** Power-up gates ahead and the effect in progress (absent: none). */
  powerUps?: PowerUpSceneFrame;
  /** Rumble: hornets around the local rider hide the gaps in the name labels. */
  hideGaps?: boolean;
  /** Stored scenery of the route (buildings, land cover, water, town signs); absent = none. */
  scenery?: SceneryModel | null;
  /** Phases of the traffic lights ahead by route distance (greenWave.ts); absent = green. */
  lights?: ReadonlyMap<number, LightPhase>;
  /** A short remark about the lights just passed. */
  waveNote?: string | null;
  /** Chalk messages on the road ahead (ADR 0014), farthest first; absent = none. */
  chalk?: readonly RoadChalkDraw[];
}

interface FogColours {
  field: string[];
  verge: string[];
  /** By slope shade (−1 … 2, index + 1), then fog level: hills read as hills. */
  fieldShade: string[][];
  vergeShade: string[][];
  road: string[];
  edge: string[];
  mark: string[];
  trees: string[];
  treesDark: string[];
  posts: string[];
  ghost: string[];
  ghostJersey: string[];
  sign: string[];
  wall: string[];
  wallSide: string[];
  roof: string[];
  roofSide: string[];
  window: string[];
  cover: Record<'forest' | 'meadow' | 'farmland' | 'grass' | 'residential' | 'orchard', string[]>;
  water: string[];
  waterLine: string[];
  townSign: string[];
  signEnd: string[];
  lamp: string[];
  lampOff: string[];
}

interface RiderColours {
  tyre: string;
  frame: string;
  frameFar: string;
  jersey: string;
  jerseyShade: string;
  shorts: string;
  skin: string;
  helmet: string;
  shoe: string;
}

/** "+8 %", "−3 %", or "Flat" for a gradient sign. */
export function gradeWord(g: number): string {
  if (Math.abs(g) < 1) return 'Flat';
  return formatGrade(Math.round(g)).replace('.0 %', ' %');
}

export class RoadRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private vp: Viewport = viewportFor(1, 1);
  private pal: ScenePalette | null = null;
  private fog: FogColours | null = null;
  private skyFill: CanvasGradient | null = null;
  private skyFor = Number.NaN;
  private groundFill: CanvasGradient | null = null;
  private groundFor = Number.NaN;
  private local: RiderColours | null = null;
  private ghost: RiderColours | null = null;
  private family = 'system-ui, sans-serif';
  private labelFont = '';
  private nameFont = '';
  private signFont = '';
  private pillFont = '';
  private readonly strip = new RoadStrip();
  private readonly labels: { x: number; y: number; text: string; stale: boolean }[] = [];
  private readonly pose: Pose = createPose();
  private readonly a: ScreenPoint = createScreenPoint();
  private readonly b: ScreenPoint = createScreenPoint();
  private readonly c: ScreenPoint = createScreenPoint();
  private readonly d: ScreenPoint = createScreenPoint();
  private readonly e: ScreenPoint = createScreenPoint();
  private readonly g: ScreenPoint = createScreenPoint();
  private readonly scene = new SceneryFrame();
  /** Scenery features drawn in the last frame (test hook data-buildings, data-scenery). */
  drawnBuildings = 0;
  drawnTrees = 0;
  drawnJunctions = 0;
  drawnLights = 0;
  drawnSigns = 0;
  sceneryShown = false;
  /** Chalk messages drawn in the last frame (test hook data-chalk). */
  drawnChalk = 0;
  private readonly chalkTextures = new ChalkTextures();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
  }

  get viewport(): Viewport {
    return this.vp;
  }

  get roadStrip(): RoadStrip {
    return this.strip;
  }

  get sceneryFrame(): SceneryFrame {
    return this.scene;
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssW));
    const h = Math.max(1, Math.round(cssH));
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== bw) this.canvas.width = bw;
    if (this.canvas.height !== bh) this.canvas.height = bh;
    this.vp = viewportFor(w, h);
    this.skyFill = null;
    this.groundFill = null;
    this.fonts();
  }

  setPalette(p: ScenePalette, fontFamily: string): void {
    this.pal = p;
    this.family = fontFamily || this.family;
    this.skyFill = null;
    this.groundFill = null;
    const rgb = (c: string): Rgb => parseColor(c) ?? { r: 128, g: 128, b: 128, a: 1 };
    const haze = rgb(p.skyBottom);
    const level = (c: string, max = FOG_MAX): string[] => {
      const base = rgb(c);
      const out: string[] = [];
      for (let i = 0; i < FOG_LEVELS; i++) {
        const t = (i / (FOG_LEVELS - 1)) ** 1.1 * max;
        out.push(css(mix(base, haze, t)));
      }
      return out;
    };
    const surface = rgb(p.surface);
    const ink = rgb(p.ink);
    this.fog = {
      field: level(p.field),
      verge: level(p.verge),
      fieldShade: SHADES.map((sh) => level(css(mix(rgb(p.field), ink, sh * SHADE_STEP)))),
      vergeShade: SHADES.map((sh) => level(css(mix(rgb(p.verge), ink, sh * SHADE_STEP)))),
      road: level(p.road),
      edge: level(p.roadEdge),
      mark: level(p.roadMark),
      trees: level(p.treesFar),
      treesDark: level(p.trees),
      posts: level(p.roadEdge, 0.7),
      ghost: level(p.ghost, 0.6),
      ghostJersey: level(p.ghostJersey, 0.6),
      sign: level(css(mix(surface, ink, p.dark ? 0.12 : 0.02)), 0.5),
      wall: level(p.wall),
      wallSide: level(p.wallSide),
      roof: level(p.roof),
      roofSide: level(p.roofSide),
      window: level(p.window, 0.8),
      cover: {
        forest: level(p.forestFloor),
        meadow: level(p.meadow),
        farmland: level(p.farmland),
        grass: level(p.meadow),
        residential: level(p.residential),
        orchard: level(p.meadow),
      },
      water: level(p.waterSurface),
      waterLine: level(p.waterLine),
      townSign: level(p.townSign, 0.5),
      signEnd: level(p.signEnd, 0.5),
      lamp: level(p.lamp, 0.4),
      lampOff: level(p.lampOff, 0.4),
    };
    this.local = {
      tyre: p.tyre,
      frame: p.frame,
      frameFar: p.frameFar,
      jersey: p.jersey,
      jerseyShade: p.jerseyFar,
      shorts: p.shorts,
      skin: p.skin,
      helmet: p.ink,
      shoe: p.ink,
    };
    this.ghost = {
      tyre: p.ghost,
      frame: p.ghost,
      frameFar: p.ghost,
      jersey: p.ghostJersey,
      jerseyShade: p.ghost,
      shorts: p.ghost,
      skin: p.ghost,
      helmet: p.ghost,
      shoe: p.ghost,
    };
    this.fonts();
  }

  private fonts(): void {
    const s = (lo: number, hi: number, k: number): number =>
      Math.round(Math.max(lo, Math.min(hi, this.h * k)));
    this.labelFont = `650 ${s(12, 22, 0.042)}px ${this.family}`;
    this.nameFont = `600 ${s(10, 15, 0.032)}px ${this.family}`;
    this.signFont = `700 ${s(10, 17, 0.034)}px ${this.family}`;
    this.pillFont = `600 ${s(11, 17, 0.04)}px ${this.family}`;
  }

  draw(f: RoadFrame): void {
    const ctx = this.ctx;
    const p = this.pal;
    const fog = this.fog;
    if (!p || !fog || this.w <= 1) return;
    const { dpr, vp } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;

    const strip = this.strip;
    anchorCamera(vp, f.camera, f.riderX);
    strip.build(f.track, vp, f.camera);
    const hy = horizonLine(vp, f.camera);
    this.drawnBuildings = 0;
    this.drawnTrees = 0;
    this.drawnJunctions = 0;
    this.drawnLights = 0;
    this.drawnSigns = 0;
    this.sceneryShown = !!f.scenery;
    if (f.scenery) this.scene.update(f.scenery, strip, vp, f.camera, FOG_LEVELS);
    else this.scene.clear();

    this.sky(hy, p);
    this.silhouette(f.camera, hy, p);
    this.ground(hy, fog);

    this.drawnChalk = 0;
    for (let level = FOG_LEVELS - 1; level >= 0; level--) {
      this.roadLevel(f, level, hy, fog);
      if (f.chalk && f.chalk.length > 0) this.chalkLevel(f, level, p);
      this.objectsLevel(f, level, fog);
    }

    const pu = f.powerUps;
    if (pu) {
      if (pu.rumble) this.roughAhead(f, pu, p);
      if (pu.rumble) this.puddlesAhead(f, pu, p);
      if (pu.feedBags) this.feedBagsAhead(f, pu, p);
      else this.gatesAhead(f, pu, p);
      this.downhillChevrons(f, pu, p);
      if (pu.effect === 'slipstream' && pu.phase === 'active') this.slipstreamGhost(f, fog);
    }
    this.others(f, fog);
    if (pu) this.auraBehind(f, pu, p);
    this.localRider(f);
    if (pu) this.auraFront(f, pu, p);
    if (pu?.rumble) this.rumbleLocal(f, pu, p);
    this.hud(f, p);

    if (f.state === 'paused') this.pill('Paused', p, true);
    else if (f.state === 'idle') this.pill('Ready', p, false);
  }

  // ─────────── sky and ground ───────────

  private sky(hy: number, p: ScenePalette): void {
    const ctx = this.ctx;
    if (!this.skyFill || this.skyFor !== Math.round(hy)) {
      const g = ctx.createLinearGradient(0, 0, 0, Math.max(1, hy));
      g.addColorStop(0, p.skyTop);
      g.addColorStop(1, p.skyBottom);
      this.skyFill = g;
      this.skyFor = Math.round(hy);
    }
    ctx.fillStyle = this.skyFill;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  /**
   * Distant hills on the horizon as a function of view angle, so a turn of
   * the camera sweeps them across: 90° of turn moves them ~focal × π/2 px.
   */
  private silhouette(cam: Camera, hy: number, p: ScenePalette): void {
    const ctx = this.ctx;
    const { w } = this;
    const f = this.vp.focalPx;
    const step = Math.max(3, w / 180);
    const layer = (colour: string, amp: number, freq: number, seed: number, lift: number): void => {
      ctx.beginPath();
      ctx.moveTo(0, hy + 2);
      for (let x = 0; x <= w + step; x += step) {
        const ang = cam.yaw + Math.atan((x - this.vp.cx) / f);
        const u = ang * freq;
        const n = 0.65 * valueNoise(u, seed) + 0.35 * valueNoise(u * 2.9 + 7, seed + 1);
        ctx.lineTo(x, hy - f * amp * (lift + (1 - lift) * n));
      }
      ctx.lineTo(w, hy + 2);
      ctx.closePath();
      ctx.fillStyle = colour;
      ctx.fill();
    };
    layer(p.farHills, 0.085, 5, 17, 0.25);
    layer(p.nearHills, 0.045, 11, 29, 0.2);
  }

  private ground(hy: number, fog: FogColours): void {
    const ctx = this.ctx;
    const top = Math.max(0, hy);
    if (top >= this.h) return;
    if (!this.groundFill || this.groundFor !== Math.round(top)) {
      const g = ctx.createLinearGradient(0, top, 0, Math.min(this.h, top + this.h * 0.25));
      g.addColorStop(0, fog.field[FOG_LEVELS - 1]!);
      g.addColorStop(1, fog.field[0]!);
      this.groundFill = g;
      this.groundFor = Math.round(top);
    }
    ctx.fillStyle = this.groundFill;
    ctx.fillRect(0, top, this.w, this.h - top);
  }

  // ─────────── road ───────────

  /** Near end (route distance) of the visible part of segment k. */
  private nearEnd(k: number): number {
    const s = this.strip.s;
    return s[k]! - (s[k]! - s[k - 1]!) * this.strip.visibleFrom[k]!;
  }

  /** Adds the quad between lateral offsets l0 and l1 over [s0, s1] to the current path. */
  private quad(f: RoadFrame, s0: number, s1: number, l0: number, l1: number): void {
    const { vp, a, b, c, d, strip } = this;
    const cam = f.camera;
    if (
      strip.pointAt(vp, cam, s0, l0, 0, a) === 0 ||
      strip.pointAt(vp, cam, s0, l1, 0, b) === 0 ||
      strip.pointAt(vp, cam, s1, l1, 0, c) === 0 ||
      strip.pointAt(vp, cam, s1, l0, 0, d) === 0
    ) {
      return;
    }
    const ctx = this.ctx;
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
  }

  private roadLevel(f: RoadFrame, level: number, hy: number, fog: FogColours): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const { s, Z, visible } = strip;
    const n = strip.count;
    const inLevel = (k: number): boolean =>
      visible[k] === 1 && fogLevel(Z[k]! + CAMERA.backM, FOG_LEVELS) === level;
    let any = false;
    for (let k = 1; k < n; k++) if (inLevel(k)) any = true;
    if (!any) return;

    const hw = ROAD.halfWidthM;
    const vergeOut = hw + ROAD.vergeM;

    // Terrain: full-width bands where the land rises above the horizon or
    // slopes, shaded by gradient, so a hill reads as a hill. The flat land
    // below the horizon is the ground fill already.
    const ex = CAMERA.elevationExaggeration;
    const shadeOf = (k: number): number =>
      slopeShade(((strip.Y[k]! - strip.Y[k - 1]!) / ex / Math.max(1e-6, s[k]! - s[k - 1]!)) * 100);
    for (const shade of SHADES) {
      ctx.beginPath();
      let bands = false;
      for (let k = 1; k < n; k++) {
        if (!inLevel(k) || shadeOf(k) !== shade) continue;
        const yFar = strip.sy[k]!;
        if (yFar >= hy && shade === 0) continue;
        if (strip.pointAt(this.vp, f.camera, this.nearEnd(k), 0, 0, this.a) === 0) continue;
        const yNear = Math.max(this.a.y, yFar);
        const bottom = shade === 0 ? Math.min(yNear, hy + 2) : yNear;
        ctx.rect(0, yFar - 0.5, this.w, bottom - yFar + 1);
        bands = true;
      }
      if (bands) {
        ctx.fillStyle = fog.fieldShade[shade + 1]![level]!;
        ctx.fill();
      }
    }

    if (f.scenery) this.landLevel(f, level, inLevel, fog);

    // Verges, shaded like the land.
    for (const shade of SHADES) {
      ctx.beginPath();
      let any2 = false;
      for (let k = 1; k < n; k++) {
        if (!inLevel(k) || shadeOf(k) !== shade) continue;
        const s0 = this.nearEnd(k);
        this.quad(f, s0, s[k]!, -vergeOut, -hw + 0.01);
        this.quad(f, s0, s[k]!, hw - 0.01, vergeOut);
        any2 = true;
      }
      if (any2) {
        ctx.fillStyle = fog.vergeShade[shade + 1]![level]!;
        ctx.fill();
      }
    }

    if (f.scenery) this.sideRoads(f, inLevel, level, fog);

    // Asphalt.
    ctx.beginPath();
    for (let k = 1; k < n; k++) {
      if (!inLevel(k)) continue;
      this.quad(f, this.nearEnd(k), s[k]!, -hw, hw);
    }
    ctx.fillStyle = fog.road[level]!;
    ctx.fill();

    // Edge lines.
    const e0 = hw - ROAD.edgeInsetM;
    const e1 = e0 - ROAD.edgeWidthM;
    ctx.beginPath();
    for (let k = 1; k < n; k++) {
      if (!inLevel(k)) continue;
      const s0 = this.nearEnd(k);
      // Broken where a side road joins.
      this.scene.clearOfSideRoads(s0, s[k]!, -hw, 1.5, (a0, a1) => this.quad(f, a0, a1, -e0, -e1));
      this.scene.clearOfSideRoads(s0, s[k]!, hw, 1.5, (a0, a1) => this.quad(f, a0, a1, e1, e0));
    }
    ctx.fillStyle = fog.edge[level]!;
    ctx.fill();
    if (f.scenery) this.roadMarks(f, inLevel, level, fog);

    // Centre dashes, fixed to the road.
    const half = ROAD.dashWidthM / 2;
    const period = ROAD.dashPeriodM;
    ctx.beginPath();
    let dashes = false;
    for (let k = 1; k < n; k++) {
      if (!inLevel(k)) continue;
      const s0 = this.nearEnd(k);
      const s1 = s[k]!;
      for (let j = Math.floor(s0 / period); j * period < s1; j++) {
        const a0 = Math.max(s0, j * period);
        const a1 = Math.min(s1, j * period + ROAD.dashM);
        if (a1 <= a0) continue;
        this.quad(f, a0, a1, -half, half);
        dashes = true;
      }
    }
    if (dashes) {
      ctx.fillStyle = fog.mark[level]!;
      ctx.fill();
    }

    // Finish / lap line: a band of checks across the asphalt.
    if (Number.isFinite(f.finishM)) {
      const k = strip.indexAt(f.finishM);
      if (k > 0 && inLevel(k) && f.finishM >= this.nearEnd(k)) {
        const cols = 10;
        const depth = 0.9;
        for (let row = 0; row < 2; row++) {
          for (let parity = 0; parity < 2; parity++) {
            ctx.beginPath();
            for (let i = 0; i < cols; i++) {
              if ((i + row) % 2 !== parity) continue;
              const l0 = -hw + (2 * hw * i) / cols;
              this.quad(
                f,
                f.finishM + row * depth,
                f.finishM + (row + 1) * depth,
                l0,
                l0 + (2 * hw) / cols,
              );
            }
            ctx.fillStyle = parity === 0 ? fog.mark[level]! : fog.edge[level]!;
            ctx.fill();
          }
        }
      }
    }
  }

  /** Chalk messages lying on the asphalt of this fog level (by their near end). */
  private chalkLevel(f: RoadFrame, level: number, p: ScenePalette): void {
    const items = f.chalk!.filter(
      (c) => fogLevel(Math.max(CAMERA.nearM, c.aheadM + CAMERA.backM), FOG_LEVELS) === level,
    );
    if (items.length === 0) return;
    this.drawnChalk += drawChalkOnRoad(
      this.ctx,
      this.strip,
      this.vp,
      f.camera,
      this.dpr,
      items,
      this.chalkTextures,
      p.dark,
      this.family,
    );
  }

  // ─────────── roadside ───────────

  private objectsLevel(f: RoadFrame, level: number, fog: FogColours): void {
    const strip = this.strip;
    if (strip.count < 2) return;
    const d = f.camera.distanceM;
    const sMin = d + 1.5;
    const sMax = strip.s[strip.count - 1]!;
    const hw = ROAD.halfWidthM;
    const ctx = this.ctx;

    // Trees: slots every 13 m per side, about half of them used, far to near.
    const slot = 13;
    ctx.fillStyle = fog.trees[level]!;
    const last = Math.floor(sMax / slot);
    const first = Math.floor(sMin / slot);
    for (let i = last; i >= first; i--) {
      for (let side = -1; side <= 1; side += 2) {
        const seed = side < 0 ? 11 : 23;
        if (hash01(i, seed) < 0.5) continue;
        const s = i * slot + hash01(i, seed + 1) * (slot - 2);
        if (s < sMin || s > sMax) continue;
        if (f.scenery && !this.scene.missingAt(s)) {
          // With the route's own surroundings: the generic trees only in the open, fewer,
          // and clear of houses, water and woods (which bring their own trees).
          const sd = side < 0 ? -1 : 1;
          const cover = this.scene.coverAt(s, sd);
          if (cover && cover !== 'meadow' && cover !== 'farmland' && cover !== 'grass') continue;
          if (this.scene.occupiedAt(s, sd) || hash01(i, seed + 5) < 0.6) continue;
        }
        const lat = side * (hw + ROAD.vergeM + 2.5 + hash01(i, seed + 2) * 18);
        if (this.scene.onSideRoad(s, lat, 3) || this.scene.hidesSign(s, lat)) continue;
        const k = strip.pointAt(this.vp, f.camera, s, lat, 0, this.a);
        if (k === 0 || fogLevel(this.a.depth, FOG_LEVELS) !== level) continue;
        const size = 0.8 + hash01(i, seed + 3) * 0.6;
        const cypress = hash01(i, seed + 4) > 0.78;
        this.tree(k, this.a, size, cypress, cypress ? fog.treesDark[level]! : fog.trees[level]!);
      }
    }

    // Marker posts every 50 m on both sides.
    const every = 50;
    ctx.fillStyle = fog.posts[level]!;
    for (let i = Math.floor(sMax / every); i * every >= sMin; i--) {
      for (let side = -1; side <= 1; side += 2) {
        if (this.scene.onSideRoad(i * every, side * (hw + 0.55), 3)) continue;
        const k = strip.pointAt(this.vp, f.camera, i * every, side * (hw + 0.55), 0, this.a);
        if (k === 0 || fogLevel(this.a.depth, FOG_LEVELS) !== level) continue;
        const ppm = this.vp.focalPx / this.a.depth;
        const ph = 1.0 * ppm;
        const pw = Math.max(1, 0.12 * ppm);
        this.clipped(k, this.a.y, this.a.y - ph, () => {
          ctx.fillStyle = fog.posts[level]!;
          ctx.fillRect(this.a.x - pw / 2, this.a.y - ph, pw, ph);
        });
      }
    }

    // Gradient signs on the right verge.
    for (const sign of f.signs) {
      const at = this.wrapNear(f, sign.atM);
      if (at < sMin || at > Math.min(sMax, d + 420)) continue;
      const k = strip.pointAt(this.vp, f.camera, at, hw + 0.9, 0, this.a);
      if (k === 0 || fogLevel(this.a.depth, FOG_LEVELS) !== level) continue;
      this.sign(k, this.a, sign.gradePercent, fog, level);
    }

    if (f.scenery) this.sceneryObjects(f, level, fog);
  }

  // ─────────── scenery along the route (docs/routes.md) ───────────

  /** Land cover and water beside the road, as ground bands per segment of this fog level. */
  private landLevel(
    f: RoadFrame,
    level: number,
    inLevel: (k: number) => boolean,
    fog: FogColours,
  ): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const { s } = strip;
    const n = strip.count;
    const sc = this.scene;
    const band = (from: number, to: number, l0: number, l1: number): boolean => {
      let any = false;
      for (let k = 1; k < n; k++) {
        if (!inLevel(k)) continue;
        const s0 = Math.max(from, this.nearEnd(k));
        const s1 = Math.min(to, s[k]!);
        if (s1 <= s0) continue;
        this.quad(f, s0, s1, l0, l1);
        any = true;
      }
      return any;
    };
    for (const kind of [
      'residential',
      'farmland',
      'meadow',
      'grass',
      'orchard',
      'forest',
    ] as const) {
      ctx.beginPath();
      let any = false;
      for (const g of sc.ground) {
        if (g.s.kind !== kind) continue;
        const [l0, l1] = stretchBand(g.s);
        if (band(g.from, g.to, l0, l1)) any = true;
      }
      if (any) {
        ctx.fillStyle = fog.cover[kind][level]!;
        ctx.fill();
      }
    }
    if (sc.water.length === 0) return;
    ctx.beginPath();
    let any = false;
    for (const w of sc.water) {
      const [l0, l1] = stretchBand(w.s);
      if (band(w.from, w.to, l0, l1)) any = true;
    }
    if (!any) return;
    ctx.fillStyle = fog.water[level]!;
    ctx.fill();
    // The near bank: a thin brighter line where the water starts.
    ctx.beginPath();
    for (const w of sc.water) {
      const [l0, l1] = stretchBand(w.s);
      const edge = w.s.side > 0 ? l0 : l1;
      band(w.from, w.to, edge - 0.35, edge + 0.35);
    }
    ctx.fillStyle = fog.waterLine[level]!;
    ctx.fill();
  }

  private sceneryObjects(f: RoadFrame, level: number, fog: FogColours): void {
    this.forest(f, level, fog);
    for (const b of this.scene.buildings) if (b.level === level) this.building(f, b, fog);
    this.structures(f, level, fog);
    this.streetNames(f, level, fog);
    this.roadside(f, level, fog);
    this.townSigns(f, level, fog);
  }

  /** Woods: a dark canopy wall a few metres in, and a row of trees along its edge. */
  private forest(f: RoadFrame, level: number, fog: FogColours): void {
    const strip = this.strip;
    const sc = this.scene;
    const ctx = this.ctx;
    const d = f.camera.distanceM;
    const sMin = d + 1.5;
    const sMax = strip.s[strip.count - 1]!;
    const { a, b, c, d: q } = this;
    // Canopy wall, one quad per road segment of this level.
    ctx.beginPath();
    let walls = false;
    for (const g of sc.ground) {
      if (g.s.kind !== 'forest' && g.s.kind !== 'orchard') continue;
      const orchard = g.s.kind === 'orchard';
      if (orchard) continue;
      const [l0, l1] = stretchBand(g.s);
      const lat = g.s.side > 0 ? l0 + 7 : l1 - 7;
      if (Math.abs(lat) > g.s.farM) continue;
      for (let k = 1; k < strip.count; k++) {
        if (strip.visible[k] !== 1) continue;
        const s0 = Math.max(g.from, sMin, this.nearEnd(k));
        const s1 = Math.min(g.to, strip.s[k]!);
        if (s1 <= s0) continue;
        if (strip.pointAt(this.vp, f.camera, s0, lat, 0, a) === 0) continue;
        if (fogLevel(a.depth, FOG_LEVELS) !== level) continue;
        sc.clearOfSideRoads(s0, s1, lat, 3, (t0, t1) => {
          const h0 = 10 + hash01(Math.floor(t0 / 7), 91) * 6;
          const h1 = 10 + hash01(Math.floor(t1 / 7), 91) * 6;
          strip.pointAt(this.vp, f.camera, t0, lat, 0, a);
          strip.pointAt(this.vp, f.camera, t1, lat, 0, b);
          strip.pointAt(this.vp, f.camera, t1, lat, h1, c);
          strip.pointAt(this.vp, f.camera, t0, lat, h0, q);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(c.x, c.y);
          ctx.lineTo(q.x, q.y);
          ctx.closePath();
          walls = true;
        });
      }
    }
    if (walls) {
      ctx.fillStyle = fog.treesDark[level]!;
      ctx.fill();
    }
    // Edge trees: denser near, sparser far (level of detail).
    for (const g of sc.ground) {
      if (g.s.kind !== 'forest' && g.s.kind !== 'orchard') continue;
      const orchard = g.s.kind === 'orchard';
      const [l0, l1] = stretchBand(g.s);
      const inner = g.s.side > 0 ? l0 : -l1;
      const room = Math.min(7, Math.max(0, Math.abs(l1 - l0) - 1));
      const lo = Math.max(sMin, g.from);
      const hi = Math.min(sMax, g.to);
      if (hi <= lo) continue;
      const steps = SCENERY_LIMITS.treeStepM;
      for (const [fromD, toD, step] of [
        [0, 120, steps[0]],
        [120, 280, steps[1]],
        [280, Infinity, steps[2]],
      ] as const) {
        const start = Math.max(lo, d + fromD);
        const end = Math.min(hi, d + toD);
        for (let i = Math.floor(end / step); i * step >= start; i--) {
          const at = i * step + hash01(i, 61) * step * 0.6;
          if (at < start || at > end) continue;
          const lat = g.s.side * (inner + 0.8 + hash01(i, 62 + g.s.side) * room);
          if (sc.onSideRoad(at, lat, 2.5)) continue;
          const k = strip.pointAt(this.vp, f.camera, at, lat, 0, a);
          if (k === 0 || fogLevel(a.depth, FOG_LEVELS) !== level) continue;
          const size = orchard ? 0.55 : 0.9 + hash01(i, 63) * 0.7;
          const cypress = !orchard && hash01(i, 64) > 0.55;
          this.tree(k, a, size, cypress, cypress ? fog.treesDark[level]! : fog.trees[level]!);
          this.drawnTrees++;
        }
      }
    }
  }

  /** A building as a box beside the road: near wall, the wall facing the road, roof. */
  private building(f: RoadFrame, pb: PlacedBuilding, fog: FogColours): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const cam = f.camera;
    const vp = this.vp;
    const { a, b, c, d: q, e, g } = this;
    const bd = pb.b;
    const level = pb.level;
    const h = bd.heightM;
    const roof = roofOf(bd);
    const mid = (pb.li + pb.lo) / 2;
    // Near wall corners: base inner/outer, top inner/outer.
    if (strip.pointAt(vp, cam, pb.a0, pb.li, 0, a) === 0) return;
    strip.pointAt(vp, cam, pb.a0, pb.lo, 0, b);
    strip.pointAt(vp, cam, pb.a0, pb.lo, h, c);
    strip.pointAt(vp, cam, pb.a0, pb.li, h, q);
    const top = roof > 0 ? strip.pointAt(vp, cam, pb.a0, mid, h + roof, g) && g.y : q.y;
    const topY = Math.min(top, c.y, q.y);
    if (strip.hiddenAt(pb.k, a.y) && topY >= strip.clip[pb.k]!) return;
    this.drawnBuildings++;
    this.clipped(pb.k, a.y, topY, () => {
      if (pb.lod < 2) {
        // The wall facing the road (seen at an angle), and the roof slope above it.
        strip.pointAt(vp, cam, pb.a1, pb.li, 0, e);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(e.x, e.y);
        strip.pointAt(vp, cam, pb.a1, pb.li, h, e);
        ctx.lineTo(e.x, e.y);
        ctx.lineTo(q.x, q.y);
        ctx.closePath();
        ctx.fillStyle = fog.wallSide[level]!;
        ctx.fill();
        if (roof > 0) {
          ctx.beginPath();
          ctx.moveTo(q.x, q.y);
          ctx.lineTo(e.x, e.y);
          strip.pointAt(vp, cam, pb.a1, mid, h + roof, e);
          ctx.lineTo(e.x, e.y);
          ctx.lineTo(g.x, g.y);
          ctx.closePath();
          ctx.fillStyle = fog.roofSide[level]!;
          ctx.fill();
        } else {
          // A flat roof seen from below the eaves: a thin dark edge.
          strip.pointAt(vp, cam, pb.a1, pb.li, h, e);
          ctx.beginPath();
          ctx.moveTo(q.x, q.y);
          ctx.lineTo(e.x, e.y);
          ctx.lineWidth = Math.max(1, (0.25 * vp.focalPx) / pb.depth);
          ctx.strokeStyle = fog.roofSide[level]!;
          ctx.stroke();
        }
      }
      // Near wall with the gable.
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      if (roof > 0) ctx.lineTo(g.x, g.y);
      ctx.lineTo(q.x, q.y);
      ctx.closePath();
      ctx.fillStyle = pb.lod === 2 ? fog.wallSide[level]! : fog.wall[level]!;
      ctx.fill();
      if (roof > 0 && pb.lod < 2) {
        // The roof's edge over the gable.
        ctx.beginPath();
        ctx.moveTo(q.x, q.y);
        ctx.lineTo(g.x, g.y);
        ctx.lineTo(c.x, c.y);
        ctx.lineWidth = Math.max(1, (0.3 * vp.focalPx) / pb.depth);
        ctx.strokeStyle = fog.roof[level]!;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      if (pb.lod === 0) this.windows(f, pb, fog);
      if (bd.kind === 'church' && pb.lod < 2) this.tower(f, pb, fog);
    });
  }

  /** Window rows on the near wall (near buildings only). */
  private windows(f: RoadFrame, pb: PlacedBuilding, fog: FogColours): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const { e, g } = this;
    const width = Math.abs(pb.lo - pb.li);
    const floors = Math.max(1, Math.min(8, Math.floor(pb.b.heightM / 3)));
    const cols = Math.max(1, Math.min(6, Math.floor(width / 3.5)));
    ctx.beginPath();
    for (let fl = 0; fl < floors; fl++) {
      const y0 = fl * 3 + 1.1;
      const y1 = y0 + 1.2;
      for (let col = 0; col < cols; col++) {
        const t0 = (col + 0.3) / cols;
        const t1 = (col + 0.7) / cols;
        const l0 = pb.li + (pb.lo - pb.li) * t0;
        const l1 = pb.li + (pb.lo - pb.li) * t1;
        strip.pointAt(this.vp, f.camera, pb.a0, l0, y0, e);
        strip.pointAt(this.vp, f.camera, pb.a0, l1, y1, g);
        ctx.rect(Math.min(e.x, g.x), Math.min(e.y, g.y), Math.abs(g.x - e.x), Math.abs(g.y - e.y));
      }
    }
    ctx.fillStyle = fog.window[pb.level]!;
    ctx.fill();
  }

  /** A church tower at the near end: a narrow box and a pointed roof. */
  private tower(f: RoadFrame, pb: PlacedBuilding, fog: FogColours): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const { e, g } = this;
    const mid = (pb.li + pb.lo) / 2;
    const half = Math.min(3, Math.abs(pb.lo - pb.li) / 3);
    const top = pb.b.heightM * 2 + 4;
    strip.pointAt(this.vp, f.camera, pb.a0, mid - half, 0, e);
    strip.pointAt(this.vp, f.camera, pb.a0, mid + half, top, g);
    ctx.fillStyle = fog.wall[pb.level]!;
    ctx.fillRect(Math.min(e.x, g.x), g.y, Math.abs(g.x - e.x), e.y - g.y);
    const x0 = Math.min(e.x, g.x);
    const x1 = Math.max(e.x, g.x);
    strip.pointAt(this.vp, f.camera, pb.a0, mid, top + half * 3, e);
    ctx.beginPath();
    ctx.moveTo(x0, g.y);
    ctx.lineTo(e.x, e.y);
    ctx.lineTo(x1, g.y);
    ctx.closePath();
    ctx.fillStyle = fog.roofSide[pb.level]!;
    ctx.fill();
  }

  /** Bridge railings on both sides of the road; a portal where a tunnel begins. */
  private structures(f: RoadFrame, level: number, fog: FogColours): void {
    const sc = f.scenery;
    if (!sc || sc.structures.length === 0) return;
    const ctx = this.ctx;
    const strip = this.strip;
    const d = f.camera.distanceM;
    const sMax = strip.s[strip.count - 1]!;
    const hw = ROAD.halfWidthM;
    const { a, b } = this;
    for (const st of sc.structures) {
      const from = this.wrapNear(f, st.fromM);
      const to = from + (st.toM - st.fromM);
      if (to < d || from > sMax) continue;
      if (st.kind === 'bridge') {
        for (const side of [-1, 1]) {
          const lat = side * (hw + 0.45);
          ctx.beginPath();
          let pen = false;
          for (let s = Math.max(d + 1, from); s <= Math.min(to, sMax); s += 2.5) {
            const k = strip.pointAt(this.vp, f.camera, s, lat, 0, a);
            if (k === 0 || fogLevel(a.depth, FOG_LEVELS) !== level || strip.hiddenAt(k, a.y)) {
              pen = false;
              continue;
            }
            strip.pointAt(this.vp, f.camera, s, lat, 1.1, b);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            if (pen) ctx.moveTo(b.x, b.y);
            pen = true;
          }
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = fog.posts[level]!;
          ctx.stroke();
          // The top rail.
          ctx.beginPath();
          let first = true;
          for (let s = Math.max(d + 1, from); s <= Math.min(to, sMax) + 0.01; s += 2.5) {
            const k = strip.pointAt(this.vp, f.camera, s, lat, 1.1, b);
            if (k === 0 || fogLevel(b.depth, FOG_LEVELS) !== level) {
              first = true;
              continue;
            }
            if (first) ctx.moveTo(b.x, b.y);
            else ctx.lineTo(b.x, b.y);
            first = false;
          }
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else if (from > d + 2) {
        const k = strip.pointAt(this.vp, f.camera, from, -hw - 5, 0, a);
        if (k === 0 || fogLevel(a.depth, FOG_LEVELS) !== level) continue;
        strip.pointAt(this.vp, f.camera, from, hw + 5, 9, b);
        const ppm = this.vp.focalPx / a.depth;
        const cx = (a.x + b.x) / 2;
        const rw = (hw + 0.6) * ppm;
        const rh = 5.4 * ppm;
        this.clipped(k, a.y, b.y, () => {
          ctx.beginPath();
          ctx.rect(Math.min(a.x, b.x), b.y, Math.abs(b.x - a.x), a.y - b.y);
          ctx.moveTo(cx + rw, a.y);
          ctx.lineTo(cx + rw, a.y - rh + rw * 0.6);
          ctx.ellipse(cx, a.y - rh + rw * 0.6, rw, rw * 0.6, 0, 0, Math.PI, true);
          ctx.lineTo(cx - rw, a.y);
          ctx.closePath();
          ctx.fillStyle = fog.wallSide[level]!;
          ctx.fill('evenodd');
        });
      }
    }
  }

  /** Town signs on the right verge: the name on entry, struck through on the way out. */
  private townSigns(f: RoadFrame, level: number, fog: FogColours): void {
    for (const { p: pl, at } of this.scene.places) {
      if (at < f.camera.distanceM + 1.5) continue;
      const k = this.strip.pointAt(this.vp, f.camera, at, ROAD.halfWidthM + 1.1, 0, this.a);
      if (k === 0 || fogLevel(this.a.depth, FOG_LEVELS) !== level) continue;
      this.townSign(k, this.a, pl.name, pl.exit === true, fog, level);
      this.drawnSigns++;
    }
  }

  private townSign(
    k: number,
    at: ScreenPoint,
    name: string,
    exit: boolean,
    fog: FogColours,
    level: number,
  ): void {
    const ctx = this.ctx;
    const p = this.pal!;
    const ppm = this.vp.focalPx / at.depth;
    const postH = 1.7 * ppm;
    const scale = Math.max(0.4, Math.min(1.4, ppm / 28));
    ctx.font = this.signFont;
    const tw = ctx.measureText(name).width;
    const fs = Number.parseFloat(this.signFont.split(' ')[1] ?? '13');
    const pw = (tw + fs * 1.4) * scale;
    const ph = fs * 2 * scale;
    const top = at.y - postH - ph;
    this.clipped(k, at.y, top, () => {
      const postW = Math.max(1, 0.08 * ppm);
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - pw * 0.3 - postW / 2, at.y - postH, postW, postH);
      ctx.fillRect(at.x + pw * 0.3 - postW / 2, at.y - postH, postW, postH);
      const ink = level > 2 ? fog.edge[level]! : exit ? p.ink : p.townSignInk;
      ctx.fillStyle = exit ? fog.signEnd[level]! : fog.townSign[level]!;
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(1, 1.6 * scale);
      ctx.beginPath();
      ctx.roundRect(at.x - pw / 2, top, pw, ph, ph * 0.12);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.translate(at.x, top + ph / 2);
      ctx.scale(scale, scale);
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, 0, 1);
      ctx.restore();
      if (exit) {
        const m = ph * 0.16;
        ctx.beginPath();
        ctx.moveTo(at.x - pw / 2 + m, top + ph - m);
        ctx.lineTo(at.x + pw / 2 - m, top + m);
        ctx.lineWidth = Math.max(1.5, 3 * scale);
        ctx.strokeStyle = level <= 2 ? p.lampRed : ink;
        ctx.stroke();
      }
    });
  }

  /**
   * A polygon given as pairs (route distance, lateral), cut at the road segments of this fog
   * level so that it bends, fogs and hides behind crests with the road; added to the path.
   */
  private onRoad(f: RoadFrame, inLevel: (k: number) => boolean, poly: readonly number[]): void {
    const { strip, a, ctx, vp } = this;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      lo = Math.min(lo, poly[i]!);
      hi = Math.max(hi, poly[i]!);
    }
    if (hi <= strip.s[0]!) return;
    for (let k = Math.max(1, strip.indexAt(lo)); k < strip.count && strip.s[k - 1]! < hi; k++) {
      if (!inLevel(k)) continue;
      const part = cutAlong(poly, this.nearEnd(k), strip.s[k]!);
      if (part.length < 6) continue;
      for (let i = 0; i < part.length; i += 2) {
        if (strip.pointAt(vp, f.camera, part[i]!, part[i + 1]!, 0, a) === 0) break;
        if (i === 0) ctx.moveTo(a.x, a.y);
        else ctx.lineTo(a.x, a.y);
      }
      ctx.closePath();
    }
  }

  /** Between two distances from the centre and two offsets along the road, askew like the arm. */
  private armPart(
    f: RoadFrame,
    inLevel: (k: number) => boolean,
    m: PlacedArm,
    near: number,
    far: number,
    d0: number,
    d1: number,
  ): void {
    const s = (away: number, off: number): number => m.atM + m.slope * away + off;
    const l0 = m.side * near;
    const l1 = m.side * far;
    this.onRoad(f, inLevel, [
      ...[s(near, d0), l0, s(near, d1), l0],
      ...[s(far, d1), l1, s(far, d0), l1],
    ]);
  }

  /** Side roads: asphalt with rounded-off corners, their own lines, a give-way line. */
  private sideRoads(
    f: RoadFrame,
    inLevel: (k: number) => boolean,
    level: number,
    fog: FogColours,
  ): void {
    const arms = this.scene.arms;
    if (arms.length === 0) return;
    const ctx = this.ctx;
    const hw = ROAD.halfWidthM;
    const d = f.camera.distanceM;
    ctx.beginPath();
    for (const m of arms) {
      this.armPart(f, inLevel, m, hw - 0.5, m.reachM, -m.halfM, m.halfM);
      for (const [reach, wide] of [
        [4.5, 1.2],
        [2, 3],
      ] as const) {
        const s0 = m.atM + m.slope * hw;
        const s1 = m.atM + m.slope * (hw + reach);
        this.onRoad(f, inLevel, [
          ...[s0 - m.halfM - wide, m.side * (hw - 0.5), s0 + m.halfM + wide, m.side * (hw - 0.5)],
          ...[s1 + m.halfM, m.side * (hw + reach), s1 - m.halfM, m.side * (hw + reach)],
        ]);
      }
    }
    ctx.fillStyle = fog.road[level]!;
    ctx.fill();
    // Its edges, or its asphalt would be lost in the verge.
    ctx.beginPath();
    for (const m of arms) {
      const out = hw + 4.5;
      for (const side of [-1, 1]) {
        const e = side * m.halfM;
        this.armPart(
          f,
          inLevel,
          m,
          out,
          m.reachM,
          Math.min(e, e - side * 0.3),
          Math.max(e, e - side * 0.3),
        );
        const mouth = m.atM + m.slope * hw + side * (m.halfM + 2.2);
        const s1 = m.atM + m.slope * out + e;
        this.onRoad(f, inLevel, [
          ...[mouth, m.side * hw, mouth - side * 0.4, m.side * hw],
          ...[s1 - side * 0.3, m.side * out, s1, m.side * out],
        ]);
      }
    }
    ctx.fillStyle = fog.edge[level]!;
    ctx.fill();
    // Lines only where they can be told apart.
    ctx.beginPath();
    let any = false;
    for (const m of arms) {
      if (m.atM > d + 120) continue;
      any = true;
      for (let u = hw + 4; m.major && u + 3 < Math.min(m.reachM, 45); u += 7)
        this.armPart(f, inLevel, m, u, u + 3, -0.08, 0.08);
      // Give way: short thick dashes across the lane that comes towards the ridden road.
      const lane = m.side; // drivers keep right there too
      for (let v = 0.4; v + 0.5 < m.halfM; v += 0.95) {
        const v0 = lane * v;
        const v1 = lane * (v + 0.5);
        this.armPart(f, inLevel, m, hw + 1, hw + 1.45, Math.min(v0, v1), Math.max(v0, v1));
      }
    }
    if (any) {
      ctx.fillStyle = fog.mark[level]!;
      ctx.fill();
    }
  }

  /** On the ridden road: stop lines, zebra crossings, rails, a broken edge at side roads. */
  private roadMarks(
    f: RoadFrame,
    inLevel: (k: number) => boolean,
    level: number,
    fog: FogColours,
  ): void {
    const ctx = this.ctx;
    const sc = this.scene;
    const hw = ROAD.halfWidthM;
    const box = (s0: number, s1: number, l0: number, l1: number): void =>
      this.onRoad(f, inLevel, [s0, l0, s1, l0, s1, l1, s0, l1]);
    if (sc.arms.length > 0) {
      const e = hw - ROAD.edgeInsetM;
      ctx.beginPath();
      for (const m of sc.arms) {
        const c = m.atM + m.slope * hw;
        for (let s = c - m.halfM; s < c + m.halfM - 0.4; s += 1.5)
          box(s, s + 0.75, m.side * (e - ROAD.edgeWidthM), m.side * e);
      }
      ctx.fillStyle = fog.edge[level]!;
      ctx.fill();
    }
    if (sc.features.length === 0) return;
    // Rails lie on a dark bed that goes on beside the road.
    ctx.beginPath();
    for (const { p, at } of sc.features)
      if (p.kind === 'level_crossing') {
        box(at - 1.7, at + 1.7, hw, 60);
        box(at - 1.7, at + 1.7, -60, -hw);
      }
    ctx.fillStyle = fog.trees[level]!;
    ctx.fill();
    ctx.beginPath();
    for (const { p, at } of sc.features) {
      if (p.kind === 'signals') box(at - 0.25, at + 0.25, 0.15, hw - ROAD.edgeInsetM);
      else if (p.kind === 'crossing')
        for (let l = -hw + 0.35; l + 0.5 < hw; l += 1) box(at - 1.5, at + 1.5, l, l + 0.5);
    }
    ctx.fillStyle = fog.mark[level]!;
    ctx.fill();
    ctx.beginPath();
    for (const { p, at } of sc.features)
      if (p.kind === 'level_crossing')
        for (const r of [-0.75, 0.6]) box(at + r, at + r + 0.15, -60, 60);
    ctx.fillStyle = fog.lamp[level]!;
    ctx.fill();
  }

  /** The name of a side road on a small plate at its corner; only near, only a few. */
  private streetNames(f: RoadFrame, level: number, fog: FogColours): void {
    const d = f.camera.distanceM;
    let shown = 0;
    for (const { p: j, at } of this.scene.junctions) {
      if (at < d - 5 || at > d + 170) continue;
      const arms = this.scene.arms.filter((m) => m.atM === at);
      const arm = arms.find((m) => m.side > 0) ?? arms[0];
      if (!arm) continue;
      if (++shown > 3) return;
      // Further out where a traffic light stands in front of it.
      const lit = this.scene.features.some(
        (x) => x.p.kind === 'signals' && Math.abs(x.at - at) < 20,
      );
      const away = ROAD.halfWidthM + (lit && arm.side > 0 ? 5.5 : 2.2);
      const s = at + arm.slope * away + arm.halfM + 1.2;
      const lat = arm.side * away;
      if (s < d + 3) continue;
      const k = this.strip.pointAt(this.vp, f.camera, s, lat, 0, this.a);
      if (k === 0 || fogLevel(this.a.depth, FOG_LEVELS) !== level) continue;
      this.drawnJunctions++;
      if (j.name) this.namePlate(k, this.a, j.name, fog, level);
    }
  }

  private namePlate(k: number, at: ScreenPoint, name: string, fog: FogColours, lv: number): void {
    const ctx = this.ctx;
    const ppm = this.vp.focalPx / at.depth;
    const scale = Math.max(0.5, Math.min(1.1, ppm / 34));
    ctx.font = this.nameFont;
    const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
    const pw = (ctx.measureText(name).width + fs) * scale;
    const ph = fs * 1.5 * scale;
    const postH = 2.3 * ppm;
    const top = at.y - postH;
    this.clipped(k, at.y, top, () => {
      const postW = Math.max(1, 0.07 * ppm);
      ctx.fillStyle = fog.posts[lv]!;
      ctx.fillRect(at.x - postW / 2, top, postW, postH);
      ctx.fillStyle = fog.sign[lv]!;
      ctx.strokeStyle = fog.edge[lv]!;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(at.x - pw / 2, top, pw, ph, 1.5);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.translate(at.x, top + ph / 2);
      ctx.scale(scale, scale);
      ctx.fillStyle = lv <= 2 ? this.pal!.ink2 : fog.edge[lv]!;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, 0, 0.5);
      ctx.restore();
    });
  }

  /** Traffic lights, and the signs for a level crossing and a roundabout, on the right verge. */
  private roadside(f: RoadFrame, level: number, fog: FogColours): void {
    const { strip, a } = this;
    const list = this.scene.features;
    // Far to near.
    for (let i = list.length - 1; i >= 0; i--) {
      const { p, at } = list[i]!;
      if (p.kind === 'crossing' || at < f.camera.distanceM + 1.5) continue;
      const k = strip.pointAt(this.vp, f.camera, at, ROAD.halfWidthM + 0.8, 0, a);
      if (k === 0 || fogLevel(a.depth, FOG_LEVELS) !== level) continue;
      if (p.kind === 'signals') {
        this.trafficLight(k, a, f.lights?.get(at) ?? 'green', fog, level);
        this.drawnLights++;
      } else this.warning(k, a, p.kind, fog, level);
    }
  }

  private trafficLight(
    k: number,
    at: ScreenPoint,
    phase: LightPhase,
    fog: FogColours,
    level: number,
  ): void {
    const ctx = this.ctx;
    const p = this.pal!;
    const ppm = this.vp.focalPx / at.depth;
    // A little larger than life, and never too small to tell red from green.
    const r = Math.max(2.2, 0.17 * ppm);
    const hw = r * 1.55;
    const hh = r * 7.4;
    const foot = Math.max(2.1 * ppm, r * 3);
    const top = at.y - foot - hh;
    this.clipped(k, at.y, top - r * 2, () => {
      const postW = Math.max(1, 0.12 * ppm);
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - postW / 2, at.y - foot, postW, foot);
      ctx.fillStyle = fog.lamp[level]!;
      ctx.beginPath();
      ctx.roundRect(at.x - hw, top, hw * 2, hh, r * 0.7);
      ctx.fill();
      const lamps: [string, boolean][] = [
        [p.lampRed, phase === 'red' || phase === 'red-amber'],
        [p.lampAmber, phase === 'amber' || phase === 'red-amber'],
        [p.lampGreen, phase === 'green'],
      ];
      lamps.forEach(([colour, on], i) => {
        const y = top + r * (1.35 + i * 2.35);
        if (on) {
          ctx.globalAlpha = 0.22;
          ctx.fillStyle = colour;
          ctx.beginPath();
          ctx.arc(at.x, y, r * 2.1, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = on ? colour : fog.lampOff[level]!;
        ctx.beginPath();
        ctx.arc(at.x, y, r, 0, TAU);
        ctx.fill();
      });
    });
  }

  /** A crossed-boards sign for rails, a round one with a ring for a roundabout. */
  private warning(
    k: number,
    at: ScreenPoint,
    kind: 'level_crossing' | 'roundabout',
    fog: FogColours,
    level: number,
  ): void {
    const ctx = this.ctx;
    const ppm = this.vp.focalPx / at.depth;
    const r = Math.max(3.5, 0.48 * ppm);
    const cy = at.y - Math.max(2 * ppm, r * 2);
    this.clipped(k, at.y, cy - r, () => {
      const postW = Math.max(1, 0.09 * ppm);
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - postW / 2, cy, postW, at.y - cy);
      ctx.lineCap = 'butt';
      if (kind === 'roundabout') {
        ctx.beginPath();
        ctx.arc(at.x, cy, r, 0, TAU);
        ctx.fillStyle = fog.lamp[level]!;
        ctx.fill();
        ctx.strokeStyle = fog.sign[level]!;
        ctx.lineWidth = Math.max(1, r * 0.2);
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(at.x, cy, r * 0.55, i * (TAU / 3), i * (TAU / 3) + TAU / 4.4);
          ctx.stroke();
        }
        return;
      }
      for (const [width, colour] of [
        [r * 0.62, fog.edge[level]!],
        [r * 0.44, fog.sign[level]!],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(at.x - r, cy - r * 0.62);
        ctx.lineTo(at.x + r, cy + r * 0.62);
        ctx.moveTo(at.x - r, cy + r * 0.62);
        ctx.lineTo(at.x + r, cy - r * 0.62);
        ctx.lineWidth = width;
        ctx.strokeStyle = colour;
        ctx.stroke();
      }
    });
  }

  /** A route distance moved into the lap the rider is on (for loops). */
  private wrapNear(f: RoadFrame, atM: number): number {
    const total = (f.track.count - 1) * f.track.stepM;
    if (!f.track.loop || total <= 0) return atM;
    const d = f.camera.distanceM;
    let v = atM + Math.floor(d / total) * total;
    if (v < d) v += total;
    return v;
  }

  /** Runs `draw` clipped to above the crest line when the object's base is hidden. */
  private clipped(k: number, baseY: number, topY: number, draw: () => void): void {
    const strip = this.strip;
    if (!strip.hiddenAt(k, baseY)) {
      draw();
      return;
    }
    const clipY = strip.clip[k]!;
    if (topY >= clipY) return; // entirely behind the crest
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.w, clipY);
    ctx.clip();
    draw();
    ctx.restore();
  }

  private tree(k: number, at: ScreenPoint, size: number, cypress: boolean, colour: string): void {
    const ctx = this.ctx;
    const ppm = this.vp.focalPx / at.depth;
    const x = at.x;
    const y = at.y;
    const height = (cypress ? 9 : 7) * size * ppm;
    if (height < 1.5) return;
    this.clipped(k, y, y - height, () => {
      ctx.fillStyle = colour;
      ctx.beginPath();
      if (cypress) {
        const half = 1.1 * size * ppm;
        ctx.moveTo(x, y - height);
        ctx.bezierCurveTo(x + half * 1.2, y - height * 0.62, x + half, y - height * 0.1, x, y);
        ctx.bezierCurveTo(
          x - half,
          y - height * 0.1,
          x - half * 1.2,
          y - height * 0.62,
          x,
          y - height,
        );
      } else {
        const cr = 2.2 * size * ppm;
        const cy = y - height + cr;
        const tw = Math.max(1, 0.35 * size * ppm);
        ctx.rect(x - tw / 2, cy, tw, y - cy);
        ctx.moveTo(x + cr, cy);
        ctx.arc(x, cy, cr, 0, TAU);
        ctx.moveTo(x - cr * 0.45 + cr * 0.75, cy + cr * 0.45);
        ctx.arc(x - cr * 0.45, cy + cr * 0.45, cr * 0.75, 0, TAU);
      }
      ctx.fill();
    });
  }

  /** A roadside plate on a post: "+8 %", readable before it gets close. */
  private sign(k: number, at: ScreenPoint, grade: number, fog: FogColours, level: number): void {
    const ctx = this.ctx;
    const p = this.pal!;
    const ppm = this.vp.focalPx / at.depth;
    const postH = 1.6 * ppm;
    const text = gradeWord(grade);
    // The plate grows with nearness but never below a readable size.
    const scale = Math.max(0.45, Math.min(1.3, ppm / 30));
    ctx.font = this.signFont;
    const tw = ctx.measureText(text).width;
    const fs = Number.parseFloat(this.signFont.split(' ')[1] ?? '13');
    const pw = (tw + fs * 0.9) * scale;
    const ph = fs * 1.5 * scale;
    const top = at.y - postH - ph;
    this.clipped(k, at.y, top, () => {
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(
        at.x - Math.max(1, 0.08 * ppm) / 2,
        at.y - postH,
        Math.max(1, 0.08 * ppm),
        postH,
      );
      ctx.fillStyle = fog.sign[level]!;
      ctx.strokeStyle = fog.edge[level]!;
      ctx.lineWidth = Math.max(1, 1.5 * scale);
      ctx.beginPath();
      ctx.roundRect(at.x - pw / 2, top, pw, ph, ph * 0.22);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.translate(at.x, top + ph / 2);
      ctx.scale(scale, scale);
      ctx.fillStyle = level <= 2 ? p.ink : fog.edge[level]!;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 0, 1);
      ctx.restore();
    });
  }

  // ─────────── riders ───────────

  private others(f: RoadFrame, fog: FogColours): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const d = f.camera.distanceM;
    const p = this.pal!;
    // Farthest first.
    for (let i = f.others.length - 1; i >= 0; i--) {
      const o = f.others[i]!;
      if (!(o.gapM > 1.5) || o.gapM > 420) continue;
      const k = strip.pointAt(this.vp, f.camera, d + o.gapM, otherLateralM(o.id), 0, this.a);
      if (k === 0) continue;
      const ppm = this.vp.focalPx / this.a.depth;
      const level = fogLevel(this.a.depth, FOG_LEVELS);
      const headY = this.a.y - 1.62 * ppm;
      if (strip.hiddenAt(k, headY)) continue;
      const colours: RiderColours = {
        ...this.ghost!,
        tyre: fog.ghost[level]!,
        frame: fog.ghost[level]!,
        frameFar: fog.ghost[level]!,
        shorts: fog.ghost[level]!,
        skin: fog.ghost[level]!,
        helmet: fog.ghost[level]!,
        shoe: fog.ghost[level]!,
        jersey: fog.ghostJersey[level]!,
        jerseyShade: fog.ghost[level]!,
      };
      if (o.ghost) {
        colours.jersey = p.accent;
        colours.jerseyShade = p.accent;
      }
      ctx.globalAlpha = o.ghost ? GHOST_ALPHA : o.stale ? 0.45 : 1;
      this.clipped(k, this.a.y, headY, () => {
        this.riderFromBehind(this.a.x, this.a.y, ppm, 0, o.crank, 0, 0, colours, false);
      });
      ctx.globalAlpha = 1;
      if (o.fx) {
        drawRiderFx(
          ctx,
          p,
          o.fx,
          this.a.x,
          this.a.y - 0.9 * ppm,
          ppm * 0.8,
          f.powerUps?.timeS ?? 0,
          f.reducedMotion,
        );
      }
      const label = o.ghost
        ? `${o.name} · ${Math.round(o.gapM)} m`
        : o.gapM >= 100
          ? `${o.name} · ${f.hideGaps ? '?' : `${Math.round(o.gapM)} m`}`
          : o.name;
      this.labels.push({ x: this.a.x, y: headY - 4, text: label, stale: o.stale });
    }
    // Names above the heads, nearest first; a name that would overlap a nearer one is left out.
    ctx.font = this.nameFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
    const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
    for (let i = this.labels.length - 1; i >= 0; i--) {
      const l = this.labels[i]!;
      const tw = ctx.measureText(l.text).width;
      const box = { x0: l.x - tw / 2 - 3, x1: l.x + tw / 2 + 3, y0: l.y - fs - 2, y1: l.y + 2 };
      if (placed.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1))
        continue;
      placed.push(box);
      ctx.strokeStyle = p.surface;
      ctx.strokeText(l.text, l.x, l.y);
      ctx.fillStyle = l.stale ? p.ink3 : p.ink2;
      ctx.fillText(l.text, l.x, l.y);
    }
    this.labels.length = 0;
  }

  private localRider(f: RoadFrame): void {
    const k = this.strip.pointAt(this.vp, f.camera, f.camera.distanceM, f.riderX, 0, this.a);
    if (k === 0) return;
    const ppm = this.vp.focalPx / this.a.depth;
    // Shadow: a soft ellipse on the road, shifted towards the lean.
    const ctx = this.ctx;
    ctx.fillStyle = this.pal!.shadow;
    ctx.beginPath();
    ctx.ellipse(
      this.a.x + f.lean * ppm * 0.5,
      this.a.y + 0.02 * ppm,
      0.38 * ppm,
      0.07 * ppm,
      0,
      0,
      TAU,
    );
    ctx.fill();
    const c = f.powerUps?.rumble;
    const damage: Damage | null =
      c && (c.hit === 'tacks' || c.hit === 'chain')
        ? {
            flat: c.hit === 'tacks',
            chain: c.hit === 'chain',
            timeS: f.powerUps!.timeS,
            reduced: f.reducedMotion,
          }
        : null;
    // Chain off: the legs spin freely.
    const crank = damage?.chain && !f.reducedMotion ? f.crank + damage.timeS * 11 : f.crank;
    this.riderFromBehind(
      this.a.x,
      this.a.y,
      ppm,
      f.lean,
      crank,
      f.standing,
      f.tuck,
      this.local!,
      true,
      damage,
    );
  }

  /**
   * Bike and rider seen from behind, in metres (x right, y up) at contact
   * point (x, y), `ppm` pixels per metre, leaning by `lean` (+ = right).
   * Heights come from the side-view pose, so the legs pedal at cadence and
   * the rider rises out of the saddle exactly as in the side-on scene.
   */
  private riderFromBehind(
    x: number,
    y: number,
    ppm: number,
    lean: number,
    crank: number,
    standing: number,
    tuck: number,
    c: RiderColours,
    detailed: boolean,
    damage: Damage | null = null,
  ): void {
    const ctx = this.ctx;
    const pose = this.pose;
    computePose(pose, crank, standing, tuck, 0);
    const k = ppm * this.dpr;
    // Out of the saddle the bike rocks under the rider, twice per revolution.
    const rock = standing * 0.09 * Math.sin(crank);
    // A flat rear tyre: the bike sits lower and wobbles from side to side.
    const wobble = damage?.flat && !damage.reduced ? Math.sin(damage.timeS * 7.5) * 0.035 : 0;
    ctx.setTransform(k, 0, 0, -k, x * this.dpr, y * this.dpr);
    if (damage?.flat) ctx.translate(0, -0.025);
    ctx.rotate(-(lean + rock + wobble));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const r = 0.336;
    const hipY = pose.hip.y;
    const shoulderY = pose.shoulder.y;
    const headY = pose.head.y;
    const handY = pose.hand.y;
    // The body counter-rocks a little, so the bike moves more than the rider.
    const bodyShift = -rock * 0.5;

    // Front wheel peeking out above the rear one (it is further away, so higher).
    ctx.fillStyle = c.frameFar;
    ctx.beginPath();
    ctx.ellipse(0, r + 0.1, 0.022, r * 0.92, 0, 0, TAU);
    ctx.fill();

    // Handlebar, hands on the hoods.
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = 0.028;
    ctx.beginPath();
    ctx.moveTo(-0.2, handY + 0.06);
    ctx.lineTo(0.2, handY + 0.06);
    ctx.stroke();

    ctx.save();
    ctx.translate(bodyShift, 0);
    // Arms: shoulder → elbow (out a little) → hand.
    for (const side of [-1, 1]) {
      this.capsule(
        side * 0.17,
        shoulderY - 0.04,
        side * 0.235,
        (shoulderY + handY) / 2 - 0.02,
        0.05,
        0.043,
        c.jerseyShade,
      );
      this.capsule(
        side * 0.235,
        (shoulderY + handY) / 2 - 0.02,
        side * 0.2,
        handY + 0.06,
        0.04,
        0.034,
        c.skin,
      );
      ctx.fillStyle = c.shoe;
      ctx.beginPath();
      ctx.arc(side * 0.2, handY + 0.06, 0.035, 0, TAU);
      ctx.fill();
    }

    // Legs: the near pedal (index 0) is the right foot.
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 1 : -1;
      const knee = pose.knee[i]!;
      const ankle = pose.ankle[i]!;
      const pedal = pose.pedal[i]!;
      const kx = side * 0.125;
      const ax = side * 0.115;
      this.capsule(side * 0.09, hipY - 0.02, kx, knee.y, 0.08, 0.055, c.shorts);
      this.capsule(kx, knee.y, ax, ankle.y, 0.055, 0.035, c.skin);
      // Shoe seen from behind: a small rounded heel.
      ctx.fillStyle = c.shoe;
      ctx.beginPath();
      ctx.ellipse(ax, Math.min(ankle.y, pedal.y + 0.02), 0.045, 0.04, 0, 0, TAU);
      ctx.fill();
    }

    // Shorts over the saddle, then the back.
    ctx.fillStyle = c.shorts;
    ctx.beginPath();
    ctx.ellipse(0, hipY, 0.16, 0.085, 0, 0, TAU);
    ctx.fill();
    const waistW = 0.15;
    const shoulderW = 0.2;
    ctx.fillStyle = c.jersey;
    ctx.beginPath();
    ctx.moveTo(-waistW, hipY + 0.02);
    ctx.bezierCurveTo(
      -waistW - 0.02,
      (hipY + shoulderY) / 2,
      -shoulderW - 0.02,
      shoulderY - 0.08,
      -shoulderW + 0.02,
      shoulderY + 0.02,
    );
    ctx.quadraticCurveTo(0, shoulderY + 0.1, shoulderW - 0.02, shoulderY + 0.02);
    ctx.bezierCurveTo(
      shoulderW + 0.02,
      shoulderY - 0.08,
      waistW + 0.02,
      (hipY + shoulderY) / 2,
      waistW,
      hipY + 0.02,
    );
    ctx.quadraticCurveTo(0, hipY - 0.03, -waistW, hipY + 0.02);
    ctx.closePath();
    ctx.fill();
    if (detailed) {
      // Jersey pockets: one quiet line across the lower back.
      ctx.strokeStyle = c.jerseyShade;
      ctx.lineWidth = 0.012;
      ctx.beginPath();
      ctx.moveTo(-waistW + 0.02, hipY + 0.11);
      ctx.quadraticCurveTo(0, hipY + 0.085, waistW - 0.02, hipY + 0.11);
      ctx.stroke();
    }

    // Helmet: the back of the shell above the shoulders.
    const hy = Math.max(headY, shoulderY + 0.06);
    ctx.fillStyle = c.skin;
    ctx.beginPath();
    ctx.ellipse(0, hy - 0.05, 0.065, 0.06, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = c.helmet;
    ctx.beginPath();
    ctx.ellipse(0, hy + 0.02, 0.115, 0.095, 0, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Rear wheel, edge-on, nearest to the camera: drawn last (flat: bulging at the road).
    ctx.fillStyle = c.tyre;
    ctx.beginPath();
    ctx.ellipse(0, r, 0.03, r, 0, 0, TAU);
    ctx.fill();
    if (damage?.flat) {
      ctx.beginPath();
      ctx.ellipse(0, 0.05, 0.095, 0.06, 0, 0, TAU);
      ctx.fill();
    }
    if (damage?.chain) {
      // The chain off the chainring, hanging loose on the right and flapping.
      const flap = damage.reduced ? 0.3 : Math.sin(damage.timeS * 6.5);
      ctx.strokeStyle = c.frameFar;
      ctx.lineWidth = 0.014;
      ctx.beginPath();
      ctx.moveTo(0.06, r - 0.1);
      ctx.quadraticCurveTo(0.12 + flap * 0.05, 0.1, 0.07 + flap * 0.03, 0.04);
      ctx.stroke();
    }
    // Seat stays and the saddle's tail.
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(-0.065, r);
    ctx.lineTo(-0.02, hipY - 0.17);
    ctx.moveTo(0.065, r);
    ctx.lineTo(0.02, hipY - 0.17);
    ctx.stroke();
    if (detailed) {
      // Cassette and derailleur on the right.
      ctx.fillStyle = c.frameFar;
      ctx.beginPath();
      ctx.roundRect(0.035, r - 0.13, 0.035, 0.17, 0.012);
      ctx.fill();
      // A small rear light.
      ctx.fillStyle = this.pal!.dark ? '#ff6159' : '#cc2b22';
      ctx.beginPath();
      ctx.roundRect(-0.02, hipY - 0.2, 0.04, 0.05, 0.01);
      ctx.fill();
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private capsule(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number,
    colour: string,
  ): void {
    const ctx = this.ctx;
    const ang = Math.atan2(y1 - y0, x1 - x0);
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(x0, y0, r0, ang + Math.PI / 2, ang + (3 * Math.PI) / 2);
    ctx.arc(x1, y1, r1, ang - Math.PI / 2, ang + Math.PI / 2);
    ctx.closePath();
    ctx.fill();
  }

  // ─────────── power-ups ───────────

  /**
   * Pick-up gates: a slim arch over the rider's lane (centre line to the edge) with a soft
   * glow under it and a lit band across the asphalt, far to near, fading with distance.
   */
  private gatesAhead(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const d = f.camera.distanceM;
    const hw = ROAD.halfWidthM;
    const inner = 0.2;
    const outer = hw - 0.15;
    for (let i = pu.gates.length - 1; i >= 0; i--) {
      const g = pu.gates[i]!;
      if (g < 0.5 || g > GATE_DRAW_M) continue;
      const s = d + g;
      const kL = strip.pointAt(this.vp, f.camera, s, inner, 0, this.a);
      const kR = strip.pointAt(this.vp, f.camera, s, outer, 0, this.b);
      if (kL === 0 || kR === 0) continue;
      const ppm = this.vp.focalPx / this.a.depth;
      const hgt = 3.1 * ppm;
      if (hgt < 2) continue;
      const fade = Math.max(0.25, 1 - this.a.depth / (GATE_DRAW_M * 1.1));
      const alpha = (pu.holding ? 0.45 : 1) * fade;
      // quad() below reuses the scratch points: keep these.
      const ax = this.a.x;
      const bx = this.b.x;
      const ay = this.a.y;
      const by = this.b.y;
      const top = Math.min(ay, by) - hgt;
      this.clipped(kL, ay, top, () => {
        ctx.save();
        ctx.globalAlpha = alpha;
        // Band across the lane.
        ctx.beginPath();
        this.quad(f, s - 0.35, s + 0.35, inner, outer);
        ctx.fillStyle = p.boostGlow;
        ctx.fill();
        // Glow under the arch.
        const mx = (ax + bx) / 2;
        const archTop = Math.min(ay, by) - hgt * 1.18;
        const grad = ctx.createLinearGradient(0, archTop, 0, Math.max(ay, by));
        grad.addColorStop(0, p.boostGlow);
        grad.addColorStop(1, p.boostFaint);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax, ay - hgt);
        ctx.quadraticCurveTo(mx, archTop - hgt * 0.18, bx, by - hgt);
        ctx.lineTo(bx, by);
        ctx.closePath();
        ctx.fill();
        // Posts and arch.
        ctx.strokeStyle = p.boost;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1.25, 0.09 * ppm);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax, ay - hgt);
        ctx.quadraticCurveTo(mx, archTop - hgt * 0.18, bx, by - hgt);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.restore();
      });
    }
  }

  /** Downhill momentum: chevrons on the lane ahead, quiet while armed, brighter while active. */
  private downhillChevrons(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    if (pu.effect !== 'downhill' || pu.phase === null) return;
    const ctx = this.ctx;
    const armed = pu.phase === 'armed';
    const d = f.camera.distanceM;
    const lane = f.riderX;
    const drift = f.reducedMotion || armed ? 0 : (pu.timeS * 6) % 4;
    ctx.save();
    ctx.globalAlpha = armed ? 0.4 : 0.85;
    ctx.fillStyle = p.boost;
    const t = 0.45;
    const reach = 0.9;
    const len = 1.3;
    for (let i = 4; i >= 0; i--) {
      const s0 = d + 4 + i * 4 + drift;
      // A chevron pointing ahead, laid on the lane: front edge, then back edge.
      const pts: [number, number][] = [
        [s0 + t, lane - reach],
        [s0 + len + t, lane],
        [s0 + t, lane + reach],
        [s0, lane + reach],
        [s0 + len, lane],
        [s0, lane - reach],
      ];
      ctx.beginPath();
      let ok = true;
      pts.forEach(([sAt, lAt], j) => {
        if (!ok) return;
        if (this.strip.pointAt(this.vp, f.camera, sAt, lAt, 0, this.a) === 0) ok = false;
        else if (j === 0) ctx.moveTo(this.a.x, this.a.y);
        else ctx.lineTo(this.a.x, this.a.y);
      });
      if (!ok) continue;
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /** Slipstream: a faint rider a few metres ahead in the same line. */
  private slipstreamGhost(f: RoadFrame, fog: FogColours): void {
    const k = this.strip.pointAt(this.vp, f.camera, f.camera.distanceM + 4.2, f.riderX, 0, this.a);
    if (k === 0) return;
    const ppm = this.vp.focalPx / this.a.depth;
    const ctx = this.ctx;
    ctx.globalAlpha = 0.3;
    this.riderFromBehind(
      this.a.x,
      this.a.y,
      ppm,
      f.lean,
      f.crank + 1.3,
      0,
      f.tuck,
      {
        ...this.ghost!,
        jersey: fog.ghostJersey[0]!,
      },
      false,
    );
    ctx.globalAlpha = 1;
  }

  /** The rider's contact point on screen and pixels per metre there (null if off-screen). */
  private riderPoint(f: RoadFrame): number {
    const k = this.strip.pointAt(this.vp, f.camera, f.camera.distanceM, f.riderX, 0, this.c);
    return k === 0 ? 0 : this.vp.focalPx / this.c.depth;
  }

  /** Behind the rider: Light load's glow, Tailwind's streaks flowing past (full motion only). */
  private auraBehind(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const active = pu.phase === 'active';
    if (!active) return;
    const ctx = this.ctx;
    const ppm = this.riderPoint(f);
    if (ppm === 0) return;
    const x = this.c.x;
    const y = this.c.y - 0.9 * ppm;
    if (pu.effect === 'lightLoad') {
      const r = 1.25 * ppm;
      const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
      g.addColorStop(0, p.boostGlow);
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    }
    if (pu.effect === 'energyBar') {
      drawEnergy(ctx, p, x, y, ppm * 0.9, pu.effectAgeS, pu.timeS, f.reducedMotion);
    }
    if (pu.effect === 'tailwind' && !f.reducedMotion) {
      // Streaks from the vanishing point outwards, as air rushing past.
      const vx = this.vp.cx;
      const vy = horizonLine(this.vp, f.camera);
      const maxR = Math.hypot(this.w, this.h) * 0.75;
      ctx.save();
      ctx.strokeStyle = p.streak;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1, this.h * 0.003);
      for (let i = 0; i < 22; i++) {
        const ang = Math.PI * (1.05 + hash01(i, 81) * 0.9) * (hash01(i, 82) < 0.5 ? 1 : -1);
        const phase = (pu.timeS * (0.7 + hash01(i, 83) * 0.5) + hash01(i, 84)) % 1;
        const r0 = maxR * (0.15 + phase * 0.85);
        const r1 = r0 + maxR * (0.05 + phase * 0.12);
        const cx = Math.cos(ang);
        const cy = Math.sin(ang) * 0.55;
        ctx.globalAlpha = Math.min(1, phase * 3) * (1 - phase * 0.5);
        ctx.beginPath();
        ctx.moveTo(vx + cx * r0, vy + cy * r0);
        ctx.lineTo(vx + cx * r1, vy + cy * r1);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Freilauf Rumble's pick-ups: a feed bag held out over the rider's lane from a slim stand on
   * the right verge, at shoulder height, fading with distance.
   */
  private feedBagsAhead(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const d = f.camera.distanceM;
    const postL = ROAD.halfWidthM + 0.45;
    const hookL = ROAD.riderBaseM + 0.75;
    for (let i = pu.gates.length - 1; i >= 0; i--) {
      const g = pu.gates[i]!;
      if (g < 0.5 || g > GATE_DRAW_M) continue;
      const s = d + g;
      const kBase = strip.pointAt(this.vp, f.camera, s, postL, 0, this.a);
      const kTop = strip.pointAt(this.vp, f.camera, s, postL, 1.85, this.b);
      const kHook = strip.pointAt(this.vp, f.camera, s, hookL, 1.6, this.c);
      if (kBase === 0 || kTop === 0 || kHook === 0) continue;
      const ppm = this.vp.focalPx / this.a.depth;
      if (ppm * 1.85 < 3) continue;
      const fade = Math.max(0.3, 1 - this.a.depth / (GATE_DRAW_M * 1.1));
      const ax = this.a.x;
      const ay = this.a.y;
      const bx = this.b.x;
      const by = this.b.y;
      const hx = this.c.x;
      const hy = this.c.y;
      this.clipped(kBase, ay, by, () => {
        ctx.save();
        ctx.globalAlpha = (pu.holding ? 0.45 : 1) * fade;
        ctx.strokeStyle = p.ink2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1.2, 0.05 * ppm);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.lineTo(hx, hy - 0.1 * ppm);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        drawFeedBag(
          ctx,
          p,
          hx,
          hy,
          0.48 * ppm,
          f.reducedMotion ? 0 : Math.sin(pu.timeS * 1.6 + g) * 0.07,
        );
        ctx.restore();
      });
    }
  }

  /** Mud puddles lying on the rider's lane ahead (someone else's), fading with distance. */
  private puddlesAhead(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const strip = this.strip;
    const d = f.camera.distanceM;
    const lane = ROAD.riderBaseM;
    for (const pd of pu.rumble!.puddles) {
      if (pd.aheadM < 1 || pd.aheadM > GATE_DRAW_M) continue;
      const s = d + pd.aheadM;
      const kC = strip.pointAt(this.vp, f.camera, s, lane, 0, this.a);
      const kL = strip.pointAt(this.vp, f.camera, s, lane - 1.0, 0, this.b);
      const kF = strip.pointAt(this.vp, f.camera, s + 0.7, lane, 0, this.c);
      if (kC === 0 || kL === 0 || kF === 0 || strip.hiddenAt(kC, this.a.y)) continue;
      const rx = Math.abs(this.a.x - this.b.x);
      const ry = Math.max(0.8, Math.abs(this.a.y - this.c.y));
      const fade = Math.max(0.35, 1 - this.a.depth / (GATE_DRAW_M * 1.1));
      const alpha = (pd.own ? 0.8 : 1) * fade;
      if (pd.kind === 'tacks') {
        drawTacks(this.ctx, p, this.a.x, this.a.y, rx, ry, pu.timeS, f.reducedMotion, alpha);
      } else drawPuddle(this.ctx, p, this.a.x, this.a.y, rx, ry, alpha);
    }
  }

  /**
   * Rough sections on the road ahead (and under the rider), across the whole road, in patches
   * of two metres that stay put on the road; fading with distance.
   */
  private roughAhead(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const strip = this.strip;
    const d = f.camera.distanceM;
    const half = ROAD.halfWidthM - 0.15;
    const step = 2;
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 0, y: 0 };
    const q0 = { x: 0, y: 0 };
    const q1 = { x: 0, y: 0 };
    for (const r of pu.rumble!.rough) {
      const from = Math.max(r.fromM, -2.5);
      const to = Math.min(r.toM, GATE_DRAW_M);
      if (to <= from) continue;
      // Farthest first, so nearer patches cover farther ones on a crest.
      const first = Math.floor((from - r.fromM) / step);
      const last = Math.ceil((to - r.fromM) / step);
      for (let j = last - 1; j >= first; j--) {
        const m0 = Math.max(from, r.fromM + j * step);
        const m1 = Math.min(to, r.fromM + (j + 1) * step);
        if (m1 <= m0) continue;
        const k0 = strip.pointAt(this.vp, f.camera, d + m0, -half, 0, this.a);
        const k0b = strip.pointAt(this.vp, f.camera, d + m0, half, 0, this.b);
        const k1 = strip.pointAt(this.vp, f.camera, d + m1, half, 0, this.c);
        if (k0 === 0 || k0b === 0 || k1 === 0) continue;
        if (strip.hiddenAt(k1, this.c.y)) continue;
        p0.x = this.a.x;
        p0.y = this.a.y;
        p1.x = this.b.x;
        p1.y = this.b.y;
        q1.x = this.c.x;
        q1.y = this.c.y;
        const depth = this.a.depth;
        if (strip.pointAt(this.vp, f.camera, d + m1, -half, 0, this.a) === 0) continue;
        q0.x = this.a.x;
        q0.y = this.a.y;
        const fade = Math.max(0.35, 1 - depth / (GATE_DRAW_M * 1.1));
        drawRoughPatch(this.ctx, p, r.variant, p0, p1, q1, q0, j, (r.own ? 0.75 : 1) * fade);
      }
    }
  }

  /**
   * Freilauf Rumble on the local rider, seen from behind: water dripping, mud spattered or
   * hornets round the head; the rain cape, the protection ring, the splash when a hit lands; a
   * bottle or the swarm flying in from behind the camera; and this rider's own bottle arcing to
   * the rider ahead, or the swarm flying up the road to the leader — towards the horizon when
   * they are out of view.
   */
  private rumbleLocal(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const c = pu.rumble!;
    const ppm = this.riderPoint(f);
    if (ppm === 0) return;
    const ctx = this.ctx;
    const reduced = f.reducedMotion;
    const x = this.c.x;
    const y = this.c.y - 0.9 * ppm;
    const cy = this.c.y - 0.82 * ppm;
    if (c.hit === 'bottle') drawDrips(ctx, p, x, y, ppm * 0.9, pu.timeS, reduced);
    if (c.hit === 'puddle') drawMudSpatter(ctx, p, x, y, ppm * 0.8);
    if (c.hit === 'hornets') drawSwarm(ctx, p, x, y - 0.75 * ppm, 0.5 * ppm, pu.timeS, reduced);
    // Around the rider seen from behind: narrow and tall (shoulders to wheels).
    if (c.cape) drawCape(ctx, p, x, cy, 0.6 * ppm, 0.95 * ppm);
    if (c.protection >= 0) drawProtection(ctx, p, x, cy, 0.68 * ppm, 1.02 * ppm, c.protection);
    // The rear wheel, nearest the camera: where the flat is and the mini tool works.
    const wy = this.c.y - 0.3 * ppm;
    if (c.pulse >= 0 && c.pulseKind) {
      if (c.pulseItem === 'tacks' && c.pulseKind === 'hit') {
        drawSplash(
          ctx,
          p,
          x + 0.55 * ppm,
          cy - 0.2 * ppm,
          0.75 * ppm,
          c.pulse,
          c.pulseKind,
          'tacks',
          reduced,
        );
      } else {
        drawSplash(ctx, p, x, cy, 0.75 * ppm, c.pulse, c.pulseKind, c.pulseItem, reduced);
      }
    }
    if (c.repair >= 0) {
      drawProgressRing(ctx, p, x, wy, 0.42 * ppm, c.repair);
      const swing = reduced ? 0 : Math.sin(pu.timeS * 9) * 0.6;
      drawWrench(ctx, p, x + 0.28 * ppm, wy + 0.02 * ppm, 0.38 * ppm, swing);
    }
    if (c.supply >= 0) {
      // The team car comes up from behind on the left, hands the items up, drops back.
      const t = c.supply;
      const inT = Math.min(1, t / 0.25);
      const outT = Math.max(0, (t - 0.8) / 0.2);
      const off = reduced ? 0.4 : -7 * (1 - inT) + 0.4 - 9 * outT;
      const d = f.camera.distanceM;
      const k = this.strip.pointAt(this.vp, f.camera, d + off, f.riderX - 2.1, 0, this.b);
      if (k !== 0) {
        const cppm = this.vp.focalPx / this.b.depth;
        drawTeamCarBehind(
          ctx,
          p,
          this.b.x,
          this.b.y,
          1.75 * cppm,
          reduced ? 0.5 : t,
          c.supplyKinds,
        );
      }
    }
    const inc = c.incoming;
    if (inc) {
      // From behind the camera: up from the bottom edge, onto the rider.
      const t = reduced ? 0.8 : inc.t;
      const x0 = x - this.w * 0.18;
      const y0 = this.h + 0.3 * ppm;
      if (inc.kind === 'bottle') {
        const pt = arcPoint(x0, y0, x, cy - 0.3 * ppm, 0.9 * ppm, t);
        drawBottle(ctx, p, pt.x, pt.y, 0.34 * ppm * (1.6 - 0.6 * t), reduced ? 0.6 : t * 9);
      } else {
        drawSwarm(
          ctx,
          p,
          x0 + (x - x0) * t,
          y0 + (y - 0.7 * ppm - y0) * t,
          0.45 * ppm,
          pu.timeS,
          reduced,
          6,
        );
      }
    }
    const th = c.throw;
    if (!th) return;
    const d = f.camera.distanceM;
    const o = th.targetId ? f.others.find((r) => r.id === th.targetId) : undefined;
    let tx = this.vp.cx;
    let ty = horizonLine(this.vp, f.camera) + 4;
    let tppm = ppm * 0.05;
    let visible = false;
    if (o && o.gapM > 1.5 && o.gapM <= 420) {
      const k = this.strip.pointAt(this.vp, f.camera, d + o.gapM, otherLateralM(o.id), 0, this.a);
      if (k !== 0 && !this.strip.hiddenAt(k, this.a.y - 1.6 * (this.vp.focalPx / this.a.depth))) {
        tppm = this.vp.focalPx / this.a.depth;
        tx = this.a.x;
        ty = this.a.y - 0.9 * tppm;
        visible = true;
      }
    }
    if (th.splash < 0) {
      const t = reduced ? 0.55 : th.t;
      const size = 0.34 * (ppm + (tppm - ppm) * t);
      if (th.kind === 'bottle') {
        const y0 = y - 0.4 * ppm;
        const lift = Math.max(
          0.3 * ppm,
          Math.min(0.8 * ppm + (y0 - ty) * 0.35, Math.min(y0, ty) - this.h * 0.08),
        );
        const pt = arcPoint(x + 0.2 * ppm, y0, tx, ty, lift, t);
        drawBottle(ctx, p, pt.x, pt.y, size, reduced ? 0.6 : t * 10);
      } else {
        const r = 0.5 * (ppm + (tppm - ppm) * t);
        drawSwarm(
          ctx,
          p,
          x + (tx - x) * t,
          y - 0.6 * ppm + (ty - 0.6 * tppm - (y - 0.6 * ppm)) * t,
          r,
          pu.timeS,
          reduced,
          6,
        );
      }
    } else if (visible && th.splashKind) {
      drawSplash(ctx, p, tx, ty, 0.75 * tppm, th.splash, th.splashKind, th.kind, reduced);
    }
  }

  /** In front of the rider: the pick-up flash, a ring that opens and fades. */
  private auraFront(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    if (pu.flash < 0) return;
    const ppm = this.riderPoint(f);
    if (ppm === 0) return;
    const ctx = this.ctx;
    const t = pu.flash;
    const r = (f.reducedMotion ? 1.1 : 0.5 + t * 1.3) * ppm;
    ctx.save();
    ctx.globalAlpha = f.reducedMotion ? 0.6 : 1 - t;
    ctx.strokeStyle = p.boost;
    ctx.lineWidth = Math.max(1.5, 0.06 * ppm);
    ctx.beginPath();
    ctx.ellipse(this.c.x, this.c.y - 0.9 * ppm, r, r * 0.85, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  // ─────────── labels ───────────

  /** Gradient now and the next change: a calm label in the top-right corner. */
  private hud(f: RoadFrame, p: ScenePalette): void {
    const ctx = this.ctx;
    const pad = Math.max(8, this.h * 0.03);
    ctx.font = this.labelFont;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = p.surface;
    const now = formatGrade(f.gradeLabel);
    ctx.strokeText(now, this.w - pad, pad);
    ctx.fillStyle = p.ink;
    ctx.fillText(now, this.w - pad, pad);
    if (f.next && f.next.inM >= 50) {
      const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
      ctx.font = this.nameFont;
      const text = `${gradeWord(f.next.gradePercent)} in ${Math.round(f.next.inM / 50) * 50} m`;
      const y = pad + fs * 1.9;
      ctx.lineWidth = 3;
      ctx.strokeText(text, this.w - pad, y);
      ctx.fillStyle = p.ink2;
      ctx.fillText(text, this.w - pad, y);
    }
    if (f.waveNote) {
      const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
      ctx.font = this.nameFont;
      const y = pad + fs * 3.5;
      ctx.lineWidth = 3;
      ctx.strokeText(f.waveNote, this.w - pad, y);
      ctx.fillStyle = p.accent;
      ctx.fillText(f.waveNote, this.w - pad, y);
    }
  }

  private pill(text: string, p: ScenePalette, wash: boolean): void {
    const ctx = this.ctx;
    if (wash) {
      ctx.fillStyle = p.wash;
      ctx.fillRect(0, 0, this.w, this.h);
    }
    ctx.font = this.pillFont;
    const tw = ctx.measureText(text).width;
    const fs = Math.max(11, Math.min(17, this.h * 0.04));
    const ph = fs * 1.9;
    const pw = tw + fs * 1.8;
    const x = (this.w - pw) / 2;
    const y = Math.max(8, this.h * 0.06);
    ctx.fillStyle = p.surface;
    ctx.beginPath();
    ctx.roundRect(x, y, pw, ph, ph / 2);
    ctx.fill();
    ctx.strokeStyle = p.roadEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = wash ? p.ink : p.ink2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.w / 2, y + ph / 2 + 0.5);
  }
}
