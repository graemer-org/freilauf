/**
 * Traffic lights that turn green for the rider (docs/routes.md, "Green wave"). A light never
 * stops or slows anyone: its phases are timed from the rider's arrival, so it is always green at
 * the moment of passing. Sometimes it has been green for long, sometimes it turns just in time.
 *
 * Pure: how a light behaves is fixed by the route and its place, the phase follows from its
 * distance, the rider's speed and the clock. Every rider of a group sees their own wave.
 */

export type LightPhase = 'red' | 'red-amber' | 'green' | 'amber';

/** How long before the rider arrives a light turns green (s). */
export interface LightPlan {
  kind: 'early' | 'just' | 'last-moment';
  greenAtS: number;
  /** Where its ordinary cycle stands at time 0 (s). */
  offsetS: number;
}

/** From here on (s before arrival) a light waits for the rider: red until its moment. */
export const APPROACH_S = 30;
/** Of the ordinary cycle of a light nobody approaches (s). */
const CYCLE = { green: 14, red: 18 } as const;
const AMBER_S = 2;
const RED_AMBER_S = 1;
/** This close, a light is green whatever the plan says: the longest step a scene can make. */
const GUARD_M = 8;
const GUARD_S = 1;
/** A rider who stopped or crawls this near keeps the green. */
const NEAR_M = 30;
const CRAWL_MPS = 1.5;

/** FNV-1a of the route and the light's place, as a number in [0, 1); `salt` for several. */
function chance(routeId: string, alongM: number, salt: number): number {
  let h = 0x811c9dc5;
  for (const c of `${routeId}:${alongM}:${salt}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  // A last mix: neighbouring distances must not get neighbouring numbers.
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** The plan of the light at `alongM` (as stored, so the same on every lap and every ride). */
export function lightPlan(routeId: string, alongM: number): LightPlan {
  const pick = chance(routeId, alongM, 1);
  const vary = chance(routeId, alongM, 2);
  const offsetS = chance(routeId, alongM, 3) * (CYCLE.green + CYCLE.red);
  if (pick < 0.45) return { kind: 'early', greenAtS: 13 + vary * 9, offsetS };
  if (pick < 0.87) return { kind: 'just', greenAtS: 2.5 + vary * 2.5, offsetS };
  return { kind: 'last-moment', greenAtS: 1.2 + vary * 0.4, offsetS };
}

export interface Light {
  plan: LightPlan;
  phase: LightPhase;
  /** Seconds in this phase. */
  forS: number;
  /** It has turned green for this approach and stays so. */
  given: boolean;
}

export interface Approach {
  distanceM: number;
  speedMps: number;
  /** Any steady clock (s). */
  timeS: number;
  /** Since the last step (s). */
  dtS: number;
}

/** What the light should show as far as the plan goes: green, or red. */
function wantsGreen(l: Light, a: Approach, etaS: number): boolean {
  if (l.given || etaS <= l.plan.greenAtS + RED_AMBER_S) return true;
  if (a.distanceM <= NEAR_M && a.speedMps < CRAWL_MPS) return true;
  if (etaS <= APPROACH_S) return false;
  return (a.timeS + l.plan.offsetS) % (CYCLE.green + CYCLE.red) < CYCLE.green;
}

/** One step of a light; `null` for one that has just come into view. */
export function stepLight(before: Light | null, plan: LightPlan, a: Approach): Light {
  const etaS = a.speedMps > 0.1 ? a.distanceM / a.speedMps : Infinity;
  const l: Light = before ?? { plan, phase: 'red', forS: 0, given: false };
  const near = a.distanceM <= Math.max(GUARD_M, a.speedMps * GUARD_S);
  // Turned green for a rider who then stopped far away: back to the ordinary cycle.
  const given =
    near ||
    etaS <= plan.greenAtS + RED_AMBER_S ||
    (l.given && (etaS <= APPROACH_S || a.distanceM <= NEAR_M));
  const next = { ...l, given };
  const green = wantsGreen(next, a, etaS);
  const forS = l.forS + a.dtS;
  const to = (phase: LightPhase): Light =>
    phase === l.phase ? { ...next, forS } : { ...next, phase, forS: 0 };
  // The invariant: nobody passes anything but green.
  if (near) return to('green');
  if (!before) return to(green ? 'green' : 'red');
  switch (l.phase) {
    case 'green':
      return to(green ? 'green' : 'amber');
    case 'amber':
      return to(forS < AMBER_S ? 'amber' : 'red');
    case 'red':
      return to(green ? 'red-amber' : 'red');
    case 'red-amber':
      return to(forS < RED_AMBER_S ? 'red-amber' : 'green');
  }
}

/** Lights passed within this of each other (s) are "in a row". */
const ROW_GAP_S = 150;
/** From this many on, the scene says so, for this long (s). */
export const WAVE_FROM = 3;
const WAVE_NOTE_S = 3;

/** The lights ahead of one rider. */
export class GreenWave {
  readonly #routeId: string;
  #lights = new Map<number, Light>();
  #lastM = Number.NaN;
  #passedAt = -Infinity;
  /** Lights passed in a row, and in all. */
  row = 0;
  passed = 0;

  constructor(routeId: string) {
    this.#routeId = routeId;
  }

  /**
   * `ahead`: the lights ahead, `at` unwrapped, `alongM` as stored. Returns the phase per `at`.
   */
  update(
    ahead: readonly { at: number; alongM: number }[],
    m: { positionM: number; speedMps: number; timeS: number; dtS: number },
  ): ReadonlyMap<number, LightPhase> {
    const moved = m.positionM - this.#lastM;
    this.#lastM = m.positionM;
    if (moved > 0 && moved < 60) {
      for (const at of this.#lights.keys()) {
        if (at > m.positionM || at <= m.positionM - moved) continue;
        this.row = m.timeS - this.#passedAt <= ROW_GAP_S ? this.row + 1 : 1;
        this.passed++;
        this.#passedAt = m.timeS;
      }
    }
    const next = new Map<number, Light>();
    const phases = new Map<number, LightPhase>();
    for (const { at, alongM } of ahead) {
      const before = this.#lights.get(at) ?? null;
      const plan = before?.plan ?? lightPlan(this.#routeId, alongM);
      const l = stepLight(before, plan, { ...m, distanceM: at - m.positionM });
      next.set(at, l);
      phases.set(at, l.phase);
    }
    this.#lights = next;
    return phases;
  }

  /** "Green wave ×4" for a moment after the fourth light in a row, else null. */
  note(timeS: number): string | null {
    return this.row >= WAVE_FROM && timeS - this.#passedAt < WAVE_NOTE_S
      ? `Green wave ×${this.row}`
      : null;
  }
}
