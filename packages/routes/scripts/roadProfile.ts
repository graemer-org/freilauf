/**
 * The height of a road, estimated from a coarse terrain model. The model's grid (10–30 m) is
 * wider than a road, so where the road is cut into a slope the samples swing between the slope
 * above and below it — by more the steeper the slope. Each sample is therefore trusted according
 * to the slope around it, and the smoothest profile that explains the samples is taken:
 *
 *   minimise  Σ wᵢ (eᵢ − zᵢ)²  +  Σ (change of gradient / GRADE_CHANGE)²
 *
 * (a weighted Whittaker smoother). On flat ground that follows the terrain closely; on a steep
 * mountainside it averages over a few hundred metres. Outliers lose weight over a few rounds.
 */
export interface GroundSample {
  /** Distance along the road (m), evenly spaced. */
  ele: number;
  /** Steepness of the terrain here (rise over run). */
  slope: number;
  /** False on bridges and in tunnels: the terrain says nothing about the road. */
  ground: boolean;
}

/** Height error on flat ground (m), and per unit of slope: how far off the grid may be (m). */
const BASE_ERROR_M = 1;
const POSITION_ERROR_M = 15;
/** Errors of neighbouring samples go together over about this distance. */
const CORRELATION_M = 100;
/** How much a road's gradient typically changes over 100 m (a random walk). */
const GRADE_CHANGE_PER_100M = 0.01;
const ROUNDS = 6;

export function roadProfile(samples: readonly GroundSample[], stepM: number): number[] {
  const n = samples.length;
  if (n < 5) return samples.map((s) => s.ele);
  const bend = GRADE_CHANGE_PER_100M * Math.sqrt(stepM / 100) * stepM;
  const penalty = 1 / bend ** 2;
  const error = samples.map((s) => Math.hypot(BASE_ERROR_M, POSITION_ERROR_M * s.slope));
  const z = samples.map((s) => s.ele);
  let e = z;
  for (let round = 0; round < ROUNDS; round++) {
    const weight = samples.map((s, i) => {
      if (!s.ground) return 1e-9;
      const off = Math.abs(z[i]! - e[i]!) / error[i]!;
      return (stepM / CORRELATION_M / error[i]! ** 2) * (off > 1 ? 1 / off : 1);
    });
    e = solve(z, weight, penalty);
  }
  return e;
}

/** Solves (W + λ D'D) e = W z, D the second difference (banded Cholesky, LDL'). */
function solve(z: readonly number[], w: readonly number[], lambda: number): number[] {
  const n = z.length;
  const d = new Float64Array(n);
  const l1 = new Float64Array(n);
  const l2 = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // Rows of D'D: 1 −2 1 … summed over the second differences that contain i.
    const main = (i >= 2 ? 1 : 0) + (i >= 1 && i <= n - 2 ? 4 : 0) + (i <= n - 3 ? 1 : 0);
    const off1 = i < n - 1 ? (i >= 1 ? -2 : 0) + (i <= n - 3 ? -2 : 0) : 0; // with i + 1
    const off2 = i <= n - 3 ? 1 : 0; // with i + 2
    const a = i >= 1 ? l1[i - 1]! : 0;
    const b = i >= 2 ? l2[i - 2]! : 0;
    const da = i >= 1 ? d[i - 1]! : 0;
    const db = i >= 2 ? d[i - 2]! : 0;
    d[i] = w[i]! + lambda * main - a * a * da - b * b * db;
    l1[i] = (lambda * off1 - a * (i >= 1 ? l2[i - 1]! : 0) * da) / d[i]!;
    l2[i] = (lambda * off2) / d[i]!;
    y[i] = w[i]! * z[i]! - a * (i >= 1 ? y[i - 1]! : 0) - b * (i >= 2 ? y[i - 2]! : 0);
  }
  const e = new Array<number>(n);
  for (let i = n - 1; i >= 0; i--) {
    e[i] =
      y[i]! / d[i]! - (i < n - 1 ? l1[i]! * e[i + 1]! : 0) - (i < n - 2 ? l2[i]! * e[i + 2]! : 0);
  }
  return e;
}
