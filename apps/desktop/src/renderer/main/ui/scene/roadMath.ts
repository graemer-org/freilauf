/**
 * Pure maths of the perspective ride scene: the road ahead of the rider is
 * sampled from the route, laid out in a camera-aligned frame (lateral offset
 * from heading change → curves; height from elevation change → hills) and
 * projected through a simple pinhole camera a few metres behind and above
 * the rider. No DOM — unit-tested in node; the canvas layer (roadRender.ts)
 * only fills the quads computed here.
 *
 * Frame: X to the right, Y up, Z forward (into the screen), metres. The
 * rider stands at Z = 0 on the road centre line's reference; the camera sits
 * CAMERA.backM behind and CAMERA.heightM above.
 *
 * Depth follows the road: each metre of route adds max(cos Δ, MIN_FORWARD)
 * metres of depth and sin Δ of lateral offset, where Δ is the road's heading
 * relative to the camera. Depth therefore always grows along the road, so
 * segments can be painted far to near and clipped against hill crests near
 * to far, even through hairpins (which read as the road folding back across
 * the view, farther away).
 *
 * Everything is derived from the route distance and the rider's lateral
 * position only — never from frame timing — and segment boundaries sit on
 * a fixed grid of absolute route distance, so nothing swims or flickers as
 * the rider moves.
 *
 * Turns at junctions (roadTurns.ts) are the exception to "depth always grows": after one the
 * road is laid out as it is, square to the view or even coming back. The strip then has
 * `turned` set, and what hides behind a crest is found by depth instead of by order.
 */
import { drawnHeadings, type RouteTrack } from '@freilauf/routes';
import { arcBoundaries, cameraTurn, type RoadShape, type TurningRound } from './roadTurns';
import { createTrackPoint, meanOver, sampleTrack, type TrackPoint } from './routeSample';

/** Road dimensions in metres. */
export const ROAD = {
  /** Half the asphalt width (a quiet two-lane country road). */
  halfWidthM: 3.1,
  /** Grass/gravel verge beyond the asphalt. */
  vergeM: 1.4,
  /** Edge lines: inset from the asphalt edge, and their width. */
  edgeInsetM: 0.25,
  edgeWidthM: 0.12,
  /** Centre dashes: on / period along the road, and their width. */
  dashM: 3,
  dashPeriodM: 9,
  dashWidthM: 0.12,
  /** Where the rider rides at lateral 0 (centre of the right-hand lane), and the reach either way. */
  riderBaseM: 1.35,
  riderReachM: 1.2,
} as const;

/** Camera placement and lens. */
export const CAMERA = {
  /** Behind the rider, along the road. */
  backM: 4.6,
  /** Above the road at the rider. */
  heightM: 2.05,
  /** Nearest depth projected (anything nearer is clamped). */
  nearM: 0.6,
  /** Hills are drawn this much steeper than they are, so 5 % reads as a hill. */
  elevationExaggeration: 1.8,
  /** Share of the rider's lateral offset the camera follows. */
  followLateral: 0.45,
  /**
   * Share of the road's (exaggerated) slope the camera pitches with: a
   * little, so a long climb does not fill the view, but not much, or the
   * road ahead would look flat (it is the rise over the horizon that reads
   * as a hill).
   */
  pitchFollow: 0.15,
  /** Window the camera heading is averaged over, metres behind / ahead of the rider. */
  yawBehindM: 6,
  yawAheadM: 22,
} as const;

/** Depth gained per metre of road when the road runs sideways or back. */
export const MIN_FORWARD = 0.3;

/** Sampling: [up to this many metres ahead, step] — coarser further out. */
export const ROAD_STEPS: readonly (readonly [number, number])[] = [
  [100, 4],
  [260, 10],
  [520, 20],
];
export const ROAD_BEHIND_M = 3.6;
export const ROAD_FAR_M = 520;

/**
 * Relative heading as laid out: beyond ±90° the road keeps running sideways
 * (and away), so a hairpin reads as the road sweeping off to that side
 * rather than doubling back over itself.
 */
export function laidOut(rel: number): number {
  const lim = Math.PI / 2;
  return rel > lim ? lim : rel < -lim ? -lim : rel;
}

/**
 * On mapped roads the bends are as tight as they are (drawnHeadings in the route package). There
 * a piece of the strip that turns by more than this is cut into shorter ones, of at least this
 * length, and its course is followed in steps of at most this (m), however far away it is.
 */
const TIGHT = { rad: 0.12, leastM: 1.3, followM: 5 } as const;

/** Into how many pieces a part of the road is cut. */
const cuts = (len: number, turn: number): number =>
  Math.max(1, Math.min(Math.floor(len / TIGHT.leastM), Math.ceil(Math.abs(turn) / TIGHT.rad)));

/** Capacity of a strip (boundaries); enough for ROAD_STEPS plus slack. */
const CAPACITY = 256;

export interface Viewport {
  width: number;
  height: number;
  /** Focal length in pixels. */
  focalPx: number;
  /** Optical centre. */
  cx: number;
  /** Screen y of the horizon with the camera level. */
  horizonY: number;
  /** Screen y where the rider's wheel touches the road. */
  riderY: number;
}

/** Lens and horizon for a canvas size: the road fills the bottom, sky the top ~40 %. */
export function viewportFor(width: number, height: number): Viewport {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return {
    width: w,
    height: h,
    focalPx: Math.min(h * 1.25, w * 0.78),
    cx: w / 2,
    horizonY: h * 0.4,
    riderY: h * 0.95,
  };
}

export interface Camera {
  /** Route distance of the rider. */
  distanceM: number;
  /** Heading the camera looks along, radians (unwrapped, like the track). */
  yaw: number;
  /** Upward tilt, radians. */
  pitch: number;
  /** Lateral camera offset from the road reference, metres. */
  x: number;
  /** Rider's elevation, metres. */
  elevationM: number;
  /**
   * Vertical shift of the image, pixels (see anchorCamera): keeps the rider
   * standing at the same height on screen whatever the camera's pitch.
   */
  offsetY: number;
  /** The part of `yaw` that comes from the road's bends, without the turns at junctions. */
  bendYaw?: number;
  /** Set while the rider turns round to ride back the same way. */
  round?: TurningRound | null;
}

function meanOf(from: number, to: number, steps: number, value: (s: number) => number): number {
  let sum = 0;
  for (let i = 0; i < steps; i++) sum += value(from + ((i + 0.5) * (to - from)) / steps);
  return sum / steps;
}

const camScratch = createTrackPoint();
const anchorScratch: ScreenPoint = { x: 0, y: 0, depth: 1 };

/**
 * Camera for a rider at `distanceM`, `lateralM` metres right of the road
 * reference. Heading and pitch are means over a window of road, so the
 * camera turns into a bend smoothly and before the rider does, without any
 * time-based easing (identical frames for identical inputs).
 */
export function cameraFor(
  track: RouteTrack,
  distanceM: number,
  lateralM: number,
  shape: RoadShape | null = null,
  paceM = 12,
): Camera {
  const d = distanceM;
  const bendYaw = shape
    ? meanOf(d - CAMERA.yawBehindM, d + CAMERA.yawAheadM, 8, (s) => shape.bendAt(s))
    : meanOver(track, d - CAMERA.yawBehindM, d + CAMERA.yawAheadM, 8, (p) => p.headingRad);
  const yaw = shape ? bendYaw + cameraTurn(shape, d, paceM) : bendYaw;
  const round = shape?.turningRound(d, paceM) ?? null;
  // While turning round the rider is a little short of where the distance says.
  const at = round ? round.turn.atM + round.shiftM + (round.before ? -round.offM : round.offM) : d;
  const e0 = sampleTrack(track, d - 10, camScratch).elevationM;
  const e1 = sampleTrack(track, d + 30, camScratch).elevationM;
  const slope = ((e1 - e0) / 40) * CAMERA.elevationExaggeration;
  return {
    distanceM: d,
    yaw,
    bendYaw,
    pitch: Math.atan(slope) * CAMERA.pitchFollow,
    x: lateralM * CAMERA.followLateral,
    elevationM: sampleTrack(track, at, camScratch).elevationM,
    offsetY: 0,
    round,
  };
}

/**
 * Shifts the image so the rider's wheel touches the road at `vp.riderY`:
 * pitching the camera then moves the horizon and the road ahead, never the
 * rider (who would otherwise sink out of the frame on a climb).
 */
export function anchorCamera(vp: Viewport, cam: Camera, riderXM: number): void {
  cam.offsetY = 0;
  const p = project(vp, cam, riderXM, 0, 0, anchorScratch);
  cam.offsetY = vp.riderY - p.y;
}

export interface ScreenPoint {
  x: number;
  y: number;
  /** Depth from the camera (≥ nearM); pixels per metre there = focalPx / depth. */
  depth: number;
}

export function createScreenPoint(): ScreenPoint {
  return { x: 0, y: 0, depth: 1 };
}

/**
 * Projects a point in the rider frame (X right, Y up relative to the rider's
 * road height — already exaggerated —, Z ahead of the rider) to the screen.
 */
export function project(
  vp: Viewport,
  cam: Camera,
  X: number,
  Y: number,
  Z: number,
  out: ScreenPoint,
): ScreenPoint {
  const x = X - cam.x;
  const y = Y - CAMERA.heightM;
  const z = Z + CAMERA.backM;
  const c = Math.cos(cam.pitch);
  const s = Math.sin(cam.pitch);
  const zc = Math.max(CAMERA.nearM, z * c + y * s);
  const yc = y * c - z * s;
  out.depth = zc;
  out.x = vp.cx + (vp.focalPx * x) / zc;
  out.y = vp.horizonY + cam.offsetY - (vp.focalPx * yc) / zc;
  return out;
}

const bendYawOf = (cam: Camera): number => cam.bendYaw ?? cam.yaw;

/** Depth of a point before it is clamped to the near plane; what is nearer must not be drawn. */
export function rawDepth(cam: Camera, Y: number, Z: number): number {
  return (Z + CAMERA.backM) * Math.cos(cam.pitch) + (Y - CAMERA.heightM) * Math.sin(cam.pitch);
}

/** Screen y of the true horizon (a level point infinitely far away). */
export const horizonLine = (vp: Viewport, cam: Camera): number =>
  vp.horizonY + cam.offsetY + vp.focalPx * Math.tan(cam.pitch);

/**
 * The road ahead, as boundaries along the route (index 0 nearest). For each
 * boundary: route distance, the road-centre position in the rider frame,
 * the road's normal there, and screen data. Segment k joins boundary k−1 to
 * k. Preallocated; `build` refills it without allocating.
 */
export class RoadStrip {
  count = 0;
  /** Route distance (unwrapped, may exceed the route length). */
  readonly s = new Float64Array(CAPACITY);
  /** Road centre in the rider frame. */
  readonly X = new Float64Array(CAPACITY);
  readonly Y = new Float64Array(CAPACITY);
  readonly Z = new Float64Array(CAPACITY);
  /** Unit normal pointing to the road's right, in the X/Z plane. */
  readonly nx = new Float64Array(CAPACITY);
  readonly nz = new Float64Array(CAPACITY);
  /** Heading relative to the camera, radians. */
  readonly rel = new Float64Array(CAPACITY);
  /** Screen y of the road centre. */
  readonly sy = new Float64Array(CAPACITY);
  /**
   * Hill occlusion: the highest (smallest) screen y the road reached
   * between the camera and boundary k (exclusive). The far part of a
   * segment below this line is hidden behind a crest.
   */
  readonly clip = new Float64Array(CAPACITY);
  /** 1 when segment k (k−1 → k) is at least partly visible. */
  readonly visible = new Uint8Array(CAPACITY);
  /**
   * 0…1: share of segment k (from its far end) that is visible; 1 = all of
   * it. Lets the renderer cut the quad at the crest line.
   */
  readonly visibleFrom = new Float64Array(CAPACITY);
  /** The road is laid out with a turn at a junction in view (see the module note). */
  turned = false;
  /** What the turns add to the direction of the road at boundary k, relative to the camera. */
  readonly turn = new Float64Array(CAPACITY);
  /** Counts the arcs passed at boundary k: the road up to a turn, after it, after the next. */
  private readonly run = new Uint8Array(CAPACITY);
  /** Things that stand are looked for from this route distance on. */
  fromM = 0;
  /**
   * The part of the way back (route distances) that lies on road which is there already: that
   * between the rider and a turnaround ahead. Nothing on it is drawn a second time.
   */
  againFrom = 0;
  againTo = 0;

  private readonly grid = new Float64Array(CAPACITY);
  private readonly tp: TrackPoint = createTrackPoint();
  private readonly sp: ScreenPoint = createScreenPoint();

  /** Index of the boundary at or beyond route distance `s` (binary search). */
  indexAt(s: number): number {
    let lo = 0;
    let hi = this.count - 1;
    if (hi < 0) return 0;
    if (s <= this.s[0]!) return 0;
    if (s >= this.s[hi]!) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.s[mid]! < s) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  /** Whether `s` lies on the way back where the way there is still ahead of the rider. */
  isAgain(s: number): boolean {
    return s > this.againFrom && s < this.againTo;
  }

  /** The road point at `s`, `lateralM`, `upM` in the rider frame; false outside the strip. */
  worldAt(s: number, lateralM: number, upM: number, out: WorldPoint): boolean {
    if (this.count < 2) return false;
    if (s < this.s[0]! - 1e-6 || s > this.s[this.count - 1]! + 1e-6) return false;
    const k = Math.max(1, this.indexAt(s));
    const a = k - 1;
    const t = (s - this.s[a]!) / Math.max(1e-9, this.s[k]! - this.s[a]!);
    const nx = this.nx[a]! + (this.nx[k]! - this.nx[a]!) * t;
    const nz = this.nz[a]! + (this.nz[k]! - this.nz[a]!) * t;
    out.X = this.X[a]! + (this.X[k]! - this.X[a]!) * t + nx * lateralM;
    out.Y = this.Y[a]! + (this.Y[k]! - this.Y[a]!) * t + upM;
    out.Z = this.Z[a]! + (this.Z[k]! - this.Z[a]!) * t + nz * lateralM;
    return true;
  }

  /**
   * Interpolated road point at route distance `s`, `lateralM` metres right
   * of the centre and `upM` above the road, projected. Returns the segment
   * index the point lies in (≥ 1), or 0 outside the strip.
   */
  pointAt(
    vp: Viewport,
    cam: Camera,
    s: number,
    lateralM: number,
    upM: number,
    out: ScreenPoint,
  ): number {
    if (this.count < 2) return 0;
    if (cam.round && s === cam.distanceM) {
      // The rider turning round: between the lanes, not where the road at that distance is.
      project(vp, cam, lateralM, upM, 0, out);
      return Math.max(1, this.indexAt(s));
    }
    if (s < this.s[0]! - 1e-6 || s > this.s[this.count - 1]! + 1e-6) return 0;
    if (this.isAgain(s)) return 0;
    const k = Math.max(1, this.indexAt(s));
    const a = k - 1;
    const t = (s - this.s[a]!) / Math.max(1e-9, this.s[k]! - this.s[a]!);
    const X = this.X[a]! + (this.X[k]! - this.X[a]!) * t;
    const Y = this.Y[a]! + (this.Y[k]! - this.Y[a]!) * t;
    const Z = this.Z[a]! + (this.Z[k]! - this.Z[a]!) * t;
    const nx = this.nx[a]! + (this.nx[k]! - this.nx[a]!) * t;
    const nz = this.nz[a]! + (this.nz[k]! - this.nz[a]!) * t;
    if (this.turned && rawDepth(cam, Y + upM, Z + nz * lateralM) < CAMERA.nearM) return 0;
    project(vp, cam, X + nx * lateralM, Y + upM, Z + nz * lateralM, out);
    return k;
  }

  /** Projects boundary k offset `lateralM` along its normal. */
  edge(vp: Viewport, cam: Camera, k: number, lateralM: number, out: ScreenPoint): ScreenPoint {
    return project(
      vp,
      cam,
      this.X[k]! + this.nx[k]! * lateralM,
      this.Y[k]!,
      this.Z[k]! + this.nz[k]! * lateralM,
      out,
    );
  }

  /**
   * Screen y of the crest in front of segment k: below it, nothing of what stands there is
   * seen. After a turn an object's own depth counts, as the road no longer runs away from us.
   */
  crestAt(k: number, depth?: number): number {
    if (k <= 0 || k >= this.count) return Number.POSITIVE_INFINITY;
    if (!this.turned || depth === undefined || this.run[k] === 0) return this.clip[k]!;
    return this.crestBefore(k, depth);
  }

  /** The highest the road reaches nearer than `depth`, before the first turn or on the same run. */
  private crestBefore(k: number, depth: number): number {
    let y = Number.POSITIVE_INFINITY;
    const run = this.run[k]!;
    for (let j = 0; j < k; j++) {
      if (this.run[j] !== 0 && this.run[j] !== run) continue;
      if (this.Z[j]! + CAMERA.backM < depth - 0.5 && this.sy[j]! < y) y = this.sy[j]!;
    }
    return y;
  }

  /** True when a point at screen y in segment k is behind a crest. */
  hiddenAt(k: number, screenY: number, depth?: number): boolean {
    if (k <= 0 || k >= this.count) return false;
    return screenY > this.crestAt(k, depth) + 0.5;
  }

  /**
   * Lays out the road from ROAD_BEHIND_M behind the rider to ROAD_FAR_M
   * ahead and computes visibility. Boundaries: the rider's own distance
   * minus ROAD_BEHIND_M, then every grid point of ROAD_STEPS.
   */
  build(
    track: RouteTrack,
    vp: Viewport,
    cam: Camera,
    shape: RoadShape | null = null,
    riderXM = 0,
  ): void {
    this.turned = false;
    this.fromM = cam.distanceM;
    this.againFrom = 0;
    this.againTo = 0;
    if (shape) {
      let near = shape.setsOutAt(cam.distanceM);
      shape.forEachIn(cam.distanceM - 60, cam.distanceM + ROAD_FAR_M, () => {
        near = true;
      });
      if (near) {
        this.buildTurned(track, vp, cam, shape, riderXM);
        return;
      }
    }
    const d = cam.distanceM;
    const ex = CAMERA.elevationExaggeration;
    const tp = this.tp;
    const elev0 = cam.elevationM;

    // Boundary distances on the absolute grid.
    let n = 0;
    this.s[n++] = d - ROAD_BEHIND_M;
    const firstStep = ROAD_STEPS[0]![1];
    let s = Math.floor((d - ROAD_BEHIND_M) / firstStep + 1) * firstStep;
    for (const [until, step] of ROAD_STEPS) {
      s = Math.ceil(s / step - 1e-9) * step;
      while (s - d <= until && n < CAPACITY) {
        if (s > this.s[n - 1]! + 1e-6) this.s[n++] = s;
        s += step;
      }
    }
    const mapped = drawnHeadings(track) !== null;
    if (mapped) n = this.cutBends(n, (at) => sampleTrack(track, at, tp).headingRad);
    this.count = n;

    // Integrate the road from the rider outwards (Z = 0 at the rider).
    // Behind the rider first (one boundary), then ahead.
    let riderIdx = 0;
    while (riderIdx < n - 1 && this.s[riderIdx + 1]! <= d) riderIdx++;
    // Value at the rider itself: X = 0, Z = 0.
    // Forward from the rider (midpoint heading of each piece).
    let X = 0;
    let Z = 0;
    let prev = d;
    for (let k = riderIdx + 1; k < n; k++) {
      const len = this.s[k]! - prev;
      const parts = mapped ? Math.ceil(len / TIGHT.followM) : 1;
      const part = len / parts;
      for (let i = 0; i < parts; i++) {
        const at = prev + (i + 0.5) * part;
        const r = laidOut(sampleTrack(track, at, tp).headingRad - cam.yaw);
        X += Math.sin(r) * part;
        Z += Math.max(Math.cos(r), MIN_FORWARD) * part;
      }
      this.X[k] = X;
      this.Z[k] = Z;
      prev = this.s[k]!;
    }
    // Backward from the rider.
    X = 0;
    Z = 0;
    prev = d;
    for (let k = riderIdx; k >= 0; k--) {
      const len = prev - this.s[k]!;
      const parts = mapped ? Math.ceil(len / TIGHT.followM) : 1;
      const part = len / parts;
      for (let i = 0; i < parts; i++) {
        const at = prev - (i + 0.5) * part;
        const r = laidOut(sampleTrack(track, at, tp).headingRad - cam.yaw);
        X -= Math.sin(r) * part;
        Z -= Math.max(Math.cos(r), MIN_FORWARD) * part;
      }
      this.X[k] = X;
      this.Z[k] = Z;
      prev = this.s[k]!;
    }

    // Height, normals, screen y.
    const sp = this.sp;
    for (let k = 0; k < n; k++) {
      const p = sampleTrack(track, this.s[k]!, tp);
      this.Y[k] = (p.elevationM - elev0) * ex;
      const r = laidOut(p.headingRad - cam.yaw);
      this.rel[k] = p.headingRad - cam.yaw;
      // Direction of the laid-out road (matches the integration above).
      const dx = Math.sin(r);
      const dz = Math.max(Math.cos(r), MIN_FORWARD);
      const len = Math.hypot(dx, dz) || 1;
      this.nx[k] = dz / len;
      this.nz[k] = -dx / len;
    }
    // In a bend the rider's side of the road is nearer to or further from the camera than its
    // middle: the road moves by that, not the rider.
    const back = riderXM === 0 ? 0 : -riderXM * this.nzAt(d);
    for (let k = 0; k < n; k++) {
      this.Z[k] = this.Z[k]! + back;
      project(vp, cam, this.X[k]!, this.Y[k]!, this.Z[k]!, sp);
      this.sy[k] = sp.y;
    }

    // Hill occlusion, near to far: a segment is visible where it rises
    // above everything nearer.
    let clip = Number.POSITIVE_INFINITY;
    this.clip[0] = clip;
    this.visible[0] = 0;
    this.visibleFrom[0] = 0;
    for (let k = 1; k < n; k++) {
      this.clip[k] = clip;
      const yNear = this.sy[k - 1]!;
      const yFar = this.sy[k]!;
      if (yFar < clip - 0.01) {
        this.visible[k] = 1;
        // Part of the segment between its far end and where it dips below the clip line.
        this.visibleFrom[k] =
          yNear <= clip ? 1 : Math.max(0, Math.min(1, (clip - yFar) / (yNear - yFar)));
        clip = yFar;
      } else {
        this.visible[k] = 0;
        this.visibleFrom[k] = 0;
      }
    }
  }

  /** Puts more boundaries into tight bends; returns how many there are then. */
  private cutBends(n: number, headingAt: (s: number) => number): number {
    if (n < 3) return n;
    const s = this.s;
    const grid = this.grid;
    grid.set(s);
    let count = 2;
    // The first piece begins at the rider, all others lie still on the road.
    let h = headingAt(grid[1]!);
    for (let k = 2; k < n; k++) {
      const a = grid[k - 1]!;
      const b = grid[k]!;
      const next = headingAt(b);
      const parts = CAPACITY - count > 2 * (n - k) ? cuts(b - a, next - h) : 1;
      for (let i = 1; i <= parts && count < CAPACITY; i++)
        s[count++] = i === parts ? b : a + ((b - a) * i) / parts;
      h = next;
    }
    return count;
  }

  private nzAt(s: number): number {
    const k = Math.max(1, this.indexAt(s));
    const t = (s - this.s[k - 1]!) / Math.max(1e-9, this.s[k]! - this.s[k - 1]!);
    return this.nz[k - 1]! + (this.nz[k]! - this.nz[k - 1]!) * t;
  }

  /**
   * The same with turns at junctions: the bends as in `build`, rotated by what the turns add.
   * The rider stays where the road without the turn would have them, and the road swings round
   * them; it ends where it comes back past the camera.
   */
  private buildTurned(
    track: RouteTrack,
    vp: Viewport,
    cam: Camera,
    shape: RoadShape,
    riderXM: number,
  ): void {
    this.turned = true;
    const d = cam.distanceM;
    const tp = this.tp;
    const far = d + ROAD_FAR_M;
    const round = cam.round ?? null;
    let begin = d - ROAD_BEHIND_M;
    // The road drawn begins where the rider is seen, and on the way back at the turnaround.
    if (round) {
      const atM = round.turn.atM + round.shiftM;
      if (round.before) this.fromM = Math.min(d, atM - round.offM);
      begin = round.before
        ? Math.min(begin, atM - round.offM - ROAD_BEHIND_M)
        : Math.min(begin, atM);
    }
    const back = shape.nextBack(d, ROAD_FAR_M);
    let hideTo = 0;
    if (back) {
      this.againFrom = back.atM + 0.3;
      this.againTo = 2 * back.atM - this.fromM;
      hideTo = 2 * back.atM - begin;
    }
    const grid: number[] = hideTo > 0 && hideTo < far ? [hideTo] : [];
    const firstStep = ROAD_STEPS[0]![1];
    let s = Math.floor(begin / firstStep + 1) * firstStep;
    for (const [until, step] of ROAD_STEPS) {
      s = Math.ceil(s / step - 1e-9) * step;
      for (; s - d <= until; s += step) grid.push(s);
    }
    const arcs: { from: number; to: number }[] = [];
    shape.forEachIn(d - 60, far, (t, shift) => {
      const b = arcBoundaries(t, shift);
      arcs.push({ from: b[0]!, to: b[b.length - 1]! });
      for (const at of b) if (at > begin && at < far) grid.push(at);
    });
    grid.sort((a, b) => a - b);
    let n = 0;
    this.s[n++] = begin;
    // Turning on the spot takes hardly any road, but is to be round all the same.
    const least = back ? 0.004 : 0.05;
    for (const at of grid) if (n < CAPACITY && at > this.s[n - 1]! + least) this.s[n++] = at;
    const mapped = drawnHeadings(track) !== null;
    if (mapped) n = this.cutBends(n, (at) => shape.bendAt(at));

    const turn0 = cam.yaw - bendYawOf(cam);
    const dir = (at: number): { x: number; z: number; bx: number; bz: number; t: number } => {
      const r = laidOut(shape.bendAt(at) - bendYawOf(cam));
      const t = shape.turnAt(at) - turn0;
      const bx = Math.sin(r);
      const bz = Math.max(Math.cos(r), MIN_FORWARD);
      const c = Math.cos(t);
      const sn = Math.sin(t);
      return { x: bx * c + bz * sn, z: bz * c - bx * sn, bx, bz, t };
    };
    let riderIdx = 0;
    while (riderIdx < n - 1 && this.s[riderIdx + 1]! <= d) riderIdx++;
    let X = 0;
    let Z = 0;
    let prev = d;
    for (let k = riderIdx + 1; k < n; k++) {
      const len = this.s[k]! - prev;
      const parts = mapped ? Math.ceil(len / TIGHT.followM) : 1;
      const part = len / parts;
      for (let i = 0; i < parts; i++) {
        const v = dir(prev + (i + 0.5) * part);
        X += v.x * part;
        Z += v.z * part;
      }
      this.X[k] = X;
      this.Z[k] = Z;
      prev = this.s[k]!;
    }
    X = 0;
    Z = 0;
    prev = d;
    for (let k = riderIdx; k >= 0; k--) {
      const len = prev - this.s[k]!;
      const parts = mapped ? Math.ceil(len / TIGHT.followM) : 1;
      const part = len / parts;
      for (let i = 0; i < parts; i++) {
        const v = dir(prev - (i + 0.5) * part);
        X -= v.x * part;
        Z -= v.z * part;
      }
      this.X[k] = X;
      this.Z[k] = Z;
      prev = this.s[k]!;
    }
    for (let k = 0; k < n; k++) {
      const v = dir(this.s[k]!);
      const len = Math.hypot(v.x, v.z) || 1;
      this.nx[k] = v.z / len;
      this.nz[k] = -v.x / len;
      this.turn[k] = v.t;
    }
    // Where the rider is, and where the road without the turn would have them.
    this.count = n;
    const at0: WorldPoint = { X: 0, Y: 0, Z: 0 };
    this.worldAt(d, riderXM, 0, at0);
    const i1 = Math.max(1, this.indexAt(d));
    const f = (d - this.s[i1 - 1]!) / Math.max(1e-9, this.s[i1]! - this.s[i1 - 1]!);
    const v0 = dir(this.s[i1 - 1]!);
    const v1 = dir(this.s[i1]!);
    const l0 = Math.hypot(v0.bx, v0.bz) || 1;
    const l1 = Math.hypot(v1.bx, v1.bz) || 1;
    let ox = riderXM * ((v0.bz / l0) * (1 - f) + (v1.bz / l1) * f) - at0.X;
    let oz = -at0.Z;
    if (round) {
      // Turning round: over to the other lane in a half circle, short of the turnaround.
      const atM = round.turn.atM + round.shiftM;
      this.worldAt(Math.max(begin, atM), 0, 0, at0);
      const v = dir(atM - round.turn.atM + round.turn.fromM);
      ox = -(at0.X - v.x * round.offM);
      oz = -(at0.Z - v.z * round.offM);
    }

    const sp = this.sp;
    let end = n;
    for (let k = 0; k < n; k++) {
      this.X[k] = this.X[k]! + ox;
      this.Z[k] = this.Z[k]! + oz;
      const at = this.s[k]!;
      this.Y[k] =
        (sampleTrack(track, at, tp).elevationM - cam.elevationM) * CAMERA.elevationExaggeration;
      this.rel[k] = shape.bendAt(at) - bendYawOf(cam) + this.turn[k]!;
      let run = 0;
      for (const a of arcs) if (at > a.from + 1e-6 && a.to > d) run++;
      // Seen from the side the road does not run away from us: only its own depth counts.
      if (round) run++;
      this.run[k] = run;
      project(vp, cam, this.X[k]!, this.Y[k]!, this.Z[k]!, sp);
      this.sy[k] = sp.y;
      // Back past the camera: the road is out of view from here on.
      if (k > riderIdx + 1 && this.Z[k]! + CAMERA.backM < -20) {
        end = k;
        break;
      }
    }
    this.count = end;

    let clip = Number.POSITIVE_INFINITY;
    this.clip[0] = clip;
    this.visible[0] = 0;
    this.visibleFrom[0] = 0;
    for (let k = 1; k < end; k++) {
      if (hideTo > 0 && this.s[k]! > this.againFrom && this.s[k]! < hideTo + 0.01) {
        this.clip[k] = clip;
        this.visible[k] = 0;
        this.visibleFrom[k] = 0;
        continue;
      }
      const yNear = this.sy[k - 1]!;
      const yFar = this.sy[k]!;
      const depth = this.Z[k]! + CAMERA.backM;
      if (this.run[k] === 0) {
        this.clip[k] = clip;
        const seen = yFar < clip - 0.01;
        this.visible[k] = seen ? 1 : 0;
        this.visibleFrom[k] = !seen
          ? 0
          : yNear <= clip
            ? 1
            : Math.max(0, Math.min(1, (clip - yFar) / (yNear - yFar)));
        if (seen) clip = yFar;
        continue;
      }
      const crest = this.crestBefore(k, Math.min(depth, this.Z[k - 1]! + CAMERA.backM));
      this.clip[k] = crest;
      const seen =
        Math.min(yNear, yFar) < crest + 0.6 &&
        Math.max(depth, this.Z[k - 1]! + CAMERA.backM) > CAMERA.nearM;
      this.visible[k] = seen ? 1 : 0;
      this.visibleFrom[k] = seen ? 1 : 0;
    }
  }

  /** Direction of the road at `s` as laid out, radians, + right of the view. */
  angleAt(cam: Camera, shape: RoadShape, s: number): number {
    const bend = bendYawOf(cam);
    return laidOut(shape.bendAt(s) - bend) + shape.turnAt(s) - (cam.yaw - bend);
  }

  /**
   * Position and direction of the road at `s`, also a little behind the strip: where a junction
   * the rider is just leaving lies.
   */
  placeAt(cam: Camera, shape: RoadShape, s: number): WorldPlace {
    const from = this.s[0]!;
    const w: WorldPoint = { X: this.X[0]!, Y: 0, Z: this.Z[0]! };
    if (s >= from) this.worldAt(Math.min(s, this.s[this.count - 1]!), 0, 0, w);
    else {
      const steps = Math.max(1, Math.ceil(from - s));
      const len = (from - s) / steps;
      for (let i = 0; i < steps; i++) {
        const a = this.angleAt(cam, shape, from - (i + 0.5) * len);
        w.X -= Math.sin(a) * len;
        w.Z -= Math.cos(a) * len;
      }
    }
    return { X: w.X, Z: w.Z, angle: this.angleAt(cam, shape, s) };
  }
}

export interface WorldPoint {
  X: number;
  Y: number;
  Z: number;
}

export interface WorldPlace {
  X: number;
  Z: number;
  angle: number;
}

/**
 * Fog: 0 near the rider, 1 at ROAD_FAR_M, quantised to `levels` steps so
 * the renderer can batch each level into one fill.
 */
export function fogLevel(depthM: number, levels: number): number {
  const t = Math.max(0, Math.min(1, (depthM - 30) / (ROAD_FAR_M - 30)));
  return Math.min(levels - 1, Math.floor(Math.pow(t, 0.75) * levels));
}

/** Lean into a bend: the angle a bike takes at speed v on curvature κ (rad/m), limited. */
export function curveLean(speedMps: number, curvature: number): number {
  const v = Math.max(0, speedMps);
  const lean = Math.atan((v * v * curvature) / 9.81);
  return Math.max(-0.35, Math.min(0.35, lean));
}

/** Lateral position in metres from the road reference for a lateral input −1 … 1. */
export const riderLateralM = (lateral: number): number =>
  ROAD.riderBaseM + Math.max(-1, Math.min(1, lateral)) * ROAD.riderReachM;

/** A stable lateral offset for another rider (so a group spreads over the lane). */
export function otherLateralM(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return ROAD.riderBaseM + ((h % 1000) / 1000 - 0.5) * 1.4;
}
