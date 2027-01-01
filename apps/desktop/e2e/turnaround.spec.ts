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

const ghost = (aheadM: number): Record<string, unknown> => ({
  status: 'racing',
  label: 'Last time',
  gapM: -aheadM,
  gapS: Math.round(aheadM / 8.3),
  aheadM,
  speedMps: 8.3,
  ghostDone: false,
  note: null,
  splits: [],
});
const friend = (peerId: string, name: string, gapM: number, sameRoute = true) => ({
  peerId,
  name,
  gapM,
  sameRoute,
  distanceM: 1000,
  speedMps: 8,
  powerW: 200,
  cadenceRpm: 84,
  heartRateBpm: 140,
  gear: 12,
  stale: false,
});

test('whoever has turned round comes the other way', async () => {
  test.setTimeout(240_000);
  const shots = process.env.FREILAUF_ONCOMING_SHOTS;
  const stage = await openStage({ route: makeTurnaround(), scale: shots ? 3 : 1 });
  const scene = stage.main.getByTestId('ride-scene');
  const shoot = async (name: string): Promise<void> => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await scene.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
  };
  let time = 1_010_000;
  /** The ghost (and friends) at `others` metres ahead by the route, and who is oncoming where. */
  const show = async (at: number, live: Record<string, unknown>): Promise<Map<string, number>> => {
    await stage.show({ at, timeMs: (time += 10_000), live });
    const text = (await scene.getAttribute('data-oncoming')) ?? '';
    return new Map(
      text
        .split(' ')
        .filter(Boolean)
        .map((s) => [s.split('@')[0]!, Number(s.split('@')[1])]),
    );
  };
  const standing = async () => (await stage.boxes()).filter((b) => b.layer === 'standing');
  try {
    await stage.size(1280, 800);
    await stage.main.emulateMedia({ colorScheme: 'light' });
    // Where it turns round: half-way between the two places that are one.
    const far = (await show(700, { ghost: ghost(300) })).get('ghost')!;
    expect(far).toBeGreaterThan(60);
    const turn = (700 + far + 1000) / 2;
    expect(Math.abs(turn - TURNAROUND_AT_M)).toBeLessThan(20);
    /** The ghost is to be met `m` ahead of a rider at `at`. */
    const meet = (at: number, m: number): number => 2 * turn - m - 2 * at;

    // Not turned yet: ahead as ever, seen from behind.
    expect((await show(700, { ghost: ghost(60) })).size).toBe(0);
    expect((await standing()).filter((b) => b.kind === 'ghost')).toHaveLength(1);
    await shoot('00-road-still-ahead');

    const own = async () => (await stage.boxes()).find((b) => b.layer === 'rider')!;
    const wide: number[] = [];
    for (const [name, m] of [
      ['01-road-far', 110],
      ['02-road-nearer', 45],
      ['03-road-near', 14],
      ['04-road-close', 5],
      ['05-road-passing', 1],
      ['06-road-leaving', -2],
    ] as const) {
      const coming = await show(700, { ghost: ghost(meet(700, m)) });
      expect(Math.abs(coming.get('ghost')! - m)).toBeLessThan(2);
      await shoot(name);
      const riders = (await standing()).filter((b) => b.kind.startsWith('ghost'));
      if (m < 0) continue;
      expect(riders.map((b) => b.kind)).toEqual(['ghost oncoming']);
      // On the other side of the road, clear of the rider, larger and larger.
      expect(riders[0]!.x1).toBeLessThan((await own()).x0);
      expect(riders[0]!.alpha).toBeCloseTo(0.4, 1);
      wide.push(riders[0]!.x1 - riders[0]!.x0);
    }
    expect(wide).toEqual([...wide].sort((a, b) => a - b));
    // Past them they are gone.
    expect((await show(700, { ghost: ghost(meet(700, -12)) })).size).toBe(0);
    expect((await standing()).filter((b) => b.kind.startsWith('ghost'))).toHaveLength(0);

    // Just turned: on the way over to the other lane.
    await show(turn - 60, { ghost: ghost(62.5) });
    await shoot('07-road-turning');
    // Nobody on the other lane while the rider turns on to it.
    await show(turn - 4, { ghost: ghost(60) });
    expect((await standing()).filter((b) => b.kind.startsWith('ghost'))).toHaveLength(0);

    // On the way back those who are still on the way out come towards the rider, friends too.
    const back = turn + 80;
    const friends = [
      friend('b', 'Ben', 2 * turn - back - 12 - back),
      friend('c', 'Clara', 2 * turn - back - 26 - back),
      friend('d', 'David', 22),
      // On another route: by distance only, nowhere near this road.
      friend('e', 'Emma', 2 * turn - back - 30 - back, false),
    ];
    const group = { roomCode: 'ABCDEF', riders: friends, mode: 'normal' };
    const met = await show(back, { group, ghost: ghost(2 * turn - back - 48 - back) });
    expect([...met.keys()].sort()).toEqual(['b', 'c', 'ghost']);
    await shoot('08-road-friends-on-the-way-back');
    const all = await standing();
    expect(all.filter((b) => b.kind === 'rider oncoming').every((b) => b.alpha === 1)).toBe(true);
    expect(all.filter((b) => b.kind === 'rider').map((b) => b.id)).toEqual(['d']);
    await stage.main.emulateMedia({ colorScheme: 'dark' });
    await show(back, { group, ghost: ghost(2 * turn - back - 48 - back) });
    await shoot('09-road-friends-dark');
    await show(700, { ghost: ghost(meet(700, 9)) });
    await shoot('10-road-ghost-dark');

    // The side view: facing left, from right to left.
    await stage.main.emulateMedia({ colorScheme: 'light' });
    await stage.main.getByTestId('scene-view-side').click();
    await expect(scene).toHaveAttribute('data-view', 'side');
    let last = Infinity;
    for (const m of [60, 12, 3, 0, -4, -9]) {
      const coming = await show(700, { ghost: ghost(meet(700, m)) });
      expect(coming.has('ghost')).toBe(true);
      await shoot(`11-side-ghost-${m < 0 ? `past${-m}` : String(m).padStart(2, '0')}`);
      const boxes = await stage.boxes();
      const at = boxes.findIndex((b) => b.layer === 'standing' && b.kind === 'ghost oncoming');
      if (m < -4) continue;
      expect(at).toBeGreaterThanOrEqual(0);
      // Behind the own rider, further left each time.
      expect(at).toBeLessThan(boxes.findIndex((b) => b.layer === 'rider'));
      expect(boxes[at]!.x0).toBeLessThan(last);
      last = boxes[at]!.x0;
    }
    expect((await show(700, { ghost: ghost(meet(700, -20)) })).size).toBe(0);
    await show(back, { group });
    await shoot('12-side-friends');
    expect(
      (await stage.boxes())
        .filter((b) => b.layer === 'standing' && b.kind.startsWith('friend'))
        .map((b) => `${b.id} ${b.kind}`)
        .sort(),
    ).toEqual(['b friend oncoming', 'c friend oncoming', 'd friend']);
    expect(stage.errors).toEqual([]);
  } finally {
    await stage.close();
  }
});
