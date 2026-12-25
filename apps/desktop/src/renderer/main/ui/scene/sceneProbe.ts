/**
 * Test hook for the ride scenes: when an end-to-end test puts an object at
 * `globalThis.__freilaufScene` before the ride view opens, the scenes hand it the app's store,
 * hold the pose it asks for (a fixed place, side position and clock, so that a frame can be drawn
 * again exactly), and report what the last frame drew and where. Absent, nothing happens.
 */
import type { App } from '../../appStore';

export interface ScenePose {
  /** Route distance of the rider (m). */
  distanceM?: number;
  /** −1 … 1 across the lane. */
  lateral?: number;
  /** The scene's clock (ms). */
  timeMs?: number;
  speedMps?: number;
  crank?: number;
  lean?: number;
}

/** Something drawn in the last frame, as a box in CSS pixels of the scene's canvas. */
export interface ProbeBox {
  layer: string;
  kind: string;
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Distance from the camera (m); 0 for labels and the HUD. */
  depth: number;
  alpha: number;
}

export interface SceneProbe {
  store?: App['store'];
  pose?: ScenePose | null;
  /** Filled by the renderer after every frame, in the order of drawing. */
  boxes?: ProbeBox[];
  /** Frames drawn since the pose was set (the test counts them down). */
  frames?: number;
  /** Heading of the camera (radians, as laid out). */
  yaw?: number;
}

declare global {
  var __freilaufScene: SceneProbe | undefined;
}

export const sceneProbe = (): SceneProbe | undefined => globalThis.__freilaufScene;

/** The clock of a scene: the test's, or the real one. */
export const sceneNow = (): number => sceneProbe()?.pose?.timeMs ?? performance.now();
