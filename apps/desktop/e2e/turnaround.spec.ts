/**
 * Turning round to ride back the same road (docs/rendering.md), in the built app. With
 * FREILAUF_TURNAROUND_SHOTS set to a folder it also saves pictures on the way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { makeTurnaround, TURNAROUND_AT_M } from '../../../packages/routes/test/turnaroundFixture';
import { noisyTurn } from '../../../packages/routes/test/roadsFixture';
import { openStage } from './sceneStage';

const out = process.env.FREILAUF_TURNAROUND_SHOTS;
const only = Number(process.env.FREILAUF_TURNAROUND_STEP ?? 0);

test('at a turnaround the rider turns round on the road and rides it back', async () => {
  test.setTimeout(180_000);
  const stage = await openStage({ route: makeTurnaround() });
  const scene = stage.main.getByTestId('ride-scene');
  const shoot = async (name: string): Promise<void> => {
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    await scene.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled' });
  };
  try {
    await stage.size(1280, 800);
    await stage.main.emulateMedia({ colorScheme: 'light' });
    const at = TURNAROUND_AT_M + 11; // half-way round the small loop of the recording
    await stage.show({ at: at - 100, timeMs: 1_010_000 });
    await expect(scene).toHaveAttribute('aria-label', /Turnaround ahead\.$/, { timeout: 5_000 });
    const before = await stage.yaw();
    await shoot('0-far');
    const steps = only ? Array.from({ length: 13 }, (_, i) => -18 + 3 * i) : [-40, -14, -1.5, 5];
    let last = before;
    for (const off of steps) {
      await stage.show({ at: at + off, timeMs: 1_010_000 });
      const yaw = await stage.yaw();
      // Only ever to the left.
      expect(yaw).toBeLessThanOrEqual(last + 0.02);
      last = yaw;
      await shoot(`1-at${off < 0 ? '-' : '+'}${String(Math.abs(off)).padStart(4, '0')}`);
    }
    if (!only) await expect(scene).toHaveAttribute('data-turn', 'back');
    await stage.show({ at: at + 25, timeMs: 1_020_000 });
    await expect(scene).toHaveAttribute('data-turn', '');
    expect(Math.abs((await stage.yaw()) - before + Math.PI)).toBeLessThan(0.05);
    await expect(scene).not.toHaveAttribute('aria-label', /Turnaround|Hairpin|Bend/, {
      timeout: 5_000,
    });
    await shoot('2-after');
    expect(stage.errors).toEqual([]);
    if (out) {
      await stage.main.screenshot({ path: path.join(out, '3-ride.png') });
      await stage.show({ at: 5 });
      await shoot('4-start');
    }
  } finally {
    await stage.close();
  }
});

test('a turn the recording blurs is one all the same when the map knows the road', async () => {
  test.setTimeout(180_000);
  const stage = await openStage({ route: noisyTurn() });
  const scene = stage.main.getByTestId('ride-scene');
  const shoot = async (name: string): Promise<void> => {
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    await scene.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled' });
  };
  try {
    await stage.size(1280, 800);
    await stage.main.emulateMedia({ colorScheme: 'light' });
    // Some 1000 m out along the road, then up to 50 m beside it before it is found again.
    await stage.show({ at: 930, timeMs: 1_010_000 });
    await expect(scene).toHaveAttribute('aria-label', /Turnaround ahead\.$/, { timeout: 5_000 });
    const before = await stage.yaw();
    await shoot('match-0-before');
    let at = 0;
    for (let d = 990; d < 1090 && !at; d += 4) {
      await stage.show({ at: d, timeMs: 1_010_000 });
      // Straight on until it turns round: no bend to the right.
      expect(await stage.yaw()).toBeLessThan(before + 0.06);
      if ((await scene.getAttribute('data-turn')) === 'back') at = d;
    }
    expect(at).toBeGreaterThan(0);
    await stage.show({ at: at + 6, timeMs: 1_010_000 });
    await shoot('match-1-at');
    // Still on the recording's detour, which reaches some 100 m back down the road.
    await stage.show({ at: at + 60, timeMs: 1_020_000 });
    expect(Math.abs((await stage.yaw()) - before + Math.PI)).toBeLessThan(0.15);
    await shoot('match-2-after');
    expect(stage.errors).toEqual([]);
  } finally {
    await stage.close();
  }
});
