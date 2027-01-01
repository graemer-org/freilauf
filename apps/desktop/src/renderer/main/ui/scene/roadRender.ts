/**
 * Canvas layer of the perspective ride scene: fills the quads that
 * roadMath.ts lays out, plus the sky, a far silhouette that turns with the
 * camera, roadside trees and posts, gradient signs, other riders and the
 * rider seen from behind. Flat token-derived colours, few lines, no
 * textures — the same restrained style as the side-on scene.
 *
 * What covers what follows the layers and the painter's order of roadOrder.ts,
 * who stands where follows roadside.ts; both are described in
 * docs/rendering.md. Nothing here depends on frame timing.
 */
import {
  forEachPointIn,
  lowerBound,
  type RouteTrack,
  type SceneryModel,
  type SceneryPlace,
  type Oncoming,
} from '@freilauf/routes';
import { friendKits } from './friendKit';
import { drawnSideM, type GroupSceneFrame } from './groupScene';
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
  project,
  rawDepth,
  ROAD,
  RoadStrip,
  type ScreenPoint,
  type Viewport,
  viewportFor,
  type WorldPoint,
} from './roadMath';
import {
  type Box,
  clamp01,
  declutter,
  type Face,
  legible,
  type OrderedBox,
  ramp,
  sortStanding,
  type Standing,
  SightLines,
} from './roadOrder';
import { plateHalfM, PRIORITY, Roadside, type RoadsideObject, TEXT_M } from './roadside';
import {
  armBends,
  armPoint,
  insideReach,
  onJunction,
  type RoadShape,
  type Turn,
} from './roadTurns';
import { oncomingAlpha, oncomingLateralM, PAST_M, ridesAcross } from './oncoming';
import { junctionPlan, type PlanPoint } from './junctionPlan';
import type { ProbeBox } from './sceneProbe';
import { createTrackPoint, routeDistance, sampleTrack } from './routeSample';
import { formatGrade, hash01, valueNoise } from './sceneMath';
import type { GradeSign } from './routeSample';
import { GATE_DRAW_M, type PowerUpSceneFrame, type RiderFx } from './powerUpScene';
import { ChalkTextures, drawChalkOnRoad, type RoadChalkDraw } from './chalkRoad';
import {
  cutAlong,
  type BentRoad,
  type PlacedArm,
  type PlacedBuilding,
  ROADSIDE_FAR_M,
  roofOf,
  solidHeight,
  SCENERY_LIMITS,
  SceneryFrame,
  stretchBand,
} from './roadScenery';
import type { LightPhase } from './greenWave';
import {
  type Actor,
  boomAngle,
  carAt,
  cowAt,
  dogAt,
  eventLight,
  type EventSceneFrame,
  headlights,
  tractorAt,
} from './eventScene';
import {
  drawBoom,
  drawBranch,
  drawCap,
  drawClonk,
  drawDog,
  drawGust,
  drawPothole,
  drawRays,
  drawSnail,
  drawTractor,
  TRACTOR,
} from './eventDraw';
import {
  ANIMAL_HEIGHT,
  birdPath,
  drawAnimal,
  drawCar,
  drawProp,
  churchTip,
  drawSight,
  drawWalker,
  type Point3,
  PROP_HEIGHT,
  type Solid,
} from './detailDraw';
import {
  type Animal,
  AMOUNT,
  type Edging,
  flockAt,
  type LifeOptions,
  type LifePlan,
  type Mover,
  MOVING,
  moversIn,
  planLife,
  type Prop,
} from './sceneLife';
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

/** The layers of the ground, drawn in this order. */
const GROUND = ['land', 'verge', 'asphalt', 'marks'] as const;
type GroundPart = (typeof GROUND)[number];
/** A turned road is drawn over the land up to this angle to the view as bands across it. */
const BAND_LIMIT = 1.0;
/** The rider's own figure, metres either side of the wheel and up. */
const OWN = { halfM: 0.5, topM: 1.85 } as const;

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
  /** Comes the other way after a turnaround (oncoming.ts); null or absent: rides as the rider. */
  oncoming?: Oncoming | null;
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
  /** What is drawn of the details along the road (sceneLife.ts); absent: none of them. */
  life?: LifeOptions | null;
  /** The clock everything that moves by itself goes by (s). */
  timeS?: number;
  /** Turns at junctions (roadTurns.ts); absent: the road as its track has it. */
  shape?: RoadShape | null;
  /** Height (px) that things over the canvas take up at the top right and top centre. */
  inset?: { right: number; centre: number };
  /** The quick event of the moment (docs/events.md); absent or null = none. */
  event?: EventSceneFrame | null;
  /** The card over the canvas that tells of it: no names behind it. */
  eventCard?: Box | null;
  /** A simulated group (docs/drafting.md); absent or null = none. */
  group?: GroupSceneFrame | null;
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
  cover: Record<
    'forest' | 'meadow' | 'farmland' | 'grass' | 'residential' | 'orchard' | 'vineyard',
    string[]
  >;
  water: string[];
  waterLine: string[];
  townSign: string[];
  signEnd: string[];
  lamp: string[];
  lampOff: string[];
  /** The livelier landscape and what is along the road (palette.ts). */
  live: Record<
    | 'leaf1'
    | 'leaf2'
    | 'leafDark'
    | 'furrow'
    | 'vine'
    | 'hedge'
    | 'hedgeSide'
    | 'wood'
    | 'plaster'
    | 'plasterSide'
    | 'rock'
    | 'rockSide'
    | 'glass'
    | 'beam'
    | 'sheep'
    | 'hide'
    | 'hideDark'
    | 'sightPlate'
    | 'tyre'
    | 'bark'
    | 'canopy'
    | 'red',
    string[]
  >;
  coverLive: FogColours['cover'];
  crops: string[][];
  bodies: { body: string[]; shade: string[]; roof: string[] }[];
  skins: string[][];
  friends: { body: string[]; shade: string[] }[];
  friendSkin: string[];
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

/**
 * Riders of a simulated group come into the picture level with the own rider, and are gone (first)
 * or all there (second) at these gaps (m): nobody grows larger than the rider next to them.
 */
const NEAR_GAP_M = [-0.7, -0.3] as const;

/** Which crop a field bears: by where it begins, so that it stays the same. */
const cropOf = (s: { fromM: number; side: number }, n: number): number =>
  n < 2 ? 0 : Math.floor(hash01(Math.round(s.fromM) * 2 + (s.side > 0 ? 1 : 0), 71) * n);

const gapAcross = (b: Box, x0: number, x1: number): number => Math.max(b.x0 - x1, x0 - b.x1);

/** A band along a line of the plan, from `from` to `to` metres to the right of it. */
function ribbon(line: readonly PlanPoint[], from: number, to: number): PlanPoint[] {
  const offset = (m: number): PlanPoint[] =>
    line.map((q, i) => {
      const a = line[Math.max(0, i - 1)]!;
      const b = line[Math.min(line.length - 1, i + 1)]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      return { ...q, x: q.x + ((b.z - a.z) / len) * m, z: q.z - ((b.x - a.x) / len) * m };
    });
  return [...offset(from), ...offset(to).reverse()];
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
  private readonly standing: Standing[] = [];
  private readonly faces: Face[] = [];
  private readonly names: (Face & { text: string; x: number; stale: boolean })[] = [];
  private readonly sights = new SightLines();
  /** Woods in front of others, for names that must not show over them. */
  private readonly walls: { left: number; right: number; depth: number }[] = [];
  private roadside: Roadside | null = null;
  private roadsideFor: readonly unknown[] = [];
  private plan: LifePlan | null = null;
  private planFor: readonly unknown[] = [];
  /** The surroundings as drawn: with what the plan adds. */
  private model: SceneryModel | null = null;
  private readonly widths = new Map<string, number>();
  private own: Box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private readonly tp = createTrackPoint();
  private readonly w0: WorldPoint = { X: 0, Y: 0, Z: 0 };
  /** Set by a test: what the frame draws and where, in order. */
  probe: ProbeBox[] | null = null;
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
  /** By kind: what of the details was drawn (test hook data-life). */
  readonly drawnLife: Record<string, number> = {};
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

  /** The turn whose arc the view is in (test hook data-turn), or ''. */
  turning(f: RoadFrame): '' | Turn['kind'] {
    let kind: '' | Turn['kind'] = '';
    const d = f.camera.distanceM;
    f.shape?.forEachIn(d - 12, d + 12, (t, shift) => {
      if (d > t.knots[0]![0] + shift - 6 && d < t.knots[t.knots.length - 1]![0] + shift + 6)
        kind = t.kind;
    });
    return kind;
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
        vineyard: level(p.meadow),
      },
      live: {
        leaf1: level(p.leaf1),
        leaf2: level(p.leaf2),
        leafDark: level(p.leafDark),
        furrow: level(p.furrow),
        vine: level(p.vine),
        hedge: level(p.hedge),
        hedgeSide: level(p.hedgeSide),
        wood: level(p.wood, 0.8),
        plaster: level(p.plaster, 0.7),
        plasterSide: level(p.plasterSide, 0.7),
        rock: level(p.rock),
        rockSide: level(p.rockSide),
        glass: level(p.glass, 0.7),
        beam: level(p.beam, 0.4),
        sheep: level(p.sheep, 0.7),
        hide: level(p.hide, 0.7),
        hideDark: level(p.hideDark, 0.7),
        sightPlate: level(p.sightPlate, 0.5),
        tyre: level(css(mix(rgb(p.lamp), ink, p.dark ? 0 : 0.2)), 0.7),
        bark: level(p.bark),
        canopy: level(p.canopy),
        red: level(p.lampRed, 0.6),
      },
      coverLive: {
        forest: level(p.forestLive),
        meadow: level(p.meadowLive),
        farmland: level(p.farmlandLive),
        grass: level(p.meadowLive),
        residential: level(p.residential),
        orchard: level(p.meadowLive),
        vineyard: level(p.farmlandLive),
      },
      crops: [level(p.farmlandLive), ...p.crops.map((c) => level(c))],
      bodies: p.bodies.map((c) => ({
        body: level(c, 0.75),
        shade: level(css(mix(rgb(c), p.dark ? surface : ink, 0.22)), 0.75),
        roof: level(css(mix(rgb(c), p.dark ? ink : surface, 0.18)), 0.75),
      })),
      skins: p.skins.map((c) => level(c, 0.7)),
      // The last one is for somebody whose signal is lost.
      friends: [...p.friends, p.friendLost].map((c) => ({
        body: level(c, 0.75),
        shade: level(css(mix(rgb(c), p.dark ? surface : ink, 0.22)), 0.75),
      })),
      friendSkin: level(p.skin, 0.7),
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
    const shape = f.shape ?? null;
    anchorCamera(vp, f.camera, f.riderX);
    strip.build(f.track, vp, f.camera, shape, f.riderX);
    const hy = horizonLine(vp, f.camera);
    this.drawnBuildings = 0;
    this.drawnTrees = 0;
    this.drawnJunctions = 0;
    this.drawnLights = 0;
    this.drawnSigns = 0;
    this.sceneryShown = !!f.scenery;
    for (const k of Object.keys(this.drawnLife)) this.drawnLife[k] = 0;
    this.plan = this.planOf(f);
    this.model = this.plan?.model ?? f.scenery ?? null;
    if (this.model)
      this.scene.update(this.model, strip, vp, f.camera, FOG_LEVELS, SCENERY_LIMITS, shape);
    else {
      this.scene.clear();
      if (shape) this.scene.turnsOnly(strip, f.camera.distanceM, shape);
    }
    if (this.probe) this.probe.length = 0;

    // Sky, then the ground, then what lies on it: none of it ever covers what stands.
    this.sky(hy, p);
    this.silhouette(f.camera, hy, p);
    this.birds(f, hy, p);
    this.ground(hy, fog);
    if (strip.turned) {
      // The road comes back beside itself: the land all round first, then all of the road.
      for (const part of GROUND) {
        for (let level = FOG_LEVELS - 1; level >= 0; level--)
          this.roadLevel(f, level, hy, fog, part);
        this.junctions(f, fog, part);
      }
    } else {
      for (let level = FOG_LEVELS - 1; level >= 0; level--)
        for (const part of GROUND) this.roadLevel(f, level, hy, fog, part);
    }
    const pu = f.powerUps;
    this.surface(f, p);

    // Everything that stands, far to near.
    this.standUp(f, fog);
    for (const s of sortStanding(this.standing)) s.draw();
    this.standing.length = 0;

    if (pu) this.auraBehind(f, pu, p);
    if (f.event) this.eventBehind(f, f.event, p);
    this.localRider(f);
    if (pu) this.auraFront(f, pu, p);
    if (pu?.rumble) this.rumbleLocal(f, pu, p);
    this.drawNames(p);
    this.hud(f, p);

    if (f.state === 'paused') this.pill('Paused', p, true, f.inset?.centre ?? 0);
    else if (f.state === 'idle') this.pill('Ready', p, false, f.inset?.centre ?? 0);
  }

  /** What lies on the road: chalk, rough stretches, puddles and tacks, the bands of gates. */
  private surface(f: RoadFrame, p: ScenePalette): void {
    this.drawnChalk = 0;
    if (f.chalk && f.chalk.length > 0)
      this.drawnChalk = drawChalkOnRoad(
        this.ctx,
        this.strip,
        this.vp,
        f.camera,
        this.dpr,
        f.chalk,
        this.chalkTextures,
        p.dark,
        this.family,
      );
    if (f.event) this.eventOnRoad(f, f.event, p);
    const pu = f.powerUps;
    if (!pu) return;
    if (pu.rumble) this.roughAhead(f, pu, p);
    if (pu.rumble) this.puddlesAhead(f, pu, p);
    this.downhillChevrons(f, pu, p);
  }

  /** What the details add to the surroundings (worked out once per route, scenery, settings). */
  private planOf(f: RoadFrame): LifePlan | null {
    if (!f.scenery || !f.life) return null;
    const key = [f.track, f.scenery, f.shape ?? null, f.life];
    if (!this.plan || key.some((k, i) => k !== this.planFor[i])) {
      this.planFor = key;
      return planLife(f.track, f.scenery, f.shape ?? null, f.life);
    }
    return this.plan;
  }

  private count(kind: string): void {
    this.drawnLife[kind] = (this.drawnLife[kind] ?? 0) + 1;
  }

  /** The fixed objects of the route at their places (worked out once per route and scenery). */
  private roadsideOf(f: RoadFrame): Roadside {
    const key = [f.track, f.signs, this.model, f.shape ?? null, this.plan];
    if (!this.roadside || key.some((k, i) => k !== this.roadsideFor[i])) {
      const total = (f.track.count - 1) * f.track.stepM;
      this.roadside = new Roadside(
        total,
        f.track.loop,
        f.signs,
        this.model,
        f.shape ?? null,
        this.plan,
      );
      this.roadsideFor = key;
    }
    return this.roadside;
  }

  private note(layer: string, kind: string, id: string, b: Box, depth: number, alpha = 1): void {
    this.probe?.push({
      layer,
      kind,
      id,
      x0: b.x0,
      y0: b.y0,
      x1: b.x1,
      y1: b.y1,
      depth,
      alpha,
    });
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
    if (strip.turned) {
      this.stripPoly(cam, [s0, l0, s0, l1, s1, l1, s1, l0]);
      return;
    }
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

  /** Adds a polygon given as pairs (route distance, lateral) to the path. */
  private stripPoly(cam: Camera, poly: readonly number[]): void {
    const pts: number[] = [];
    const w = this.w0;
    for (let i = 0; i < poly.length; i += 2) {
      if (!this.strip.worldAt(poly[i]!, poly[i + 1]!, 0, w)) return;
      pts.push(w.X, w.Y, w.Z);
    }
    this.poly3(cam, pts);
  }

  /** Adds a polygon in the rider frame (X, Y, Z per corner), cut at the near plane. */
  private poly3(cam: Camera, pts: readonly number[]): void {
    const { ctx, vp, a } = this;
    const n = pts.length / 3;
    const near = CAMERA.nearM;
    let pen = false;
    const to = (X: number, Y: number, Z: number): void => {
      project(vp, cam, X, Y, Z, a);
      if (pen) ctx.lineTo(a.x, a.y);
      else ctx.moveTo(a.x, a.y);
      pen = true;
    };
    let X0 = pts[3 * n - 3]!;
    let Y0 = pts[3 * n - 2]!;
    let Z0 = pts[3 * n - 1]!;
    let d0 = rawDepth(cam, Y0, Z0) - near;
    for (let i = 0; i < n; i++) {
      const X = pts[3 * i]!;
      const Y = pts[3 * i + 1]!;
      const Z = pts[3 * i + 2]!;
      const d = rawDepth(cam, Y, Z) - near;
      if (d >= 0 !== d0 >= 0) {
        const t = d0 / (d0 - d);
        to(X0 + (X - X0) * t, Y0 + (Y - Y0) * t, Z0 + (Z - Z0) * t);
      }
      if (d >= 0) to(X, Y, Z);
      X0 = X;
      Y0 = Y;
      Z0 = Z;
      d0 = d;
    }
    if (pen) ctx.closePath();
  }

  /** The parts of [from, to] outside the junctions the route turns at. */
  private clearOfTurns(from: number, to: number, fn: (from: number, to: number) => void): void {
    let at = from;
    for (const { t, shift } of this.scene.turns) {
      const plan = junctionPlan(t);
      const g0 = plan.fromM + shift;
      const g1 = plan.toM + shift;
      if (g1 <= at || g0 >= to) continue;
      if (g0 > at) fn(at, g0);
      at = Math.max(at, g1);
    }
    if (at < to) fn(at, to);
  }

  private roadLevel(
    f: RoadFrame,
    level: number,
    hy: number,
    fog: FogColours,
    part: GroundPart,
  ): void {
    const ctx = this.ctx;
    const strip = this.strip;
    const { s, Z, visible } = strip;
    const n = strip.count;
    const inLevel = (k: number): boolean =>
      visible[k] === 1 &&
      fogLevel(
        strip.turned
          ? Math.max(CAMERA.nearM, Math.min(Z[k]!, Z[k - 1]!) + CAMERA.backM)
          : Z[k]! + CAMERA.backM,
        FOG_LEVELS,
      ) === level;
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
    if (part === 'land') {
      for (const shade of SHADES) {
        ctx.beginPath();
        let bands = false;
        for (let k = 1; k < n; k++) {
          if (!inLevel(k) || shadeOf(k) !== shade) continue;
          const yFar = strip.sy[k]!;
          if (yFar >= hy && shade === 0) continue;
          if (strip.turned && Math.abs(strip.turn[k]!) > BAND_LIMIT) {
            // Running across the view: the slope beside the road only.
            for (const side of [-1, 1] as const) {
              const out = Math.min(60, this.reach(s[k]!, side), this.reach(s[k - 1]!, side));
              if (out > vergeOut) this.quad(f, s[k - 1]!, s[k]!, side * hw, side * out);
            }
            bands = true;
            continue;
          }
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

      if (this.model) this.landLevel(f, level, inLevel, fog);
      return;
    }

    // Verges, shaded like the land.
    if (part === 'verge') {
      for (const shade of SHADES) {
        ctx.beginPath();
        let any2 = false;
        for (let k = 1; k < n; k++) {
          if (!inLevel(k) || shadeOf(k) !== shade) continue;
          this.clearOfTurns(this.nearEnd(k), s[k]!, (s0, s1) => {
            this.quad(f, s0, s1, -vergeOut, -hw + 0.01);
            this.quad(f, s0, s1, hw - 0.01, vergeOut);
          });
          any2 = true;
        }
        if (any2) {
          ctx.fillStyle = fog.vergeShade[shade + 1]![level]!;
          ctx.fill();
        }
      }

      if (this.model) this.sideRoads(f, inLevel, level, fog);
      return;
    }

    // Asphalt.
    if (part === 'asphalt') {
      ctx.beginPath();
      for (let k = 1; k < n; k++) {
        if (!inLevel(k)) continue;
        this.quad(f, this.nearEnd(k), s[k]!, -hw, hw);
      }
      ctx.fillStyle = fog.road[level]!;
      ctx.fill();
      return;
    }

    // Edge lines.
    const e0 = hw - ROAD.edgeInsetM;
    const e1 = e0 - ROAD.edgeWidthM;
    ctx.beginPath();
    for (let k = 1; k < n; k++) {
      if (!inLevel(k)) continue;
      // Broken where a side road joins.
      this.clearOfTurns(this.nearEnd(k), s[k]!, (s0, s1) => {
        this.scene.clearOfSideRoads(s0, s1, -hw, 1.5, (a0, a1) => this.quad(f, a0, a1, -e0, -e1));
        this.scene.clearOfSideRoads(s0, s1, hw, 1.5, (a0, a1) => this.quad(f, a0, a1, e1, e0));
      });
    }
    ctx.fillStyle = fog.edge[level]!;
    ctx.fill();
    if (this.model) this.roadMarks(f, inLevel, level, fog);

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
        this.clearOfTurns(a0, a1, (c0, c1) => this.quad(f, c0, c1, -half, half));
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

  // ─────────── junctions the route turns at (docs/rendering.md) ───────────

  /** How far the land beside the road at `s` reaches before it is that beyond a turn. */
  private reach(s: number, side: 1 | -1): number {
    let out = Infinity;
    for (const { t, shift } of this.scene.turns)
      if (Math.abs(s - shift - t.atM) < 160) out = Math.min(out, insideReach(t, s - shift, side));
    return out;
  }

  /** The junctions the route turns at, as they are from above, laid out in the view. */
  private junctions(f: RoadFrame, fog: FogColours, part: GroundPart): void {
    const { strip, ctx, vp, b } = this;
    const cam = f.camera;
    const shape = f.shape;
    if (!shape || part === 'land') return;
    for (const { t, shift } of [...this.scene.turns].reverse()) {
      const s0 = t.knots[0]![0] + shift;
      if (s0 > strip.s[strip.count - 1]!) continue;
      const plan = junctionPlan(t);
      const o = strip.placeAt(cam, shape, s0);
      const cos = Math.cos(o.angle);
      const sin = Math.sin(o.angle);
      const levelAt = (s: number): number =>
        (sampleTrack(f.track, s, this.tp).elevationM - cam.elevationM) *
        CAMERA.elevationExaggeration;
      const mid = levelAt(t.atM + shift);
      const end = t.knots[t.knots.length - 1]![0] + shift;
      const Y = (q: PlanPoint): number => {
        const own = q.leg >= 0 ? plan.legs[q.leg]!.arm.own : null;
        if (own === 'in') return levelAt(s0 + t.pz - q.u);
        if (own === 'out') return levelAt(end - t.pz + q.u);
        return mid;
      };
      const X = (q: { x: number; z: number }): number => o.X + q.x * cos + q.z * sin;
      const Z = (q: { x: number; z: number }): number => o.Z - q.x * sin + q.z * cos;
      const centre = { x: t.px, z: t.pz };
      const depth = Z(centre) + CAMERA.backM;
      if (depth < -70) continue;
      const at = strip.indexAt(t.atM + shift);
      project(vp, cam, X(centre), mid, Z(centre), b);
      if (depth > 8 && strip.hiddenAt(at, b.y, b.depth)) continue;
      const level = fogLevel(Math.max(CAMERA.nearM, depth), FOG_LEVELS);
      const area = (pts: readonly PlanPoint[]): void => {
        const out: number[] = [];
        for (const q of pts) out.push(X(q), Y(q), Z(q));
        this.poly3(cam, out);
      };
      const along = (leg: number, u: number, across: number): PlanPoint => {
        const q = armPoint(plan.legs[leg]!.arm, u, across);
        return { x: t.px + q.x, z: t.pz + q.z, leg, u };
      };
      /** A band along a road off the junction, fogging with distance. */
      const band = (
        leg: number,
        from: number,
        to: number,
        a0: number,
        a1: number,
        colours: readonly string[],
      ): void => {
        const bends = armBends(plan.legs[leg]!.arm);
        for (let u = from, v = u; u < to - 0.01; u = v) {
          v = Math.min(to, u + 10, ...bends.filter((q) => q > u + 0.01));
          const far = Z(along(leg, u, 0)) + CAMERA.backM;
          const quad = [along(leg, u, a0), along(leg, u, a1), along(leg, v, a1), along(leg, v, a0)];
          ctx.beginPath();
          area(quad);
          ctx.fillStyle = colours[fogLevel(Math.max(CAMERA.nearM, far), FOG_LEVELS)]!;
          ctx.fill();
        }
      };
      // The roads not taken; and of the one behind the rider what the strip no longer has.
      const roads = plan.legs.flatMap((l, i) => {
        if (l.arm.own === 'out') return [];
        // Of the way back the strip has everything.
        if (l.arm.own === 'in' && t.kind === 'back') return [];
        if (l.arm.own === null) return [{ i, from: l.reachM, to: l.arm.lengthM, l }];
        const covered = s0 + t.pz - strip.s[0]!;
        return covered < 40 ? [{ i, from: Math.max(l.reachM, covered), to: 45, l }] : [];
      });
      if (part === 'verge') {
        for (const { i, from, to, l } of roads)
          band(i, from, to, -l.arm.halfM - ROAD.vergeM, l.arm.halfM + ROAD.vergeM, fog.verge);
        ctx.fillStyle = fog.verge[level]!;
        for (const pts of plan.verge) {
          ctx.beginPath();
          area(pts);
          ctx.fill();
        }
        continue;
      }
      if (part === 'asphalt') {
        for (const { i, from, to, l } of roads)
          band(i, from - 0.1, to, -l.arm.halfM, l.arm.halfM, fog.road);
        const fill = (areas: readonly PlanPoint[][], colour: string): void => {
          ctx.fillStyle = colour;
          for (const pts of areas) {
            ctx.beginPath();
            area(pts);
            ctx.fill();
          }
        };
        fill(plan.asphalt, fog.road[level]!);
        if (plan.edge) {
          fill(plan.edge[0], fog.edge[level]!);
          fill(plan.edge[1], fog.road[level]!);
        }
        if (plan.island) {
          ctx.beginPath();
          area(plan.island);
          ctx.fillStyle = fog.cover.meadow[level]!;
          ctx.fill();
        }
        continue;
      }
      const e0 = ROAD.edgeInsetM;
      const e1 = e0 + ROAD.edgeWidthM;
      ctx.beginPath();
      for (const line of plan.kerbs) area(ribbon(line, e0, e1));
      ctx.fillStyle = fog.edge[level]!;
      ctx.fill();
      for (const { i, from, to, l } of roads) {
        const h = l.arm.halfM;
        band(i, from, to, h - e1, h - e0, fog.edge);
        band(i, from, to, -h + e0, -h + e1, fog.edge);
        if (depth > 130) continue;
        const half = ROAD.dashWidthM / 2;
        if (l.arm.major || l.arm.own)
          for (let u = from + 2; u + 3 < Math.min(to, l.arm.ahead ? 120 : 50); u += 7)
            band(i, u, u + 3, -half, half, fog.mark);
        // Give way, on the lane towards the junction.
        if (l.arm.own === null && !l.arm.ahead && !t.ring)
          for (let v = 0.4; v + 0.5 < h; v += 0.95)
            band(i, from - 0.9, from - 0.4, -v - 0.5, -v, fog.mark);
      }
    }
  }

  // ─────────── what stands ───────────

  /** Adds something small that stands at (x, depth) on screen to the list of standing things. */
  private stand(
    x: number,
    depth: number,
    draw: () => void,
    covers?: (box: OrderedBox, nearZ: number) => void,
  ): void {
    const slope = (x - this.vp.cx) / this.vp.focalPx;
    this.standing.push({ key: this.sights.keyAt(slope, depth, covers), depth, draw });
  }

  /** Whether houses or woods in front hide everything below `topY` at that place. */
  private covered(f: RoadFrame, x: number, depth: number, topY: number): boolean {
    const slope = (x - this.vp.cx) / this.vp.focalPx;
    for (const w of this.walls)
      if (w.depth < depth - 2 && slope > w.left && slope < w.right) return true;
    let hidden = false;
    this.sights.keyAt(slope, depth, (box, nearZ) => {
      if (hidden) return;
      const pb = box as PlacedBuilding;
      project(
        this.vp,
        f.camera,
        f.camera.x + slope * nearZ,
        pb.Y0 + solidHeight(pb.b),
        nearZ - CAMERA.backM,
        this.g,
      );
      if (this.g.y < topY) hidden = true;
    });
    return hidden;
  }

  /** Nothing the rider passes covers them: it fades where it would come in front of them. */
  private clearOfRider(box: Box, depth: number): number {
    const own = CAMERA.backM;
    if (depth > own + 2) return 1;
    const gap = Math.max(box.x0 - this.own.x1, this.own.x0 - box.x1);
    return Math.max(ramp(depth, own + 0.3, own + 2), ramp(gap, 0, 12));
  }

  /** Collects everything that stands in this frame, and what of it shows. */
  private standUp(f: RoadFrame, fog: FogColours): void {
    const { strip, vp } = this;
    this.standing.length = 0;
    this.faces.length = 0;
    this.names.length = 0;
    this.walls.length = 0;
    if (strip.count < 2) return;
    // Where the rider's own figure is.
    if (strip.pointAt(vp, f.camera, f.camera.distanceM, f.riderX, 0, this.c) !== 0) {
      const ppm = vp.focalPx / this.c.depth;
      this.own = {
        x0: this.c.x - OWN.halfM * ppm,
        x1: this.c.x + OWN.halfM * ppm,
        y0: this.c.y - OWN.topM * ppm,
        y1: this.c.y,
      };
    }
    this.sights.set(this.scene.buildings, vp.width / 2 / vp.focalPx);
    const slope = (this.c.x - vp.cx) / vp.focalPx;
    for (const b of this.scene.buildings) {
      if (strip.turned && b.depth < CAMERA.backM && slope > b.left && slope < b.right) continue;
      this.standing.push({ key: b.key, depth: b.mid, draw: () => this.building(f, b, fog) });
    }
    const side = this.roadsideOf(f);
    if (this.model) {
      this.forest(f, side, fog);
      this.structures(f, fog);
    }
    this.trees(f, side, fog);
    if (this.plan) {
      this.mappedTrees(f, side, fog);
      this.edgings(f, side, this.plan.edgings, fog);
    }
    this.movers(f, fog);
    side.forEachIn(strip.fromM + 1, f.camera.distanceM + ROADSIDE_FAR_M, (o, at) =>
      this.roadsideObject(f, o, at, fog),
    );
    const pu = f.powerUps;
    const p = this.pal!;
    if (pu) {
      if (pu.feedBags) this.feedBagsAhead(f, pu, p, side);
      else this.gatesAhead(f, pu, p);
      if (pu.effect === 'slipstream' && pu.phase === 'active') this.slipstreamGhost(f, fog);
      if (pu.rumble && pu.rumble.supply >= 0) this.teamCar(f, pu, p);
    }
    if (f.event) this.eventStanding(f, f.event, p, fog);
    if (f.group) this.passingGroup(f, f.group, fog);
    this.others(f, fog);
    declutter(this.faces, f.eventCard ? [f.eventCard] : []);
  }

  /** Trees of the plain roadside: slots every 13 m per side, about half of them used. */
  private trees(f: RoadFrame, roadside: Roadside, fog: FogColours): void {
    const strip = this.strip;
    const sMin = strip.fromM + 1.5;
    const sMax = strip.s[strip.count - 1]!;
    const hw = ROAD.halfWidthM;
    const slot = 13;
    const last = Math.floor(sMax / slot);
    for (let i = Math.floor(sMin / slot); i <= last; i++) {
      for (let side = -1; side <= 1; side += 2) {
        const seed = side < 0 ? 11 : 23;
        if (hash01(i, seed) < 0.5) continue;
        const s = i * slot + hash01(i, seed + 1) * (slot - 2);
        if (s < sMin || s > sMax) continue;
        const size = 0.8 + hash01(i, seed + 3) * 0.6;
        const cypress = hash01(i, seed + 4) > 0.78;
        const lat = side * (hw + ROAD.vergeM + 2.5 + hash01(i, seed + 2) * 18);
        if (f.scenery) {
          if (!this.scene.missingAt(s)) {
            // With the route's own surroundings: the generic trees only in the open, fewer,
            // and clear of water and woods (which bring their own trees).
            const sd = side < 0 ? -1 : 1;
            const cover = this.scene.coverAt(s, sd);
            if (cover && cover !== 'meadow' && cover !== 'farmland' && cover !== 'grass') continue;
            if (this.scene.occupiedAt(s, sd) || hash01(i, seed + 5) < 0.6) continue;
          }
        }
        const crown = (cypress ? 1.1 : 2.2) * size;
        if (roadside.mappedTree(routeDistance(f.track, s), lat, 9)) continue;
        if (
          !roadside.treeFits(
            -(2 * i + (side > 0 ? 1 : 0)) - 1,
            routeDistance(f.track, s),
            lat,
            crown,
          )
        )
          continue;
        this.treeAt(f, s, lat, size, cypress, fog);
      }
    }
  }

  private treeAt(
    f: RoadFrame,
    s: number,
    lat: number,
    size: number,
    cypress: boolean,
    fog: FogColours,
    /** Distance from the centre of a canopy wall right behind it: it must not cut the crown. */
    wallM = Infinity,
  ): boolean {
    const k = this.strip.pointAt(this.vp, f.camera, s, lat, 0, this.a);
    if (k === 0) return false;
    const { x, y, depth } = this.a;
    const ppm = this.vp.focalPx / depth;
    const half = (cypress ? 1.4 : 2.3) * size * ppm;
    if (x + half < 0 || x - half > this.w) return false;
    const height = (cypress ? 9 : 7) * size * ppm;
    if (height < 1.5) return false;
    const alpha = this.clearOfRider({ x0: x - half, x1: x + half, y0: y - height, y1: y }, depth);
    if (alpha <= 0.02) return false;
    const level = fogLevel(depth, FOG_LEVELS);
    const live = f.life?.trees ? fog.live : null;
    // Two greens, by the place of the tree.
    const leaf = live && (hash01(Math.round(s * 3), 77) < 0.5 ? live.leaf1 : live.leaf2);
    const colour = cypress
      ? (live?.leafDark ?? fog.treesDark)[level]!
      : (leaf ?? fog.trees)[level]!;
    const trunk = live ? live.bark[level]! : colour;
    const before = depth * Math.min(1, wallM / (Math.abs(lat) + (cypress ? 1.7 : 3) * size + 0.5));
    this.stand(x, before, () => {
      this.ctx.globalAlpha = alpha;
      this.tree(k, { x, y, depth }, size, cypress, colour, trunk);
      this.ctx.globalAlpha = 1;
      const box = { x0: x - half, x1: x + half, y0: y - height, y1: y };
      this.note('standing', 'tree', String(Math.round(s * 10)), box, before, alpha);
    });
    return true;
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
    const live = f.life?.trees === true;
    const cover = live ? fog.coverLive : fog.cover;
    const segments: number[] = [];
    for (let k = 1; k < n; k++) if (inLevel(k)) segments.push(k);
    const band = (
      from: number,
      to: number,
      l0: number,
      l1: number,
      pieces: readonly number[] = segments,
    ): boolean => {
      let any = false;
      for (const k of pieces) {
        const s0 = Math.max(from, this.nearEnd(k));
        const s1 = Math.min(to, s[k]!);
        if (s1 <= s0) continue;
        if (strip.turned) {
          const side = l0 + l1 > 0 ? 1 : -1;
          const out = Math.min(this.reach(s0, side), this.reach(s1, side));
          const o0 = Math.max(-out, Math.min(out, l0));
          const o1 = Math.max(-out, Math.min(out, l1));
          if (o1 - o0 < 0.2) continue;
          this.quad(f, s0, s1, o0, o1);
        } else this.quad(f, s0, s1, l0, l1);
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
      'vineyard',
      'forest',
    ] as const) {
      // Neighbouring fields bear different crops.
      const crops = live && kind === 'farmland' ? fog.crops : [cover[kind]];
      crops.forEach((colours, crop) => {
        ctx.beginPath();
        let any = false;
        for (const g of sc.ground) {
          if (g.s.kind !== kind || cropOf(g.s, crops.length) !== crop) continue;
          const [l0, l1] = stretchBand(g.s);
          if (band(g.from, g.to, l0, l1)) any = true;
        }
        if (any) {
          ctx.fillStyle = colours[level]!;
          ctx.fill();
        }
      });
    }
    const close = segments.filter((k) => s[k]! < f.camera.distanceM + 90);
    if (live && close.length > 0) {
      // Furrows along the road, near by only: further out they would flicker.
      ctx.beginPath();
      let any = false;
      for (const g of sc.ground) {
        if (g.s.kind !== 'farmland' || cropOf(g.s, 3) === 2) continue;
        const near = Math.max(ROAD.halfWidthM + ROAD.vergeM, g.s.nearM) + 1.5;
        for (let i = 0; i < 9; i++) {
          const l = near + i * 3;
          if (l + 0.7 > g.s.farM) break;
          if (band(g.from, g.to, g.s.side * l, g.s.side * (l + 0.7), close)) any = true;
        }
      }
      if (any) {
        ctx.fillStyle = fog.live.furrow[level]!;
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

  /** Woods: a dark canopy wall a few metres in, and a row of trees along its edge. */
  private forest(f: RoadFrame, roadside: Roadside, fog: FogColours): void {
    const { strip, vp, a, b } = this;
    const cam = f.camera;
    const sc = this.scene;
    const ctx = this.ctx;
    const d = cam.distanceM;
    const sMin = d + 1.5;
    const sMax = strip.s[strip.count - 1]!;
    const wallTone = f.life?.trees ? fog.live.canopy : fog.treesDark;
    // Canopy wall, one quad per road segment.
    for (const g of sc.ground) {
      if (g.s.kind !== 'forest') continue;
      const [l0, l1] = stretchBand(g.s);
      const side: 1 | -1 = g.s.side > 0 ? 1 : -1;
      const lat = side > 0 ? l0 + 7 : l1 - 7;
      if (Math.abs(lat) > g.s.farM) continue;
      // Lower towards its ends, where the wood thins out.
      const tall = (s: number): number =>
        (10 + hash01(Math.floor(s / 7), 91) * 6) *
        (0.3 + 0.7 * ramp(Math.min(s - g.from, g.to - s), 0, 14));
      for (let k = 1; k < strip.count; k++) {
        if (strip.visible[k] !== 1) continue;
        const s0 = Math.max(g.from, sMin, this.nearEnd(k));
        const s1 = Math.min(g.to, strip.s[k]!);
        if (s1 <= s0) continue;
        if (strip.turned && Math.abs(lat) > Math.min(this.reach(s0, side), this.reach(s1, side)))
          continue;
        sc.clearOfSideRoads(s0, s1, lat, 3, (t0, t1) => {
          if (strip.turned && this.onTurn((t0 + t1) / 2, lat, 2)) return;
          if (sc.onWater((t0 + t1) / 2, side, 1)) return;
          if (strip.pointAt(vp, cam, t0, lat, 0, a) === 0) return;
          const x0 = a.x;
          const y0 = a.y;
          const near = a.depth;
          if (strip.pointAt(vp, cam, t1, lat, 0, a) === 0) return;
          const x1 = a.x;
          const y1 = a.y;
          const depth = Math.max(near, a.depth);
          if (Math.max(x0, x1) < -20 || Math.min(x0, x1) > this.w + 20) return;
          strip.pointAt(vp, cam, t0, lat, tall(t0), a);
          strip.pointAt(vp, cam, t1, lat, tall(t1), b);
          const top0 = a.y;
          const top1 = b.y;
          const crowns = Math.max(1, Math.min(5, Math.round((t1 - t0) / 5)));
          const xa = Math.min(x0, x1);
          const xb = Math.max(x0, x1);
          this.walls.push({
            left: (xa - vp.cx) / vp.focalPx,
            right: (xb - vp.cx) / vp.focalPx,
            depth,
          });
          this.stand((x0 + x1) / 2, depth, () => {
            this.clipped(k, depth, Math.max(y0, y1), Math.min(top0, top1), () => {
              ctx.beginPath();
              // A hair wider, so that no seam shows between the pieces.
              const o = x1 > x0 ? 0.4 : -0.4;
              ctx.moveTo(x0 - o, y0);
              ctx.lineTo(x1 + o, y1);
              ctx.lineTo(x1 + o, top1);
              // Crowns along the top.
              for (let i = crowns; i > 0; i--) {
                const u = (i - 1) / crowns;
                const v = (i - 0.5) / crowns;
                const h = (y0 - top0) * (1 - v) + (y1 - top1) * v;
                ctx.quadraticCurveTo(
                  x0 + (x1 - x0) * v,
                  top0 + (top1 - top0) * v - h * (0.12 + 0.22 * hash01(Math.floor(t0) + i, 93)),
                  i === 1 ? x0 - o : x0 + (x1 - x0) * u,
                  top0 + (top1 - top0) * u,
                );
              }
              ctx.closePath();
              ctx.fillStyle = wallTone[fogLevel(depth, FOG_LEVELS)]!;
              ctx.fill();
            });
          });
        });
      }
    }
    // Edge trees: every one near, every second further out, every fourth far; the ones that
    // drop out shrink into the wall first.
    const step = SCENERY_LIMITS.treeStepM;
    for (const g of sc.ground) {
      if (g.s.kind !== 'forest' && g.s.kind !== 'orchard') continue;
      const orchard = g.s.kind === 'orchard';
      const [l0, l1] = stretchBand(g.s);
      const inner = g.s.side > 0 ? l0 : -l1;
      const room = Math.min(orchard ? 7 : 5.2, Math.max(0, Math.abs(l1 - l0) - 1));
      const lo = Math.max(sMin, g.from);
      const hi = Math.min(sMax, g.to);
      for (let i = Math.ceil(lo / step); i * step <= hi; i++) {
        const at = i * step + hash01(i, 61) * step * 0.6;
        if (at < lo || at > hi) continue;
        const until = i % 4 === 0 ? Infinity : i % 2 === 0 ? 280 : 120;
        const grow = until === Infinity ? 1 : ramp(at - d, until, until - 40);
        if (grow <= 0) continue;
        const lat = g.s.side * (inner + 0.8 + hash01(i, 62 + g.s.side) * room);
        const size = orchard ? 0.55 : 0.9 + hash01(i, 63) * 0.7;
        const cypress = !orchard && hash01(i, 64) > 0.55;
        const key = (2 * i + (g.s.side > 0 ? 1 : 0)) * 1000 + Math.min(999, Math.round(inner * 4));
        if (!roadside.treeFits(key, routeDistance(f.track, at), lat, orchard ? 1.2 : 1.6)) continue;
        if (
          this.treeAt(
            f,
            at,
            lat,
            size * (0.4 + 0.6 * grow),
            cypress,
            fog,
            orchard ? Infinity : inner + 7,
          )
        )
          this.drawnTrees++;
      }
    }
  }

  private onTurn(s: number, lat: number, marginM: number): boolean {
    return this.scene.turns.some(
      ({ t, shift }: { t: Turn; shift: number }) =>
        Math.abs(s - shift - t.atM) < 120 && onJunction(t, s - shift, lat, marginM),
    );
  }

  /** A building as a box: the walls that face the camera, and the roof slope above them. */
  private building(f: RoadFrame, pb: PlacedBuilding, fog: FogColours): void {
    const { ctx, strip, vp, a } = this;
    const cam = f.camera;
    const { X, Z } = pb;
    const level = pb.level;
    const h = pb.b.heightM;
    const sight = pb.b.sight ?? (pb.b.kind === 'church' ? 'church' : undefined);
    const roof = roofOf(pb.b);
    const top = pb.b.kind === 'church' ? churchTip(pb.b) : h + roof;
    const Y = (i: number): number => (i < 2 ? pb.Y0 : pb.Y1);
    /** On the wall from corner i to corner j, `t` of the way along, `up` metres up. */
    const on = (i: number, j: number, t: number, up: number): [number, number, number] => [
      X[i]! + (X[j]! - X[i]!) * t,
      Y(i) + (Y(j) - Y(i)) * t + up,
      Z[i]! + (Z[j]! - Z[i]!) * t,
    ];
    // Seen from the camera, is it on the outer side of the wall from i to j?
    const cx = (X[0]! + X[2]!) / 2;
    const cz = (Z[0]! + Z[2]!) / 2;
    const faces = (i: number, j: number): boolean => {
      const wx = X[j]! - X[i]!;
      const wz = Z[j]! - Z[i]!;
      const cam0 = wx * (-CAMERA.backM - Z[i]!) - wz * (cam.x - X[i]!);
      const mid = wx * (cz - Z[i]!) - wz * (cx - X[i]!);
      return cam0 > 0 !== mid > 0;
    };
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let i = 0; i < 4; i++) {
      if (rawDepth(cam, Y(i), Z[i]!) < CAMERA.nearM) {
        box.x0 = Math.min(box.x0, X[i]! < cam.x ? 0 : this.w);
        box.x1 = Math.max(box.x1, X[i]! < cam.x ? 0 : this.w);
        box.y1 = this.h;
        box.y0 = Math.min(box.y0, 0);
        continue;
      }
      project(vp, cam, X[i]!, Y(i), Z[i]!, a);
      box.y1 = Math.max(box.y1, a.y);
      box.x0 = Math.min(box.x0, a.x);
      box.x1 = Math.max(box.x1, a.x);
      project(vp, cam, X[i]!, Y(i) + top, Z[i]!, a);
      box.y0 = Math.min(box.y0, a.y);
    }
    if (strip.hiddenAt(pb.k, box.y1, pb.depth) && box.y0 >= strip.crestAt(pb.k, pb.depth)) return;
    this.drawnBuildings++;
    this.note('standing', 'building', `${pb.b.alongM}/${pb.b.offsetM}`, box, pb.key);
    const fill = (colour: string, ...pts: [number, number, number][]): void => {
      ctx.beginPath();
      this.poly3(cam, pts.flat());
      ctx.fillStyle = colour;
      ctx.fill();
    };
    const line = (colour: string, width: number, ...pts: [number, number, number][]): void => {
      if (pts.some((q) => rawDepth(cam, q[1], q[2]) < CAMERA.nearM)) return;
      ctx.beginPath();
      pts.forEach((q, i) => {
        project(vp, cam, q[0], q[1], q[2], a);
        if (i === 0) ctx.moveTo(a.x, a.y);
        else ctx.lineTo(a.x, a.y);
      });
      ctx.lineWidth = Math.max(1, (width * vp.focalPx) / pb.depth);
      ctx.strokeStyle = colour;
      ctx.lineJoin = 'round';
      ctx.stroke();
    };
    if (sight) {
      if (pb.b.sight) this.count('sight');
      const { lengthM: length, depthM: depth } = pb.b;
      const solid: Solid = {
        length,
        depth,
        height: top,
        at: (along, out, up) => {
          const u = along / length;
          const v = out / depth;
          const mix4 = (c: readonly number[]): number =>
            (c[0]! * (1 - v) + c[1]! * v) * (1 - u) + (c[3]! * (1 - v) + c[2]! * v) * u;
          return [mix4(X), pb.Y0 + (pb.Y1 - pb.Y0) * u + up, mix4(Z)];
        },
        eye: { X: cam.x, Z: -CAMERA.backM },
        fill: (colour, pts) => fill(colour, ...(pts as [number, number, number][])),
        line: (colour, width, pts) => line(colour, width, ...(pts as [number, number, number][])),
      };
      const c = fog.live;
      this.clipped(pb.k, pb.depth, box.y1, box.y0 - (6 * vp.focalPx) / pb.depth, () =>
        drawSight(
          solid,
          sight,
          {
            wall: c.plaster[level]!,
            wallSide: c.plasterSide[level]!,
            roof: fog.roof[level]!,
            roofSide: fog.roofSide[level]!,
            rock: c.rock[level]!,
            rockSide: c.rockSide[level]!,
            wood: c.wood[level]!,
            window: fog.window[level]!,
          },
          pb.lod === 0,
          f.reducedMotion ? 0.5 : (f.timeS ?? 0) * 0.5,
        ),
      );
      return;
    }
    this.clipped(pb.k, pb.depth, box.y1, box.y0, () => {
      const ridge0 = on(0, 1, 0.5, h + roof);
      const ridge1 = on(3, 2, 0.5, h + roof);
      if (pb.lod < 2) {
        // The long walls: facing the road, or (behind a turn) away from it.
        for (const [i, j] of [
          [0, 3],
          [1, 2],
        ] as const) {
          if (!faces(i, j)) continue;
          fill(
            fog.wallSide[level]!,
            on(i, j, 0, 0),
            on(i, j, 1, 0),
            on(i, j, 1, h),
            on(i, j, 0, h),
          );
          if (roof > 0) fill(fog.roofSide[level]!, on(i, j, 0, h), on(i, j, 1, h), ridge1, ridge0);
          // A flat roof seen from below the eaves: a thin dark edge.
          else line(fog.roofSide[level]!, 0.25, on(i, j, 0, h), on(i, j, 1, h));
        }
      }
      // The end wall with the gable.
      const near = faces(0, 1);
      const [i, j] = near ? [0, 1] : [3, 2];
      if (!near && !faces(3, 2)) return;
      const top = near ? ridge0 : ridge1;
      fill(
        pb.lod === 2 ? fog.wallSide[level]! : fog.wall[level]!,
        on(i, j, 0, 0),
        on(i, j, 1, 0),
        on(i, j, 1, h),
        ...(roof > 0 ? [top] : []),
        on(i, j, 0, h),
      );
      // The roof's edge over the gable.
      if (roof > 0 && pb.lod < 2) line(fog.roof[level]!, 0.3, on(i, j, 0, h), top, on(i, j, 1, h));
      if (pb.lod === 0) {
        // Windows, fading in before they can be counted.
        ctx.globalAlpha = ramp(pb.depth, SCENERY_LIMITS.windowsM, SCENERY_LIMITS.windowsM * 0.75);
        ctx.beginPath();
        const width = Math.abs(pb.lo - pb.li);
        const floors = Math.max(1, Math.min(8, Math.floor(h / 3)));
        const cols = Math.max(1, Math.min(6, Math.floor(width / 3.5)));
        for (let fl = 0; fl < floors; fl++)
          for (let col = 0; col < cols; col++) {
            const t0 = (col + 0.3) / cols;
            const t1 = (col + 0.7) / cols;
            const y0 = fl * 3 + 1.1;
            this.poly3(cam, [
              ...on(i, j, t0, y0),
              ...on(i, j, t1, y0),
              ...on(i, j, t1, y0 + 1.2),
              ...on(i, j, t0, y0 + 1.2),
            ]);
          }
        ctx.fillStyle = fog.window[level]!;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    });
  }

  /** Bridge railings on both sides of the road; a portal where a tunnel begins. */
  private structures(f: RoadFrame, fog: FogColours): void {
    const sc = this.model;
    if (!sc || sc.structures.length === 0) return;
    const { ctx, strip, vp, a, b } = this;
    const cam = f.camera;
    const d = cam.distanceM;
    const sMax = strip.s[strip.count - 1]!;
    const hw = ROAD.halfWidthM;
    for (const st of sc.structures) {
      const from = this.wrapNear(f, st.fromM);
      const to = from + (st.toM - st.fromM);
      if (to < d || from > sMax) continue;
      if (st.kind === 'bridge') {
        // In pieces of four posts, fixed to the bridge, so that things on it stand between them.
        const lat = hw + 0.45;
        const pitch = 2.5;
        for (let s0 = from; s0 < Math.min(to, sMax); s0 += 4 * pitch)
          for (const side of [-1, 1]) {
            const posts: number[] = [];
            let far = 0;
            let seg = 0;
            for (let s = s0; s <= Math.min(s0 + 4 * pitch, to) + 0.01; s += pitch) {
              if (s < d + 1) continue;
              const k = strip.pointAt(vp, cam, s, side * lat, 0, a);
              if (k === 0 || strip.hiddenAt(k, a.y, a.depth)) continue;
              strip.pointAt(vp, cam, s, side * lat, 1.1, b);
              posts.push(a.x, a.y, b.x, b.y);
              far = Math.max(far, a.depth);
              seg = k;
            }
            if (posts.length < 8 || seg === 0) continue;
            const level = fogLevel(far, FOG_LEVELS);
            const depth = far;
            this.stand(posts[0]!, depth, () => {
              ctx.beginPath();
              for (let i = 0; i < posts.length; i += 4) {
                ctx.moveTo(posts[i]!, posts[i + 1]!);
                ctx.lineTo(posts[i + 2]!, posts[i + 3]!);
              }
              ctx.lineWidth = 1.5;
              ctx.strokeStyle = fog.posts[level]!;
              ctx.stroke();
              ctx.beginPath();
              for (let i = 0; i < posts.length; i += 4)
                if (i === 0) ctx.moveTo(posts[2]!, posts[3]!);
                else ctx.lineTo(posts[i + 2]!, posts[i + 3]!);
              ctx.lineWidth = 2;
              ctx.stroke();
            });
          }
      } else if (from > d + 2) {
        const k = strip.pointAt(vp, cam, from, -hw - 5, 0, a);
        if (k === 0) continue;
        const { x: ax, y: ay, depth } = a;
        if (strip.pointAt(vp, cam, from, hw + 5, 9, b) === 0) continue;
        const { x: bx, y: by } = b;
        const level = fogLevel(depth, FOG_LEVELS);
        const ppm = vp.focalPx / depth;
        this.stand((ax + bx) / 2, depth, () => {
          const mx = (ax + bx) / 2;
          const rw = (hw + 0.6) * ppm;
          const rh = 5.4 * ppm;
          this.clipped(k, depth, ay, by, () => {
            ctx.beginPath();
            ctx.rect(Math.min(ax, bx), by, Math.abs(bx - ax), ay - by);
            ctx.moveTo(mx + rw, ay);
            ctx.lineTo(mx + rw, ay - rh + rw * 0.6);
            ctx.ellipse(mx, ay - rh + rw * 0.6, rw, rw * 0.6, 0, 0, Math.PI, true);
            ctx.lineTo(mx - rw, ay);
            ctx.closePath();
            ctx.fillStyle = fog.wallSide[level]!;
            ctx.fill('evenodd');
          });
        });
      }
    }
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
      if (strip.turned) {
        this.stripPoly(f.camera, part);
        continue;
      }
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

  /** The part of a side road beyond its first bend, between two shares of its width (−1 … 1). */
  private bentPart(
    f: RoadFrame,
    inLevel: (k: number) => boolean,
    m: PlacedArm,
    w0: number,
    w1: number,
  ): void {
    const pts = m.bent?.pts ?? [];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1]!;
      const q = pts[i]!;
      this.onRoad(f, inLevel, [
        ...[p.s + p.ds * w0, p.l + p.dl * w0, p.s + p.ds * w1, p.l + p.dl * w1],
        ...[q.s + q.ds * w1, q.l + q.dl * w1, q.s + q.ds * w0, q.l + q.dl * w0],
      ]);
    }
  }

  /** The centre line of a side road beyond its first bend. */
  private bentDashes(f: RoadFrame, inLevel: (k: number) => boolean, bent: BentRoad): void {
    let walked = 0;
    for (let i = 1; i < bent.pts.length && walked < 35; i++) {
      const p = bent.pts[i - 1]!;
      const q = bent.pts[i]!;
      const len = Math.hypot(q.s - p.s, q.l - p.l);
      const [ds, dl] = [(q.s - p.s) / len, (q.l - p.l) / len];
      const [ws, wl] = [dl * 0.08, -ds * 0.08];
      for (let u = (7 - (walked % 7)) % 7; u + 3 < len; u += 7) {
        const [s0, l0] = [p.s + ds * u, p.l + dl * u];
        const [s1, l1] = [s0 + ds * 3, l0 + dl * 3];
        this.onRoad(f, inLevel, [
          ...[s0 - ws, l0 - wl, s0 + ws, l0 + wl],
          ...[s1 + ws, l1 + wl, s1 - ws, l1 - wl],
        ]);
      }
      walked += len;
    }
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
      this.bentPart(f, inLevel, m, -1, 1);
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
        if (m.bent) {
          const inner = side * (1 - 0.3 / m.bent.halfM);
          this.bentPart(f, inLevel, m, Math.min(side, inner), Math.max(side, inner));
        }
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
      if (m.major && m.bent) this.bentDashes(f, inLevel, m.bent);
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

  // ─────────── signs, lights and posts (their places: roadside.ts) ───────────

  private roadsideObject(f: RoadFrame, o: RoadsideObject, at: number, fog: FogColours): void {
    const k = this.strip.pointAt(this.vp, f.camera, at, o.lat, 0, this.a);
    if (k === 0) return;
    const foot: ScreenPoint = { ...this.a };
    if (foot.x < -this.w * 0.4 || foot.x > this.w * 1.4) return;
    const level = fogLevel(foot.depth, FOG_LEVELS);
    // Comes up out of the haze instead of appearing.
    const haze = ramp(at - f.camera.distanceM, ROADSIDE_FAR_M, ROADSIDE_FAR_M - 50);
    switch (o.kind) {
      case 'post':
        return this.post(k, foot, haze, fog, level);
      case 'light':
        return this.trafficLight(f, k, foot, f.lights?.get(at) ?? 'green', haze, fog, level);
      case 'warning':
        return this.warning(f, k, foot, o.warning, haze, fog, level);
      case 'grade':
        return this.plate(f, k, foot, o.lat, haze, {
          kind: 'grade',
          text: gradeWord(o.sign.gradePercent),
          textM: TEXT_M.grade,
          postM: 1.6,
          posts: 1,
          round: 0.22,
          face: fog.sign[level]!,
          line: fog.edge[level]!,
          ink: level <= 2 ? this.pal!.ink : fog.edge[level]!,
          fog,
          level,
        });
      case 'street':
        this.plate(f, k, foot, o.lat, haze, {
          kind: 'street',
          text: o.name,
          textM: TEXT_M.street,
          postM: 2.1,
          posts: 1,
          round: 0.1,
          face: fog.sign[level]!,
          line: fog.edge[level]!,
          ink: level <= 2 ? this.pal!.ink2 : fog.edge[level]!,
          fog,
          level,
        });
        return;
      case 'town':
        return this.townSign(f, k, foot, o.lat, haze, o.place, fog, level);
      case 'sight':
        return this.plate(f, k, foot, o.lat, haze, {
          kind: 'sight',
          text: o.name,
          textM: TEXT_M.sight,
          postM: 1.2,
          posts: 2,
          round: 0.12,
          face: fog.live.sightPlate[level]!,
          line: level <= 2 ? this.pal!.sightInk : fog.edge[level]!,
          ink: level <= 2 ? this.pal!.sightInk : fog.edge[level]!,
          fog,
          level,
        });
      case 'prop':
        return this.prop(k, foot, o.lat, haze, o.prop, fog, level);
      case 'animal':
        return this.animal(k, foot, haze, o.animal, fog, level);
      case 'parked':
        return this.car(f, at, o.lat, haze, o.car.tone, o.car.side < 0, `parked-${o.atM}`, fog);
    }
  }

  // ─────────── details along the road (sceneLife.ts, detailDraw.ts) ───────────

  /** Trees of the map, each at its place, the nearest first up to the limit. */
  private mappedTrees(f: RoadFrame, roadside: Roadside, fog: FogColours): void {
    const list = this.model?.details?.trees;
    if (!list || list.length === 0 || !f.life?.trees) return;
    const d = f.camera.distanceM;
    let room = AMOUNT[f.life.density].trees;
    forEachPointIn(list, this.model!, d + 1.5, d + ROADSIDE_FAR_M, (t, at) => {
      if (room <= 0) return;
      const seed = lowerBound(list, t.alongM, (x) => x.alongM) * 7 + Math.round(t.offsetM);
      const size = 0.95 + hash01(seed, 3) * 0.45;
      const conifer = t.kind === 'conifer';
      const key = 1e9 + Math.round(t.alongM * 10) * 200 + Math.round(t.offsetM);
      if (!roadside.treeFits(key, t.alongM, t.offsetM, conifer ? 1 : 1.6)) return;
      // Far ones come up instead of appearing.
      const grow = ramp(at - d, ROADSIDE_FAR_M, ROADSIDE_FAR_M - 80);
      if (this.treeAt(f, at, t.offsetM, size * (0.3 + 0.7 * grow), conifer, fog)) {
        this.count('tree');
        room--;
      }
    });
  }

  /** Hedges, rows of vines and guard rails: short pieces, each at its own depth. */
  private edgings(
    f: RoadFrame,
    roadside: Roadside,
    list: readonly Edging[],
    fog: FogColours,
  ): void {
    if (list.length === 0) return;
    const { strip, vp, a, b, ctx } = this;
    const cam = f.camera;
    const d = cam.distanceM;
    const reach = 240;
    const total = (f.track.count - 1) * f.track.stepM;
    const pieceM = 4;
    const begin = strip.s[0]! + 0.05;
    let room = AMOUNT[f.life!.density].pieces * 2;
    const laps = f.track.loop && total > 0 ? [0, 1].map((n) => n + Math.floor(d / total)) : [0];
    const found: { e: Edging; s0: number; shift: number }[] = [];
    for (const lap of laps) {
      const shift = lap * total;
      for (const e of list) {
        if (e.fromM + shift > d + reach) break;
        if (e.toM + shift < begin) continue;
        const first = Math.max(0, Math.floor((begin - shift - e.fromM) / pieceM));
        for (let i = first; e.fromM + i * pieceM < e.toM - 1; i++) {
          const s0 = e.fromM + i * pieceM + shift;
          if (s0 > d + reach) break;
          found.push({ e, s0, shift });
        }
      }
    }
    found.sort((p, q) => p.s0 - q.s0);
    for (const { e, s0, shift } of found) {
      if (room-- <= 0) break;
      const s1 = Math.min(s0 + pieceM, e.toM + shift);
      const half = e.kind === 'guard_rail' ? 0.1 : 0.5;
      if (!roadside.pieceFits(s0 - shift, s1 - shift, e.lat, half)) continue;
      const side = e.lat > 0 ? 1 : -1;
      if (strip.turned && Math.abs(e.lat) > Math.min(this.reach(s0, side), this.reach(s1, side)))
        continue;
      // The one the rider is just passing begins where the view does.
      const k = strip.pointAt(vp, cam, Math.max(begin, s0), e.lat, 0, a);
      if (k === 0 || s1 <= begin) continue;
      const near = { ...a };
      if (strip.pointAt(vp, cam, s1, e.lat, 0, b) === 0) continue;
      const far = { ...b };
      const h = e.kind === 'hedge' ? 1.35 : e.kind === 'vines' ? 1.25 : 0.72;
      const p0 = vp.focalPx / near.depth;
      const p1 = vp.focalPx / far.depth;
      const box: Box = {
        x0: Math.min(near.x, far.x),
        x1: Math.max(near.x, far.x),
        y0: Math.min(near.y - h * p0, far.y - h * p1),
        y1: Math.max(near.y, far.y),
      };
      if (box.x1 < 0 || box.x0 > this.w) continue;
      const depth = (near.depth + far.depth) / 2;
      const alpha =
        ramp(s0 - d, reach, reach - 50) *
        this.clearOfRider({ ...box, x0: box.x0 - 4, x1: box.x1 + 4 }, near.depth);
      if (alpha <= 0.02) continue;
      const level = fogLevel(depth, FOG_LEVELS);
      this.count(e.kind);
      this.stand((near.x + far.x) / 2, depth, () => {
        ctx.globalAlpha = alpha;
        this.clipped(k, depth, box.y1, box.y0, () => {
          const wall = (lo: number, hi: number, colour: string): void => {
            // A hair wider, so that no seam shows between the pieces.
            const o = far.x > near.x ? 0.3 : -0.3;
            ctx.beginPath();
            ctx.moveTo(near.x - o, near.y - lo * p0);
            ctx.lineTo(far.x + o, far.y - lo * p1);
            ctx.lineTo(far.x + o, far.y - hi * p1);
            ctx.lineTo(near.x - o, near.y - hi * p0);
            ctx.closePath();
            ctx.fillStyle = colour;
            ctx.fill();
          };
          const c = fog.live;
          if (e.kind === 'hedge') {
            wall(0, h, c.hedgeSide[level]!);
            wall(h * 0.72, h, c.hedge[level]!);
          } else if (e.kind === 'vines') {
            for (let i = 0; i < 2; i++) {
              const x = near.x + (far.x - near.x) * (i / 2);
              const y = near.y + (far.y - near.y) * (i / 2);
              ctx.fillStyle = c.wood[level]!;
              const w = Math.max(0.75, 0.09 * p0);
              ctx.fillRect(x - w / 2, y - 0.6 * p0, w, 0.6 * p0);
            }
            wall(0.45, h * 0.96, c.vine[level]!);
          } else {
            ctx.fillStyle = fog.posts[level]!;
            const w = Math.max(1, 0.12 * p0);
            ctx.fillRect(near.x - w / 2, near.y - 0.6 * p0, w, 0.6 * p0);
            wall(0.42, h, fog.posts[level]!);
            wall(0.55, 0.62, fog.edge[level]!);
          }
        });
        ctx.globalAlpha = 1;
        this.note('standing', e.kind, String(Math.round(s0)), box, depth, alpha);
      });
    }
  }

  private prop(
    k: number,
    at: ScreenPoint,
    lat: number,
    haze: number,
    prop: Prop,
    fog: FogColours,
    level: number,
  ): void {
    const ppm = this.vp.focalPx / at.depth;
    const h = PROP_HEIGHT[prop.kind] * ppm;
    const half = (prop.kind === 'bus_stop' ? 1.8 : prop.kind === 'lamp' ? 1.7 : 1.3) * ppm;
    const box: Box = { x0: at.x - half, x1: at.x + half, y0: at.y - h, y1: at.y };
    if (box.x1 < 0 || box.x0 > this.w) return;
    const a =
      haze *
      ramp(h, 2.5, 5) *
      this.crestShare(k, at.depth, at.y, box.y0) *
      this.clearOfRider(box, at.depth);
    if (a <= 0.02) return;
    this.count(prop.kind);
    const c = fog.live;
    const p = this.pal!;
    this.stand(at.x, at.depth, () => {
      this.ctx.globalAlpha = a;
      drawProp(this.ctx, prop.kind, at.x, at.y, ppm, lat > 0 ? 1 : -1, {
        wood: c.wood[level]!,
        post: fog.posts[level]!,
        rock: c.rock[level]!,
        rockSide: c.rockSide[level]!,
        roof: fog.roof[level]!,
        glass: prop.kind === 'bus_stop' ? fog.wallSide[level]! : fog.window[level]!,
        water: fog.waterLine[level]!,
        sign:
          prop.kind === 'lamp'
            ? c.beam[level]!
            : prop.kind === 'bus_stop'
              ? fog.townSign[level]!
              : fog.posts[level]!,
        glow: p.dark && prop.kind === 'lamp' ? '255, 214, 132' : null,
      });
      this.ctx.globalAlpha = 1;
      this.note('standing', prop.kind, String(prop.atM), box, at.depth, a);
    });
  }

  private animal(
    k: number,
    at: ScreenPoint,
    haze: number,
    animal: Animal,
    fog: FogColours,
    level: number,
  ): void {
    const ppm = this.vp.focalPx / at.depth;
    const h = ANIMAL_HEIGHT[animal.species] * 1.1 * ppm;
    const box: Box = { x0: at.x - 1.4 * ppm, x1: at.x + 1.4 * ppm, y0: at.y - h, y1: at.y };
    if (box.x1 < 0 || box.x0 > this.w) return;
    const a =
      haze *
      ramp(h, 2, 4) *
      this.crestShare(k, at.depth, at.y, box.y0) *
      this.clearOfRider(box, at.depth);
    if (a <= 0.02) return;
    this.count('animal');
    this.stand(at.x, at.depth, () => {
      this.ctx.globalAlpha = a;
      drawAnimal(this.ctx, animal, at.x, at.y, ppm, {
        sheep: fog.live.sheep[level]!,
        hide: fog.live.hide[level]!,
        hideDark: fog.live.hideDark[level]!,
      });
      this.ctx.globalAlpha = 1;
      this.note('standing', animal.species, String(animal.atM), box, at.depth, a);
    });
  }

  /** The road at `s`, also a little behind where the strip begins (a car that has passed). */
  private roadPoint(s: number, lat: number): WorldPoint | null {
    const { strip } = this;
    const from = strip.s[0]!;
    const out: WorldPoint = { X: 0, Y: 0, Z: 0 };
    if (s >= from)
      return strip.worldAt(Math.min(s, strip.s[strip.count - 1]!), lat, 0, out) ? out : null;
    const q = this.w0;
    if (!strip.worldAt(from, lat, 0, out) || !strip.worldAt(from + 1, lat, 0, q)) return null;
    const t = from - s;
    return { X: out.X - (q.X - out.X) * t, Y: out.Y, Z: out.Z - (q.Z - out.Z) * t };
  }

  /** A car on the road or beside it, `towards` the rider or away; never nearer than the lens. */
  private car(
    f: RoadFrame,
    s: number,
    lat: number,
    haze: number,
    tone: number,
    towards: boolean,
    id: string,
    fog: FogColours,
  ): void {
    const { strip, vp } = this;
    const cam = f.camera;
    const { halfAlongM, halfAcrossM } = MOVING.car;
    const p = this.roadPoint(s - halfAlongM, lat);
    const q = this.roadPoint(s + halfAlongM, lat);
    if (!p || !q) return;
    const len = Math.hypot(q.X - p.X, q.Z - p.Z);
    if (len < 1) return;
    const dx = (q.X - p.X) / len;
    const dz = (q.Z - p.Z) / len;
    const mid = { X: (p.X + q.X) / 2, Z: (p.Z + q.Z) / 2, Y: (p.Y + q.Y) / 2 };
    const depth = mid.Z + CAMERA.backM;
    if (depth < 0.4) return;
    const solid: Solid = {
      length: 2 * halfAlongM,
      depth: 2 * halfAcrossM,
      at: (along, out, up): Point3 => {
        const u = along - halfAlongM;
        const v = out - halfAcrossM;
        return [
          mid.X + dx * u + dz * v,
          mid.Y + ((q.Y - p.Y) * u) / (2 * halfAlongM) + up,
          mid.Z + dz * u - dx * v,
        ];
      },
      eye: { X: cam.x, Z: -CAMERA.backM },
      fill: (colour, pts) => {
        this.ctx.beginPath();
        this.poly3(cam, pts.flat());
        this.ctx.fillStyle = colour;
        this.ctx.fill();
      },
      line: () => undefined,
    };
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const along of [0, solid.length])
      for (const out of [0, solid.depth])
        for (const up of [0, 1.42]) {
          const [X, Y, Z] = solid.at(along, out, up);
          project(vp, cam, X, Y, Z, this.g);
          box.x0 = Math.min(box.x0, this.g.x);
          box.x1 = Math.max(box.x1, this.g.x);
          box.y0 = Math.min(box.y0, this.g.y);
          box.y1 = Math.max(box.y1, this.g.y);
        }
    if (box.x1 < 0 || box.x0 > this.w || box.y1 - box.y0 < 1.2) return;
    const k = Math.max(1, strip.indexAt(s));
    const at = Math.max(CAMERA.nearM, depth);
    if (strip.hiddenAt(k, box.y0, at)) return;
    const alpha = haze * (lat > 0 ? this.clearOfRider(box, at) : 1);
    if (alpha <= 0.02) return;
    const level = fogLevel(at, FOG_LEVELS);
    const kind = id.startsWith('parked') ? 'parked' : id === 'event' ? 'event' : 'traffic';
    if (kind !== 'event') this.count(kind);
    const paint = fog.bodies[Math.min(3, Math.floor(tone * 4))]!;
    const c = fog.live;
    this.stand((box.x0 + box.x1) / 2, at, () => {
      this.ctx.globalAlpha = alpha;
      this.clipped(k, at, box.y1, box.y0, () =>
        drawCar(
          solid,
          {
            body: paint.body[level]!,
            shade: paint.shade[level]!,
            roof: paint.roof[level]!,
            glass: c.glass[level]!,
            tyre: c.tyre[level]!,
            lamp: c.beam[level]!,
            tail: c.red[level]!,
          },
          towards,
          at < 130,
        ),
      );
      this.ctx.globalAlpha = 1;
      this.note('standing', kind, id, box, at, alpha);
    });
  }

  /** Oncoming cars; on cycle paths and paths people. */
  private movers(f: RoadFrame, fog: FogColours): void {
    if (!this.model || !f.life?.traffic || f.reducedMotion) return;
    const d = f.camera.distanceM;
    const timeS = f.timeS ?? 0;
    const list = moversIn(
      this.model,
      f.shape ?? null,
      f.life.density,
      d - 6,
      d + ROADSIDE_FAR_M,
      timeS,
    );
    if (list.length === 0) return;
    // The team car comes up beside the rider on that lane: nobody comes the other way then.
    const lane = this.otherLane(f);
    // Nor through a rider who comes the other way.
    const riders = f.others.flatMap((o) => (o.oncoming ? [d + o.oncoming.aheadM] : []));
    // Nor while a simulated group passes there.
    const passing = !f.group
      ? 1
      : 1 -
        f.group.alpha *
          Math.max(0, ...f.group.riders.map((r) => (r.gapM > -20 ? ramp(r.sideM, -0.4, -1) : 0)));
    // Nor while a dog, a cow or a car of a quick event needs that lane.
    const ev = f.event;
    const free = !ev
      ? 1
      : ev.phase === 'announce'
        ? 1 - ramp(ev.t, 0, 0.6)
        : ev.phase === 'made' || ev.phase === 'missed'
          ? ramp(ev.t, 3, 4)
          : 0;
    list.sort((p, q) => p.atM - q.atM);
    for (const m of list.slice(0, AMOUNT[f.life.density].people)) {
      const alpha =
        m.alpha *
        ramp(m.atM - d, ROADSIDE_FAR_M, ROADSIDE_FAR_M - 60) *
        (m.atM - d < 70 ? Math.min(lane, free, passing) : 1) *
        Math.min(1, ...riders.map((at) => ramp(Math.abs(m.atM - at), 8, 30)));
      if (alpha <= 0.02) continue;
      if (m.kind === 'car') this.car(f, m.atM, m.lat, alpha, m.tone, true, m.id, fog);
      else if (m.atM > d - 3) this.person(f, m, alpha, timeS, fog);
    }
  }

  private person(f: RoadFrame, m: Mover, alpha: number, timeS: number, fog: FogColours): void {
    const k = this.strip.pointAt(this.vp, f.camera, m.atM, m.lat, 0, this.a);
    if (k === 0) return;
    const { x, y, depth } = this.a;
    const ppm = this.vp.focalPx / depth;
    const box: Box = { x0: x - 0.4 * ppm, x1: x + 0.4 * ppm, y0: y - 1.75 * ppm, y1: y };
    if (box.x1 < 0 || box.x0 > this.w || this.strip.hiddenAt(k, box.y0, depth)) return;
    const level = fogLevel(depth, FOG_LEVELS);
    const coat = fog.bodies[Math.min(3, Math.floor(m.tone * 4))]!;
    const dark = fog.live.tyre[level]!;
    const skin = fog.live.hide[level]!;
    this.count(m.kind);
    this.stand(x, depth, () => {
      this.ctx.globalAlpha = alpha;
      this.clipped(k, depth, y, box.y0, () => {
        if (m.kind === 'walker')
          drawWalker(this.ctx, x, y, ppm, m.atM * 4.2, { coat: coat.body[level]!, dark, skin });
        else
          this.riderFromFront(x, y, ppm, -(timeS * 7 + m.tone * 6), {
            tyre: dark,
            frame: dark,
            frameFar: dark,
            jersey: coat.body[level]!,
            jerseyShade: coat.shade[level]!,
            shorts: dark,
            skin,
            helmet: coat.roof[level]!,
            shoe: dark,
          });
      });
      this.ctx.globalAlpha = 1;
      this.note('standing', m.kind, m.id, box, depth, alpha);
    });
  }

  /** A few birds far off in the sky, now and then. */
  private birds(f: RoadFrame, hy: number, p: ScenePalette): void {
    if (!f.life?.animals || f.reducedMotion) return;
    const timeS = f.timeS ?? 0;
    const flock = flockAt(f.track.id, timeS, f.life.density);
    if (!flock || hy < 40) return;
    const { ctx, w } = this;
    const span = Math.max(5, Math.min(13, this.h * 0.02));
    const u = flock.left ? 1 - flock.across : flock.across;
    const x0 = -0.1 * w + 1.2 * w * u;
    const y0 = hy * (0.25 + 0.4 * flock.up);
    ctx.beginPath();
    for (let i = 0; i < flock.n; i++) {
      // A loose line, each a little behind and beside the one before.
      const back = (flock.left ? 1 : -1) * i * span * 1.7;
      const x = x0 + back + Math.sin(timeS * 0.7 + i) * span * 0.3;
      const y = y0 + (i % 2 ? 1 : -1) * i * span * 0.45 + Math.cos(timeS * 0.5 + i * 2) * 2;
      birdPath(ctx, x, y, span, timeS * 5 + i * 1.7);
    }
    ctx.lineWidth = Math.max(1, span * 0.13);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = p.ink3;
    ctx.stroke();
    this.count('birds');
  }

  private post(k: number, at: ScreenPoint, alpha: number, fog: FogColours, level: number): void {
    const ppm = this.vp.focalPx / at.depth;
    const h = 1.0 * ppm;
    const w = Math.max(1, 0.12 * ppm);
    const a =
      alpha *
      this.crestShare(k, at.depth, at.y, at.y - h) *
      this.clearOfRider({ x0: at.x - w, x1: at.x + w, y0: at.y - h, y1: at.y }, at.depth);
    if (a <= 0.02 || h < 1) return;
    this.stand(at.x, at.depth, () => {
      const ctx = this.ctx;
      ctx.globalAlpha = a;
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - w / 2, at.y - h, w, h);
      ctx.globalAlpha = 1;
    });
  }

  /**
   * Something with a face: a sign or a light. It shows as a whole or not at all: behind a crest
   * it fades (a lamp without its post reads as something else), another face takes its place
   * before two of them overlap, and what a house hides claims no place.
   */
  private face(
    f: RoadFrame,
    kind: 'light' | 'warning' | 'town' | 'grade' | 'street' | 'sight',
    id: string,
    k: number,
    at: ScreenPoint,
    box: Box,
    alpha: number,
    draw: () => void,
  ): void {
    if (box.x1 < 0 || box.x0 > this.w) return;
    const a =
      alpha *
      this.crestShare(k, at.depth, at.y, box.y0) *
      this.clearOfRider({ ...box, y1: at.y }, at.depth);
    if (a <= 0.02) return;
    const hidden = this.covered(f, at.x, at.depth, box.y0);
    const face: Face = { ...box, priority: PRIORITY[kind], depth: at.depth, alpha: hidden ? 0 : a };
    this.faces.push(face);
    if (kind === 'light' && !hidden) this.drawnLights++;
    if (kind === 'town' && !hidden) this.drawnSigns++;
    if (kind === 'street' && !hidden) this.drawnJunctions++;
    if (kind === 'sight' && !hidden) this.count('plate');
    this.stand(at.x, at.depth, () => {
      const show = hidden ? a : face.alpha;
      if (show <= 0.02) return;
      this.ctx.globalAlpha = show;
      draw();
      this.ctx.globalAlpha = 1;
      if (!hidden) this.note('standing', kind, id, box, at.depth, show);
      else this.note('hidden', kind, id, box, at.depth, show);
    });
  }

  private textWidth(font: string, text: string): number {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = font;
      w = this.ctx.measureText(text).width;
      if (this.widths.size > 500) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }

  /** A plate with a text on one or two posts: as large as it is, a little larger far away. */
  private plate(
    f: RoadFrame,
    k: number,
    at: ScreenPoint,
    lat: number,
    alpha: number,
    o: {
      kind: 'town' | 'grade' | 'street' | 'sight';
      text: string;
      textM: number;
      postM: number;
      posts: 1 | 2;
      round: number;
      face: string;
      line: string;
      ink: string;
      fog: FogColours;
      level: number;
      strike?: string;
    },
  ): void {
    const ppm = this.vp.focalPx / at.depth;
    const real = o.textM * ppm;
    const px = legible(real, 9, o.kind === 'town' ? 1.5 : 2);
    const seen = ramp(px, 3, 4.4);
    if (seen <= 0) return;
    const fs = Number.parseFloat(this.signFont.split(' ')[1] ?? '13');
    const scale = px / fs;
    const half = (this.textWidth(this.signFont, o.text) * scale) / 2 + px * 0.6;
    const h = px * 1.75;
    // Drawn larger than it is, it grows away from the road.
    const cx = at.x + Math.sign(lat) * Math.max(0, half - plateHalfM(o.text, o.textM) * ppm);
    const top = at.y - o.postM * ppm - h;
    const box: Box = { x0: cx - half, x1: cx + half, y0: top, y1: top + h };
    this.face(f, o.kind, o.text, k, at, box, alpha * seen, () => {
      const ctx = this.ctx;
      const show = ctx.globalAlpha;
      const w = Math.max(1, 0.08 * ppm);
      ctx.fillStyle = o.fog.posts[o.level]!;
      for (const x of o.posts === 2 ? [cx - half * 0.6, cx + half * 0.6] : [at.x])
        ctx.fillRect(x - w / 2, top + h * 0.5, w, at.y - top - h * 0.5);
      ctx.fillStyle = o.face;
      ctx.strokeStyle = o.line;
      ctx.lineWidth = Math.max(1, px * 0.12);
      ctx.beginPath();
      ctx.roundRect(box.x0, top, half * 2, h, h * o.round);
      ctx.fill();
      ctx.stroke();
      const readable = ramp(px, 5, 6.5);
      if (readable > 0) {
        ctx.globalAlpha = show * readable;
        ctx.save();
        ctx.translate(cx, top + h / 2);
        ctx.scale(scale, scale);
        ctx.font = this.signFont;
        ctx.fillStyle = o.ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(o.text, 0, 1);
        ctx.restore();
        ctx.globalAlpha = show;
      }
      if (o.strike) {
        const m = h * 0.16;
        ctx.beginPath();
        ctx.moveTo(box.x0 + m, top + h - m);
        ctx.lineTo(box.x1 - m, top + m);
        ctx.lineWidth = Math.max(1.25, px * 0.16);
        ctx.strokeStyle = o.strike;
        ctx.stroke();
      }
    });
  }

  /** Town signs on the right verge: the name on entry, struck through on the way out. */
  private townSign(
    f: RoadFrame,
    k: number,
    at: ScreenPoint,
    lat: number,
    alpha: number,
    place: SceneryPlace,
    fog: FogColours,
    level: number,
  ): void {
    const p = this.pal!;
    const exit = place.exit === true;
    const ink = level > 2 ? fog.edge[level]! : exit ? p.ink : p.townSignInk;
    this.plate(f, k, at, lat, alpha, {
      kind: 'town',
      text: place.name,
      textM: TEXT_M.town,
      postM: 1.5,
      posts: 2,
      round: 0.12,
      face: exit ? fog.signEnd[level]! : fog.townSign[level]!,
      line: ink,
      ink,
      fog,
      level,
      ...(exit ? { strike: level <= 2 ? p.lampRed : ink } : {}),
    });
  }

  private trafficLight(
    f: RoadFrame,
    k: number,
    at: ScreenPoint,
    phase: LightPhase,
    alpha: number,
    fog: FogColours,
    level: number,
  ): void {
    const p = this.pal!;
    const ppm = this.vp.focalPx / at.depth;
    // A little larger than life, and larger still far away to tell red from green.
    const r = legible(0.17 * ppm, 2.2, 2.4);
    const hw = r * 1.55;
    const hh = r * 7.4;
    const foot = 2.1 * ppm;
    const top = at.y - foot - hh;
    const box: Box = { x0: at.x - hw, x1: at.x + hw, y0: top, y1: top + hh };
    this.face(f, 'light', phase, k, at, box, alpha * ramp(r, 0.45, 0.8), () => {
      const ctx = this.ctx;
      const show = ctx.globalAlpha;
      const postW = Math.max(1, 0.12 * ppm);
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - postW / 2, top + hh * 0.5, postW, at.y - top - hh * 0.5);
      ctx.fillStyle = fog.lamp[level]!;
      ctx.beginPath();
      ctx.roundRect(at.x - hw, top, hw * 2, hh, r * 0.7);
      ctx.fill();
      if (p.dark) {
        ctx.strokeStyle = fog.posts[level]!;
        ctx.lineWidth = Math.max(0.75, r * 0.18);
        ctx.stroke();
      }
      const lamps: [string, boolean][] = [
        [p.lampRed, phase === 'red' || phase === 'red-amber'],
        [p.lampAmber, phase === 'amber' || phase === 'red-amber'],
        [p.lampGreen, phase === 'green'],
      ];
      lamps.forEach(([colour, on], i) => {
        const y = top + r * (1.35 + i * 2.35);
        if (on) {
          ctx.globalAlpha = 0.22 * show;
          ctx.fillStyle = colour;
          ctx.beginPath();
          ctx.arc(at.x, y, r * 2.1, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = show;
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
    f: RoadFrame,
    k: number,
    at: ScreenPoint,
    kind: 'level_crossing' | 'roundabout',
    alpha: number,
    fog: FogColours,
    level: number,
  ): void {
    const dark = this.pal!.dark;
    const ppm = this.vp.focalPx / at.depth;
    const r = legible(0.48 * ppm, 5, 2.2);
    const cy = at.y - 1.7 * ppm - r;
    const box: Box = { x0: at.x - r, x1: at.x + r, y0: cy - r, y1: cy + r };
    this.face(f, 'warning', kind, k, at, box, alpha * ramp(r, 1.2, 2), () => {
      const ctx = this.ctx;
      const postW = Math.max(1, 0.09 * ppm);
      ctx.fillStyle = fog.posts[level]!;
      ctx.fillRect(at.x - postW / 2, cy, postW, at.y - cy);
      ctx.lineCap = 'butt';
      if (kind === 'roundabout') {
        ctx.beginPath();
        ctx.arc(at.x, cy, r, 0, TAU);
        ctx.fillStyle = dark ? fog.sign[level]! : fog.lamp[level]!;
        ctx.fill();
        ctx.strokeStyle = dark ? this.pal!.ink : fog.sign[level]!;
        if (dark) {
          ctx.lineWidth = Math.max(0.75, r * 0.1);
          ctx.stroke();
        }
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

  /** How much of something that must not be cut shows over the crest in front of it, 0 … 1. */
  private crestShare(k: number, depth: number, footY: number, topY: number): number {
    const crest = this.strip.crestAt(k, depth);
    if (footY <= crest + 0.5) return 1;
    return ramp((crest - topY) / Math.max(1, footY - topY), 0.6, 0.85);
  }

  /** Runs `draw` clipped to above the crest line when the object's base is hidden. */
  private clipped(k: number, depth: number, baseY: number, topY: number, draw: () => void): void {
    const crest = this.strip.crestAt(k, depth);
    if (baseY <= crest + 0.5) {
      draw();
      return;
    }
    if (topY >= crest) return; // entirely behind the crest
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.w, crest);
    ctx.clip();
    draw();
    ctx.restore();
  }

  private tree(
    k: number,
    at: ScreenPoint,
    size: number,
    cypress: boolean,
    colour: string,
    trunk = colour,
  ): void {
    const ctx = this.ctx;
    const ppm = this.vp.focalPx / at.depth;
    const x = at.x;
    const y = at.y;
    const height = (cypress ? 9 : 7) * size * ppm;
    this.clipped(k, at.depth, y, y - height, () => {
      ctx.fillStyle = trunk;
      if (cypress) {
        const half = 1.1 * size * ppm;
        const tw = Math.max(1, 0.3 * size * ppm);
        const foot = y - height * 0.07;
        ctx.fillRect(x - tw / 2, foot - 1, tw, y - foot + 1);
        ctx.fillStyle = colour;
        ctx.beginPath();
        ctx.moveTo(x, y - height);
        ctx.bezierCurveTo(x + half * 1.2, y - height * 0.62, x + half, foot, x, foot);
        ctx.bezierCurveTo(x - half, foot, x - half * 1.2, y - height * 0.62, x, y - height);
      } else {
        const cr = 2.2 * size * ppm;
        const cy = y - height + cr;
        const tw = Math.max(1, 0.35 * size * ppm);
        ctx.fillRect(x - tw / 2, cy, tw, y - cy);
        ctx.fillStyle = colour;
        ctx.beginPath();
        ctx.moveTo(x + cr, cy);
        ctx.arc(x, cy, cr, 0, TAU);
        ctx.moveTo(x - cr * 0.45 + cr * 0.75, cy + cr * 0.45);
        ctx.arc(x - cr * 0.45, cy + cr * 0.45, cr * 0.75, 0, TAU);
      }
      ctx.fill();
    });
  }

  // ─────────── riders ───────────

  /**
   * The riders of a simulated group, in coloured jerseys, each at its place in the order; one
   * label for all of them. Nobody is drawn over the own rider: whoever is behind in the same
   * line is not in the picture, and whoever comes up beside fades in.
   */
  private passingGroup(f: RoadFrame, g: GroupSceneFrame, fog: FogColours): void {
    const { strip, ctx } = this;
    const d = f.camera.distanceM;
    let label: { x: number; headY: number; depth: number } | null = null;
    let top = Infinity;
    for (const r of g.riders) {
      if (r.gapM > ROADSIDE_FAR_M || r.gapM <= NEAR_GAP_M[0]) continue;
      const lat = ROAD.riderBaseM + drawnSideM(r.sideM);
      const beside = Math.abs(lat - f.riderX);
      if (r.gapM < 1.5 && beside < 0.8) continue;
      const k = strip.pointAt(this.vp, f.camera, d + r.gapM, lat, 0, this.a);
      if (k === 0) continue;
      const { x, y, depth } = this.a;
      const ppm = this.vp.focalPx / depth;
      const tall = ppm * r.size;
      const headY = y - 1.62 * tall;
      if (x < -ppm || x > this.w + ppm || strip.hiddenAt(k, headY, depth)) continue;
      const box: Box = { x0: x - 0.45 * ppm, x1: x + 0.45 * ppm, y0: headY, y1: y };
      const alpha =
        g.alpha *
        ramp(r.gapM, NEAR_GAP_M[0], NEAR_GAP_M[1]) *
        (r.gapM < 1.5
          ? this.clearOfRider({ ...box, x0: x - 0.32 * ppm, x1: x + 0.32 * ppm }, depth)
          : 1);
      if (alpha <= 0.02) continue;
      const level = fogLevel(depth, FOG_LEVELS);
      const grey = fog.ghost[level]!;
      const coat = fog.bodies[r.jersey]!;
      const colours: RiderColours = {
        tyre: fog.live.tyre[level]!,
        frame: grey,
        frameFar: grey,
        shorts: fog.live.tyre[level]!,
        skin: fog.skins[r.skin]![level]!,
        helmet: r.helmet === r.jersey ? coat.shade[level]! : fog.bodies[r.helmet]!.body[level]!,
        shoe: grey,
        jersey: coat.body[level]!,
        jerseyShade: coat.shade[level]!,
      };
      const across = Math.sin(strip.rel[k]!);
      this.stand(x, depth, () => {
        ctx.globalAlpha = alpha;
        this.clipped(k, depth, y, headY, () => {
          if (strip.turned && Math.abs(across) > 0.55)
            this.riderFromSide(x, y, tall, across, r.crank, colours);
          else this.riderFromBehind(x, y, tall, 0, r.crank, 0, 0, colours, false);
        });
        ctx.globalAlpha = 1;
        this.note('standing', 'group', g.kind, box, depth, alpha);
      });
      // Over the front rider, and clear of the heads behind them.
      if (r.gapM > 2 && alpha > 0.5) {
        if (!label && !this.covered(f, x, depth, headY)) label = { x, headY, depth };
        if (label && Math.abs(x - label.x) < 1.2 * ppm) top = Math.min(top, headY);
      }
    }
    if (label)
      this.nameOver(label.x, Math.min(top, label.headY) - 4, label.depth, g.label, false, true);
  }

  private others(f: RoadFrame, fog: FogColours): void {
    const { strip, ctx } = this;
    const d = f.camera.distanceM;
    const p = this.pal!;
    for (const o of f.others) {
      const coming = o.oncoming ?? null;
      const gapM = coming ? coming.aheadM : o.gapM;
      if (!(gapM > (coming ? -PAST_M : 1.5)) || gapM > ROADSIDE_FAR_M) continue;
      // While the rider is turning round nobody comes the other way (docs/rendering.md).
      if (coming && f.camera.round) continue;
      const lat = coming ? oncomingLateralM(o.id, coming) : otherLateralM(o.id);
      const k = strip.pointAt(this.vp, f.camera, d + gapM, lat, 0, this.a);
      if (k === 0) continue;
      const { x, y, depth } = this.a;
      const ppm = this.vp.focalPx / depth;
      const level = fogLevel(depth, FOG_LEVELS);
      const headY = y - 1.62 * ppm;
      if (strip.hiddenAt(k, headY, depth) || x < -ppm || x > this.w + ppm) continue;
      const g = fog.ghost[level]!;
      const kit = fog.friends[o.stale ? fog.friends.length - 1 : friendKits.of(o.id)]!;
      const dark = fog.live.tyre[level]!;
      const colours: RiderColours = o.ghost
        ? {
            tyre: g,
            frame: g,
            frameFar: g,
            shorts: g,
            skin: g,
            helmet: g,
            shoe: g,
            jersey: p.accent,
            jerseyShade: p.accent,
          }
        : {
            tyre: dark,
            frame: g,
            frameFar: g,
            shorts: dark,
            skin: fog.friendSkin[level]!,
            helmet: kit.shade[level]!,
            shoe: g,
            jersey: kit.body[level]!,
            jerseyShade: kit.shade[level]!,
          };
      const across = Math.sin(strip.rel[k]!) * (coming ? -1 : 1);
      const box: Box = { x0: x - 0.5 * ppm, x1: x + 0.5 * ppm, y0: headY, y1: y };
      const alpha =
        (o.ghost ? GHOST_ALPHA : 1) *
        (coming
          ? oncomingAlpha(coming) *
            (gapM < 30 ? this.otherLane(f) : 1) *
            this.clearOfRider(box, depth)
          : 1);
      if (alpha <= 0.02) continue;
      this.stand(x, depth, () => {
        ctx.globalAlpha = alpha;
        this.clipped(k, depth, y, headY, () => {
          // On a road that runs across the view (past a turn) one sees them from the side.
          if (strip.turned && Math.abs(across) > 0.55)
            this.riderFromSide(x, y, ppm, across, o.crank, colours);
          else if (coming && ridesAcross(coming))
            this.riderFromSide(x, y, ppm, -1, o.crank, colours);
          else if (coming) this.riderFromFront(x, y, ppm, o.crank, colours);
          else this.riderFromBehind(x, y, ppm, 0, o.crank, 0, 0, colours, false);
        });
        ctx.globalAlpha = 1;
        const kind = (o.ghost ? 'ghost' : 'rider') + (coming ? ' oncoming' : '');
        this.note('standing', kind, o.id, box, depth, alpha);
        if (o.fx)
          drawRiderFx(
            ctx,
            p,
            o.fx,
            x,
            y - 0.9 * ppm,
            ppm * 0.8,
            f.powerUps?.timeS ?? 0,
            f.reducedMotion,
            true,
          );
      });
      // Right beside the rider a name would only flash by.
      if (coming && (gapM < 7 || alpha < 0.3)) continue;
      if (this.covered(f, x, depth, headY)) continue;
      const text = coming
        ? o.name
        : o.ghost
          ? `${o.name} · ${Math.round(o.gapM)} m`
          : o.gapM >= 100
            ? `${o.name} · ${f.hideGaps ? '?' : `${Math.round(o.gapM)} m`}`
            : o.name;
      this.nameOver(x, headY - (o.fx ? Math.max(6, 0.45 * ppm) : 4), depth, text, o.stale);
    }
  }

  /** How free the other lane is beside the rider (0 … 1): the team car comes up there. */
  private otherLane(f: RoadFrame): number {
    const supply = f.powerUps?.rumble?.supply ?? -1;
    return supply < 0 ? 1 : 1 - Math.min(clamp01(supply / 0.2), clamp01((1 - supply) / 0.18));
  }

  /** A name over someone's head; `inView`: moved in from the edges of the picture. */
  private nameOver(
    at: number,
    bottom: number,
    depth: number,
    text: string,
    stale: boolean,
    inView = false,
  ): void {
    const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
    const half = this.textWidth(this.nameFont, text) / 2 + 3;
    const x = inView ? Math.max(half + 6, Math.min(this.w - half - 6, at)) : at;
    {
      // Close behind someone, the name rises over the rider's own head.
      const over = ramp(Math.max(x - half - this.own.x1, this.own.x0 - x - half), 10, 0);
      bottom -= over * Math.max(0, bottom - (this.own.y0 - 3));
      // Over a light and over the names of nearer riders, as far as they are in its way.
      // No higher than two names, or a pack would build a tower: then the nearest ones stay.
      const top = bottom - 2.4 * (fs + 11);
      for (const box of this.faces) {
        if (box.priority > PRIORITY.light + 0.5 || box.alpha <= 0.02) continue;
        const beside = ramp(gapAcross(box, x - half, x + half), 8, 0);
        const level = ramp(box.y1 - (bottom - fs - 2), -8, 0) * ramp(bottom - box.y0, -8, 0);
        const lift = beside * level * box.alpha * Math.max(0, bottom - (box.y0 - 8));
        bottom = Math.max(top, bottom - lift);
      }
      const name = {
        x0: x - half,
        x1: x + half,
        y0: bottom - fs - 2,
        y1: bottom + 1,
        priority: PRIORITY.light + 0.5,
        depth,
        alpha: 1,
        text,
        x,
        stale,
      };
      this.faces.push(name);
      this.names.push(name);
    }
  }

  /** Names above the heads; one that would run into a nearer one, or a light, gives way. */
  private drawNames(p: ScenePalette): void {
    const ctx = this.ctx;
    ctx.font = this.nameFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    for (const l of this.names) {
      if (l.alpha <= 0) continue;
      ctx.globalAlpha = l.alpha;
      ctx.strokeStyle = p.surface;
      ctx.strokeText(l.text, l.x, l.y1 - 1);
      ctx.fillStyle = l.stale ? p.ink3 : p.ink2;
      ctx.fillText(l.text, l.x, l.y1 - 1);
      this.note('label', 'name', l.text, l, 0, l.alpha);
    }
    ctx.globalAlpha = 1;
  }

  /** The team car: overtakes on the left, hands the items up beside the rider, drops back. */
  private teamCar(f: RoadFrame, pu: PowerUpSceneFrame, p: ScenePalette): void {
    const c = pu.rumble!;
    const t = c.supply;
    const inT = f.reducedMotion ? 1 : clamp01(t / 0.2);
    const outT = f.reducedMotion ? 0 : clamp01((t - 0.82) / 0.18);
    // Always ahead of the rider's wheel, so that it stands behind them in the picture.
    const ahead = 2.6 - 1.2 * (1 - inT) * (1 - inT) - 1.2 * outT * outT;
    const d = f.camera.distanceM;
    const lat = Math.min(-1.05, f.riderX - 2.3);
    if (this.strip.pointAt(this.vp, f.camera, d + ahead, lat, 0, this.b) === 0) return;
    const { x, y, depth } = this.b;
    const w = (1.75 * this.vp.focalPx) / depth;
    const alpha = Math.min(inT, 1 - outT);
    this.stand(x, depth, () => {
      this.ctx.globalAlpha = alpha;
      drawTeamCarBehind(this.ctx, p, x, y, w, f.reducedMotion ? 0.5 : t, c.supplyKinds);
      this.ctx.globalAlpha = 1;
      const box = { x0: x - w / 2, x1: x + w / 2, y0: y - w, y1: y };
      this.note('standing', 'car', 'team', box, depth, alpha);
    });
  }

  /** Another rider on a road that runs across the view: from the side, `across` = sin(angle). */
  private riderFromSide(
    x: number,
    y: number,
    ppm: number,
    across: number,
    crank: number,
    c: RiderColours,
  ): void {
    const ctx = this.ctx;
    const pose = this.pose;
    computePose(pose, crank, 0, 0, 0);
    const k = ppm * this.dpr;
    ctx.setTransform(k * across, 0, 0, -k, x * this.dpr, y * this.dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const r = 0.336;
    // Two wheels, the frame between them, and the rider of the side view in flat shapes.
    ctx.strokeStyle = c.tyre;
    ctx.lineWidth = 0.05;
    for (const wx of [-0.5, 0.5]) {
      ctx.beginPath();
      ctx.arc(wx, r, r - 0.025, 0, TAU);
      ctx.stroke();
    }
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(-0.5, r);
    ctx.lineTo(pose.hip.x, pose.hip.y - 0.12);
    ctx.lineTo(-0.06, 0.28);
    ctx.lineTo(0.38, 0.82);
    ctx.lineTo(0.5, r);
    ctx.moveTo(-0.5, r);
    ctx.lineTo(-0.06, 0.28);
    ctx.stroke();
    for (let i = 0; i < 2; i++) {
      const knee = pose.knee[i]!;
      const ankle = pose.ankle[i]!;
      this.capsule(pose.hip.x, pose.hip.y, knee.x, knee.y, 0.085, 0.06, c.shorts);
      this.capsule(knee.x, knee.y, ankle.x, ankle.y, 0.055, 0.04, c.skin);
    }
    this.capsule(pose.hip.x, pose.hip.y, pose.shoulder.x, pose.shoulder.y, 0.12, 0.13, c.jersey);
    this.capsule(pose.shoulder.x, pose.shoulder.y, pose.hand.x, pose.hand.y, 0.05, 0.04, c.skin);
    ctx.fillStyle = c.helmet;
    ctx.beginPath();
    ctx.ellipse(pose.head.x, pose.head.y + 0.02, 0.14, 0.11, 0, 0, TAU);
    ctx.fill();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private localRider(f: RoadFrame): void {
    const k = this.strip.pointAt(this.vp, f.camera, f.camera.distanceM, f.riderX, 0, this.a);
    if (k === 0) return;
    const ppm = this.vp.focalPx / this.a.depth;
    this.note('rider', 'rider', 'own', this.own, this.a.depth);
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
      // The tyre squashed wide where it meets the road, marked in the colour of a hit.
      ctx.beginPath();
      ctx.ellipse(0, 0.075, 0.17, 0.075, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = this.pal!.attack;
      ctx.lineWidth = 0.03;
      ctx.stroke();
    }
    if (damage?.chain) {
      // The chain off the chainring, hanging loose on the right and flapping.
      const flap = damage.reduced ? 0.3 : Math.sin(damage.timeS * 6.5);
      ctx.beginPath();
      ctx.moveTo(0.06, r + 0.05);
      ctx.bezierCurveTo(0.34 + flap * 0.06, r + 0.02, 0.36 + flap * 0.1, 0.04, 0.16, 0.05);
      ctx.quadraticCurveTo(0.08, 0.08, 0.06, r - 0.12);
      ctx.strokeStyle = this.pal!.surface;
      ctx.lineWidth = 0.062;
      ctx.stroke();
      ctx.strokeStyle = this.pal!.attack;
      ctx.lineWidth = 0.034;
      ctx.lineCap = 'butt';
      ctx.setLineDash([0.036, 0.014]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineCap = 'round';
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

  /**
   * Bike and rider seen from the front, coming towards the lens: the same figure as from behind,
   * with what is nearest drawn last. The chest over the legs, the arms reaching forward over it to
   * the bar, the face under the edge of the helmet, and the whole front wheel in its fork.
   */
  private riderFromFront(x: number, y: number, ppm: number, crank: number, c: RiderColours): void {
    const ctx = this.ctx;
    const pose = this.pose;
    computePose(pose, crank, 0, 0, 0);
    const k = ppm * this.dpr;
    ctx.setTransform(k, 0, 0, -k, x * this.dpr, y * this.dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const r = 0.336;
    const hipY = pose.hip.y;
    const shoulderY = pose.shoulder.y - 0.02;
    const barY = pose.hand.y + 0.04;
    const headY = Math.max(pose.head.y, shoulderY + 0.06) - 0.03;

    // Legs: their right foot (index 0) is on the left of the picture. The knees come forward.
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const knee = pose.knee[i]!;
      const ankle = pose.ankle[i]!;
      const ax = side * 0.115;
      this.capsule(side * 0.13, knee.y, ax, ankle.y, 0.056, 0.036, c.skin);
      this.capsule(side * 0.1, hipY - 0.02, side * 0.13, knee.y + 0.03, 0.085, 0.068, c.shorts);
      // The toe of the shoe, longer than the heel from behind.
      ctx.fillStyle = c.shoe;
      ctx.beginPath();
      ctx.ellipse(ax, ankle.y - 0.045, 0.045, 0.062, 0, 0, TAU);
      ctx.fill();
    }

    // The chest: broad shoulders, and below them the belly in their shade.
    const chest = (top: number, half: number, foot: number, colour: string): void => {
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.moveTo(-half + 0.03, top + 0.02);
      ctx.quadraticCurveTo(0, top + 0.1, half - 0.03, top + 0.02);
      ctx.quadraticCurveTo(half + 0.03, top - 0.05, half - 0.035, top - 0.16);
      ctx.quadraticCurveTo(half * 0.62, foot, 0, foot);
      ctx.quadraticCurveTo(-half * 0.62, foot, -half + 0.035, top - 0.16);
      ctx.quadraticCurveTo(-half - 0.03, top - 0.05, -half + 0.03, top + 0.02);
      ctx.closePath();
      ctx.fill();
    };
    // (The ghost is see-through and of one colour: one shape, or the two would show as a stain.)
    const plain = c.jerseyShade === c.jersey;
    if (!plain) chest(shoulderY - 0.1, 0.185, hipY - 0.1, c.jerseyShade);
    chest(shoulderY, 0.215, hipY + (plain ? -0.04 : 0.06), c.jersey);

    // Front wheel, edge-on, between the blades of its fork.
    ctx.fillStyle = c.tyre;
    ctx.beginPath();
    ctx.ellipse(0, r, 0.032, r, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = 0.026;
    ctx.beginPath();
    ctx.moveTo(-0.052, r);
    ctx.quadraticCurveTo(-0.055, 2 * r, 0, 2 * r + 0.05);
    ctx.quadraticCurveTo(0.055, 2 * r, 0.052, r);
    ctx.stroke();
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(0, 2 * r + 0.05);
    ctx.lineTo(0, barY - 0.01);
    ctx.stroke();
    // The bar with its drops.
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(-0.22, barY - 0.13);
    ctx.quadraticCurveTo(-0.235, barY, -0.19, barY);
    ctx.lineTo(0.19, barY);
    ctx.quadraticCurveTo(0.235, barY, 0.22, barY - 0.13);
    ctx.stroke();

    // Arms reaching forward: sleeves, bare forearms, hands on the hoods.
    for (const side of [-1, 1]) {
      const ex = side * 0.26;
      const ey = (shoulderY + barY) / 2 - 0.01;
      this.capsule(ex, ey, side * 0.205, barY + 0.03, 0.041, 0.035, c.skin);
      this.capsule(side * 0.19, shoulderY - 0.03, ex, ey, 0.056, 0.046, c.jerseyShade);
      ctx.fillStyle = c.shoe;
      ctx.beginPath();
      ctx.ellipse(side * 0.205, barY + 0.025, 0.036, 0.048, 0, 0, TAU);
      ctx.fill();
    }

    // The face below the edge of the helmet, with dark glasses.
    ctx.fillStyle = c.skin;
    ctx.beginPath();
    ctx.ellipse(0, headY - 0.035, 0.074, 0.1, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = c.helmet;
    ctx.beginPath();
    ctx.ellipse(0, headY + 0.025, 0.112, 0.1, 0, 0, Math.PI);
    ctx.quadraticCurveTo(0, headY + 0.06, 0.112, headY + 0.025);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = c.tyre;
    ctx.beginPath();
    ctx.roundRect(-0.072, headY - 0.035, 0.144, 0.045, 0.02);
    ctx.fill();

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
    const { ctx, strip } = this;
    const d = f.camera.distanceM;
    const inner = 0.2;
    const outer = ROAD.halfWidthM - 0.15;
    for (const g of pu.gates) {
      if (g < 0.5 || g > GATE_DRAW_M) continue;
      const s = d + g;
      const kL = strip.pointAt(this.vp, f.camera, s, inner, 0, this.a);
      const kR = strip.pointAt(this.vp, f.camera, s, outer, 0, this.b);
      if (kL === 0 || kR === 0) continue;
      const { x: ax, y: ay, depth } = this.a;
      const { x: bx, y: by } = this.b;
      const ppm = this.vp.focalPx / depth;
      const hgt = 3.1 * ppm;
      if (hgt < 2) continue;
      const fade =
        Math.max(0.25, 1 - depth / (GATE_DRAW_M * 1.1)) * ramp(g, GATE_DRAW_M, GATE_DRAW_M - 25);
      // The rider passes under it: it is gone before it could cover them.
      const alpha = (pu.holding ? 0.45 : 1) * fade * ramp(g, 0.5, 2);
      const top = Math.min(ay, by) - hgt;
      this.stand((ax + bx) / 2, depth, () => {
        this.note(
          'standing',
          'gate',
          String(Math.round(s)),
          { x0: ax, x1: bx, y0: top, y1: ay },
          depth,
          alpha,
        );
        this.clipped(kL, depth, ay, top - hgt * 0.4, () => {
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
          const arch = (): void => {
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax, ay - hgt);
            ctx.quadraticCurveTo(mx, archTop - hgt * 0.18, bx, by - hgt);
            ctx.lineTo(bx, by);
          };
          ctx.fillStyle = grad;
          arch();
          ctx.fill();
          // Posts and arch.
          ctx.strokeStyle = p.boost;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.lineWidth = Math.max(1.25, 0.09 * ppm);
          arch();
          ctx.stroke();
          ctx.restore();
        });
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
    const { x, y, depth } = this.a;
    const ppm = this.vp.focalPx / depth;
    this.stand(x, depth, () => {
      this.ctx.globalAlpha = 0.3;
      const colours = { ...this.ghost!, jersey: fog.ghostJersey[0]! };
      this.riderFromBehind(x, y, ppm, f.lean, f.crank + 1.3, 0, f.tuck, colours, false);
      this.ctx.globalAlpha = 1;
    });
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
   * the right verge (further out where something else stands), at shoulder height, fading with
   * distance.
   */
  private feedBagsAhead(
    f: RoadFrame,
    pu: PowerUpSceneFrame,
    p: ScenePalette,
    roadside: Roadside,
  ): void {
    const { ctx, strip } = this;
    const d = f.camera.distanceM;
    const hookL = ROAD.riderBaseM + 0.75;
    for (const g of pu.gates) {
      if (g < 0.5 || g > GATE_DRAW_M) continue;
      const s = d + g;
      const postL = roadside.freeBeside(routeDistance(f.track, s), ROAD.halfWidthM + 0.45, 0.2);
      const kBase = strip.pointAt(this.vp, f.camera, s, postL, 0, this.a);
      const kTop = strip.pointAt(this.vp, f.camera, s, postL, 1.85, this.b);
      const kHook = strip.pointAt(this.vp, f.camera, s, hookL, 1.6, this.c);
      if (kBase === 0 || kTop === 0 || kHook === 0) continue;
      const { x: ax, y: ay, depth } = this.a;
      const { x: bx, y: by } = this.b;
      const { x: hx, y: hy } = this.c;
      const ppm = this.vp.focalPx / depth;
      if (ppm * 1.85 < 3) continue;
      const fade =
        Math.max(0.3, 1 - depth / (GATE_DRAW_M * 1.1)) * ramp(g, GATE_DRAW_M, GATE_DRAW_M - 25);
      const box: Box = { x0: hx - 0.25 * ppm, x1: ax, y0: by, y1: hy + 0.5 * ppm };
      const alpha = (pu.holding ? 0.45 : 1) * fade * this.clearOfRider(box, depth);
      this.stand(hx, depth, () => {
        this.note('standing', 'bag', String(Math.round(s)), box, depth, alpha);
        this.clipped(kBase, depth, ay, by, () => {
          ctx.save();
          ctx.globalAlpha = alpha;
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
          const swing = f.reducedMotion ? 0 : Math.sin(pu.timeS * 1.6 + g) * 0.07;
          drawFeedBag(ctx, p, hx, hy, 0.48 * ppm, swing);
          ctx.restore();
        });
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
      if (kC === 0 || kL === 0 || kF === 0 || strip.hiddenAt(kC, this.a.y, this.a.depth)) continue;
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
        if (strip.hiddenAt(k1, this.c.y, this.c.depth)) continue;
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
      if (
        k !== 0 &&
        !this.strip.hiddenAt(k, this.a.y - 1.6 * (this.vp.focalPx / this.a.depth), this.a.depth)
      ) {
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

  // ─────────── quick events (docs/events.md) ───────────

  /** What lies flat on the road: a pothole, a branch, a sprint line, the lights of a car. */
  private eventOnRoad(f: RoadFrame, e: EventSceneFrame, p: ScenePalette): void {
    const { ctx, strip } = this;
    const d = f.camera.distanceM;
    const glow = headlights(e);
    if (glow > 0) {
      // Its light on the other lane, from behind the camera, fading out ahead.
      ctx.save();
      ctx.fillStyle = p.lampAmber;
      for (let m = -2.6; m < 18; m += 1.6) {
        const out = (m + 2.6) / 20.6;
        ctx.globalAlpha = glow * (1 - out) * (p.dark ? 0.3 : 0.42);
        ctx.beginPath();
        this.quad(f, d + m, d + m + 1.6, -1.65 - 0.9 - out * 0.5, -1.65 + 0.9 + out * 0.5);
        ctx.fill();
      }
      ctx.restore();
    }
    if (e.atM === null) return;
    const ahead = e.atM - d;
    if (ahead < -3 || ahead > GATE_DRAW_M) return;
    if (e.kind === 'townSprint') {
      // A chequered line across the road at the sign.
      ctx.save();
      const n = 10;
      for (const row of [0, 1])
        for (let i = 0; i < n; i++) {
          const from = -ROAD.halfWidthM + (i * 2 * ROAD.halfWidthM) / n;
          ctx.beginPath();
          const s = e.atM + row * 0.6;
          this.quad(f, s, s + 0.6, from, from + (2 * ROAD.halfWidthM) / n);
          ctx.fillStyle = (i + row) % 2 ? p.tyre : p.surface;
          ctx.fill();
        }
      ctx.restore();
      return;
    }
    if (e.kind !== 'pothole' && e.kind !== 'branch') return;
    const lat = ROAD.riderBaseM;
    const k = strip.pointAt(this.vp, f.camera, e.atM, lat, 0, this.a);
    const kF = strip.pointAt(this.vp, f.camera, e.atM + 0.45, lat, 0, this.b);
    if (k === 0 || kF === 0 || strip.hiddenAt(k, this.a.y, this.a.depth)) return;
    const ppm = this.vp.focalPx / this.a.depth;
    const alpha = ramp(ahead, -3, -1.5);
    const rx = 0.78 * ppm;
    const ry = Math.max(1, Math.abs(this.a.y - this.b.y));
    ctx.save();
    ctx.globalAlpha = alpha;
    // A ring round it, to be found in good time.
    if (e.phase === 'announce' || e.phase === 'act') {
      const beat = f.reducedMotion ? 0.5 : (e.t * 1.4) % 1;
      ctx.strokeStyle = p.attack;
      ctx.lineWidth = Math.max(1.5, 0.07 * ppm);
      ctx.beginPath();
      ctx.ellipse(this.a.x, this.a.y, rx * (1.5 + beat * 0.5), ry * (1.7 + beat * 0.6), 0, 0, TAU);
      ctx.stroke();
    }
    if (e.kind === 'pothole') drawPothole(ctx, p, this.a.x, this.a.y, rx, ry);
    else drawBranch(ctx, p, this.a.x, this.a.y, ppm);
    ctx.restore();
    const h = e.kind === 'branch' ? 0.55 * ppm : ry;
    const box = { x0: this.a.x - rx, x1: this.a.x + rx, y0: this.a.y - h, y1: this.a.y + ry };
    this.note('surface', 'event', e.kind, box, this.a.depth, alpha);
  }

  /** Whoever comes with an event, at their place in the picture's depth. */
  private eventStanding(f: RoadFrame, e: EventSceneFrame, p: ScenePalette, fog: FogColours): void {
    const d = f.camera.distanceM;
    const reduced = f.reducedMotion;
    const timeS = f.timeS ?? 0;
    switch (e.kind) {
      case 'dog': {
        const bottle = e.phase === 'missed';
        this.actor(f, e, dogAt(e, reduced), 0.35, 1, (x, y, ppm) =>
          drawDog(this.ctx, p, x, y, ppm, timeS, reduced, bottle),
        );
        return;
      }
      case 'tractor': {
        const smoke = e.phase === 'missed' ? e.t : -1;
        const at = tractorAt(e, reduced);
        this.actor(f, e, at, TRACTOR.halfM, TRACTOR.heightM, (x, y, ppm) =>
          drawTractor(this.ctx, p, x, y, ppm, timeS, reduced, smoke),
        );
        return;
      }
      case 'car': {
        const at = carAt(e, reduced);
        if (at) this.car(f, d + at.aheadM, at.lat, at.alpha, 0.3, false, 'event', fog);
        return;
      }
      case 'cow': {
        const at = cowAt(e, d);
        if (!at) return;
        // This seed is the pale one with patches, its head up: a cow at first sight.
        const cow: Animal = { species: 'cow', atM: 0, lat: at.lat, seed: 0.71 };
        this.actor(f, e, at, 1.4, 1.6, (x, y, ppm) =>
          drawAnimal(this.ctx, cow, x, y, ppm, {
            sheep: p.sheep,
            hide: p.hide,
            hideDark: p.hideDark,
          }),
        );
        return;
      }
      case 'crossing': {
        if (e.atM === null) return;
        const angle = boomAngle(e, reduced);
        const lit = reduced ? null : Math.floor(e.t * 2.4) % 2 === 0 ? 0 : 1;
        for (const side of [-1, 1] as const) {
          const at = {
            aheadM: e.atM - d,
            lat: side * (ROAD.halfWidthM + 0.55),
            alpha: ramp(e.atM - d, 0.6, 2.4),
          };
          // Its own box is the post; the boom reaches over the lane, always beyond the rider.
          this.actor(f, e, at, 0.4, 2, (x, y, ppm) =>
            drawBoom(this.ctx, p, x, y, ppm, side < 0 ? 1 : -1, 3.3, angle, lit),
          );
        }
        return;
      }
      case 'light': {
        // One of the map is already there; elsewhere the event brings its own.
        if (e.mapped || e.atM === null || e.atM < d + 0.5) return;
        const k = this.strip.pointAt(this.vp, f.camera, e.atM, ROAD.halfWidthM + 0.8, 0, this.a);
        if (k === 0) return;
        const at = { ...this.a };
        this.trafficLight(f, k, at, eventLight(e), 1, fog, fogLevel(at.depth, FOG_LEVELS));
        return;
      }
      case 'townSprint': {
        if (e.phase !== 'missed') return;
        const t = reduced ? 0.6 : e.t;
        const at = { aheadM: 0.6 + 6 * t, lat: 3.35, alpha: 1 - ramp(t, 2.6, 3.6) };
        this.actor(f, e, at, 0.7, 0.8, (x, y, ppm) => drawSnail(this.ctx, p, x, y, 1.2 * ppm));
        return;
      }
      default:
        return;
    }
  }

  /** Somebody or something standing at a place, `halfM` wide to either side. */
  private actor(
    f: RoadFrame,
    e: EventSceneFrame,
    at: Actor,
    halfM: number,
    heightM: number,
    draw: (x: number, y: number, ppm: number) => void,
  ): void {
    if (at.aheadM < -3.4 || at.aheadM > ROADSIDE_FAR_M) return;
    const s = f.camera.distanceM + at.aheadM;
    const k = this.strip.pointAt(this.vp, f.camera, s, at.lat, 0, this.a);
    if (k === 0) return;
    const { x, y, depth } = this.a;
    const ppm = this.vp.focalPx / depth;
    const box: Box = { x0: x - halfM * ppm, x1: x + halfM * ppm, y0: y - heightM * ppm, y1: y };
    if (box.x1 < 0 || box.x0 > this.w) return;
    const alpha = at.alpha * this.clearOfRider(box, depth);
    if (alpha <= 0.02) return;
    this.stand(x, depth, () => {
      this.clipped(k, depth, y, box.y0, () => {
        this.ctx.save();
        this.ctx.globalAlpha = alpha;
        draw(x, y, ppm);
        this.ctx.restore();
      });
      this.note('standing', 'event', e.kind, box, depth, alpha);
    });
  }

  /** Round the rider, but behind them: wind and leaves, a cap in the wind, rays and stars. */
  private eventBehind(f: RoadFrame, e: EventSceneFrame, p: ScenePalette): void {
    const ppm = this.riderPoint(f);
    if (ppm === 0) return;
    const { x, y } = this.c;
    const reduced = f.reducedMotion;
    if (e.kind === 'gust') {
      const strength =
        e.phase === 'announce'
          ? ramp(e.t, 0, 1.5)
          : e.phase === 'act'
            ? 1
            : 1 - ramp(e.t, 0.6, 2.2);
      if (strength > 0) drawGust(this.ctx, p, this.w, this.h, f.timeS ?? 0, strength, reduced);
      if (e.phase === 'missed') {
        const t = reduced ? 0.35 : e.t / 2;
        if (t < 1)
          drawCap(
            this.ctx,
            p,
            x + (0.45 + 2.4 * t) * ppm,
            y - (1.75 + 0.8 * Math.sin(t * 2.4)) * ppm,
            1.3 * ppm,
            t * 9,
            1 - ramp(t, 0.7, 1),
          );
      }
    }
    if (e.phase === 'made' && e.t < (reduced ? 1.5 : 0.9))
      drawRays(this.ctx, p.lampGreen, x, y - 0.95 * ppm, ppm, e.t / 0.9, reduced);
    if (e.phase === 'missed' && (e.kind === 'pothole' || e.kind === 'branch') && e.t < 1.6)
      drawClonk(this.ctx, p, x, y - 0.95 * ppm, ppm, e.t / 1.6, reduced);
  }

  // ─────────── labels ───────────

  /** Gradient now and the next change: a calm label in the top-right corner. */
  private hud(f: RoadFrame, p: ScenePalette): void {
    const ctx = this.ctx;
    const pad = Math.max(8, this.h * 0.03);
    const top = Math.max(pad, f.inset?.right ?? 0);
    ctx.font = this.labelFont;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = p.surface;
    const now = formatGrade(f.gradeLabel);
    ctx.strokeText(now, this.w - pad, top);
    ctx.fillStyle = p.ink;
    ctx.fillText(now, this.w - pad, top);
    if (f.next && f.next.inM >= 50) {
      const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
      ctx.font = this.nameFont;
      const text = `${gradeWord(f.next.gradePercent)} in ${Math.round(f.next.inM / 50) * 50} m`;
      const y = top + fs * 1.9;
      ctx.lineWidth = 3;
      ctx.strokeText(text, this.w - pad, y);
      ctx.fillStyle = p.ink2;
      ctx.fillText(text, this.w - pad, y);
    }
    if (f.waveNote) {
      const fs = Number.parseFloat(this.nameFont.split(' ')[1] ?? '12');
      ctx.font = this.nameFont;
      const y = top + fs * 3.5;
      ctx.lineWidth = 3;
      ctx.strokeText(f.waveNote, this.w - pad, y);
      ctx.fillStyle = p.accent;
      ctx.fillText(f.waveNote, this.w - pad, y);
    }
  }

  private pill(text: string, p: ScenePalette, wash: boolean, inset: number): void {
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
    const y = Math.max(8, this.h * 0.06, inset);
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
