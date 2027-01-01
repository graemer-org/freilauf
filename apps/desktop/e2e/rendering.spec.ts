/**
 * What the road view may never do (docs/rendering.md), checked all along a made-up tour with
 * houses, woods, lights, signs, crests and junctions: draw something further away over something
 * nearer, put anything over the own rider, or let two faces (lights, plates, names) overlap. And
 * the turns at its junctions.
 */
import { expect, test } from '@playwright/test';
import type { ProbeBox } from '../src/renderer/main/ui/scene/sceneProbe';
import { RIDE_EVENT_KINDS } from '../src/shared/rideEvents';
import { eventLive } from './eventLive';
import { GROUP_PICTURES, groupLive } from './groupLive';
import { openStage, type Stage } from './sceneStage';

let stage: Stage;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  stage = await openStage();
});
test.afterAll(async () => {
  await stage?.close();
});

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const across = (a: Rect, b: Rect): number => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
const down = (a: Rect, b: Rect): number => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
const overlap = (a: Rect, b: Rect, px = 1): boolean => across(a, b) > px && down(a, b) > px;
const name = (b: ProbeBox): string => `${b.kind} ${b.id}`;
const FACES = new Set(['light', 'warning', 'town', 'grade', 'street', 'sight', 'name']);

const rider = (peerId: string, label: string, gapM: number): Record<string, unknown> => ({
  peerId,
  name: label,
  powerW: 220,
  heartRateBpm: 140,
  cadenceRpm: 88,
  speedMps: 8.3,
  distanceM: 0,
  gapM,
  paused: false,
  stale: false,
});
const group = (...riders: Record<string, unknown>[]): Record<string, unknown> => ({
  group: { roomCode: 'ABCDEF', riders, mode: 'normal' },
});
const scene = () => stage.main.getByTestId('ride-scene');

test('road view: painter’s order, a clear rider and no overlapping faces anywhere', async () => {
  test.setTimeout(240_000);
  const wrong: string[] = [];
  const seen = new Set<string>();
  const last = Math.max(...Object.values(stage.places).map((p) => p.toM));
  for (let at = 5; at < last - 10; at += 23) {
    await stage.show({
      at,
      // The clock runs on, so that the traffic is somewhere else every time.
      timeMs: 1_000_000 + at * 370,
      live: group(rider('b', 'Ben', 3), rider('c', 'Clara', 14), rider('d', 'David', 60)),
    });
    const boxes = await stage.boxes();
    const own = boxes.findIndex((b) => b.layer === 'rider');
    expect(own, `own rider at ${at} m`).toBeGreaterThanOrEqual(0);
    boxes.forEach((b, i) => {
      seen.add(b.kind);
      if (i > own && b.layer !== 'label' && overlap(b, boxes[own]!))
        wrong.push(`${at} m: ${name(b)} over the own rider`);
      if (b.layer === 'label' && b.alpha > 0.5 && overlap(b, boxes[own]!))
        wrong.push(`${at} m: label ${b.id} on the own rider`);
      // Standing things from far to near (houses have an order of their own, see roadOrder.ts).
      for (const c of boxes.slice(i + 1))
        if (
          b.layer === 'standing' &&
          c.layer === 'standing' &&
          b.kind !== 'building' &&
          c.kind !== 'building' &&
          c.depth > b.depth + 0.5 &&
          overlap(b, c)
        )
          wrong.push(`${at} m: ${name(c)} (${c.depth}) over the nearer ${name(b)} (${b.depth})`);
    });
    // Whoever comes the other way passes beside the riders.
    for (const b of boxes.filter((q) => q.kind === 'traffic' || q.kind === 'cyclist'))
      for (const c of boxes.filter((q) => q.kind === 'rider' || q.layer === 'rider'))
        if (Math.abs(b.depth - c.depth) < 2.5 && overlap(b, c, 3))
          wrong.push(`${at} m: ${name(b)} runs into ${name(c)}`);
    const faces = boxes.filter((b) => FACES.has(b.kind) && b.layer !== 'hidden' && b.alpha > 0.5);
    faces.forEach((a, i) => {
      for (const b of faces.slice(i + 1))
        if (overlap(a, b)) wrong.push(`${at} m: ${name(a)} and ${name(b)} overlap`);
    });
  }
  expect(wrong).toEqual([]);
  for (const kind of [
    ...['building', 'light', 'town', 'street', 'grade', 'rider', 'name'],
    // The details along the road.
    ...['sight', 'bench', 'bus_stop', 'cross', 'shrine', 'lamp', 'fountain', 'viewpoint', 'summit'],
    ...['tree', 'hedge', 'vines', 'guard_rail', 'parked', 'traffic'],
  ])
    expect(seen, kind).toContain(kind);
  expect(stage.errors).toEqual([]);
});

test('side view: the names of the sights are over the rider, never behind them', async () => {
  test.setTimeout(120_000);
  await stage.main.getByTestId('scene-view-side').click();
  await expect(scene()).toHaveAttribute('data-view', 'side');
  const wrong: string[] = [];
  const seen = new Set<string>();
  const heads: number[] = [];
  const box = (await scene().locator('canvas').first().boundingBox())!;
  const last = Math.max(...Object.values(stage.places).map((p) => p.toM));
  try {
    for (let at = 5; at < last - 10; at += 9) {
      // Flat, then uphill out of the saddle, then downhill; the clock runs on, so that the
      // figure gets there.
      const gradePercent = at < 1000 ? 0 : at < 2200 ? 12 : -9;
      await stage.show({
        at,
        timeMs: 1_000_000 + at * 12,
        lateral: [0, 1, -1][Math.round(at / 27) % 3]!,
        live: { group: null, ride: { gradePercent, cadenceRpm: gradePercent > 0 ? 55 : 90 } },
      });
      const boxes = await stage.boxes();
      const own = boxes.find((b) => b.layer === 'rider');
      expect(own, `own rider at ${at} m`).toBeDefined();
      heads.push(own!.y0);
      const plates = boxes.filter((b) => b.kind === 'sight');
      plates.forEach((p, i) => {
        seen.add(p.id);
        if (overlap(p, own!, 0) || p.y1 > own!.y0) wrong.push(`${at} m: ${p.id} at the rider`);
        if (p.x0 < 0 || p.y0 < 0 || p.x1 > box.width) wrong.push(`${at} m: ${p.id} is cut off`);
        for (const q of plates.slice(i + 1))
          if (overlap(p, q)) wrong.push(`${at} m: ${p.id} and ${q.id} overlap`);
      });
    }
  } finally {
    await stage.main.getByTestId('scene-view-road').click();
  }
  await expect(scene()).toHaveAttribute('data-view', 'road');
  expect(wrong).toEqual([]);
  // The rider did stand up and duck in between.
  expect(Math.max(...heads) - Math.min(...heads)).toBeGreaterThan(8);
  for (const id of ['St. Mary’s Church', 'Lime Hill Windmill', 'Old Keep', 'Weir'])
    expect([...seen], id).toContain(id);
});

test('the details along the road: each group has its switch, reduced motion stops the traffic', async () => {
  const el = scene();
  const life = async (at: number): Promise<string> => {
    await stage.show({ at, live: { group: null } });
    return (await el.getAttribute('data-life')) ?? '';
  };
  const set = (scenery: Record<string, unknown>) =>
    stage.main.evaluate((v) => window.freilauf.settings.update({ scenery: v }), scenery);
  const spots = {
    trees: { at: stage.places.meadows!.fromM + 20, kinds: ['tree', 'hedge'] },
    sights: { at: stage.places.meadows!.fromM + 160, kinds: ['sight', 'plate'] },
    street: { at: stage.places.village!.fromM + 40, kinds: ['bench', 'bus_stop', 'lamp'] },
    traffic: { at: stage.places.village!.fromM + 60, kinds: ['parked'] },
    animals: { at: stage.places.finish!.fromM + 40, kinds: ['animal'] },
  };
  for (const [group, { at, kinds }] of Object.entries(spots)) {
    for (const k of kinds) expect(await life(at), group).toContain(`${k}:`);
    await set({ [group]: false });
    for (const k of kinds) await expect.poll(() => life(at)).not.toContain(`${k}:`);
    await set({ [group]: true });
    for (const k of kinds) await expect.poll(() => life(at)).toContain(`${k}:`);
  }
  // Something comes the other way sooner or later, but not when motion is to be reduced.
  const comes = async (): Promise<boolean> => {
    for (let i = 0; i < 60; i++) {
      const at = stage.places.meadows!.fromM + 60;
      await stage.show({ at, timeMs: 2_000_000 + i * 5000, live: { group: null } });
      if ((await stage.boxes()).some((b) => b.kind === 'traffic')) return true;
    }
    return false;
  };
  expect(await comes()).toBe(true);
  await stage.main.emulateMedia({ reducedMotion: 'reduce' });
  await expect(el).toHaveAttribute('data-motion', 'reduced');
  expect(await comes()).toBe(false);
  await stage.main.emulateMedia({ reducedMotion: null });
  await expect(el).toHaveAttribute('data-motion', 'full');
});

test('a light round a bend stays behind the houses on its inside, and comes out early', async () => {
  const bend = stage.places['old-bend']!;
  const light = async (at: number) => {
    await stage.show({ at, live: { group: null } });
    const boxes = await stage.boxes();
    return { boxes, i: boxes.findIndex((b) => b.kind === 'light') };
  };
  // Before the bend: not shown, or painted over by a nearer house that covers all of its head.
  for (const at of [bend.fromM - 40, bend.fromM - 20, bend.fromM]) {
    const { boxes, i } = await light(at);
    if (i < 0) continue;
    const lamp = boxes[i]!;
    expect(lamp.layer, `${at} m`).toBe('hidden');
    const over = boxes
      .slice(i + 1)
      .some((b) => b.kind === 'building' && across(b, lamp) > 0 && b.y0 < lamp.y1);
    expect(over, `a house over the light at ${at} m`).toBe(true);
  }
  // As the bend opens it is there, long before the rider reaches it.
  const { boxes, i } = await light(bend.toM - 15);
  expect(boxes[i]).toMatchObject({ layer: 'standing' });
  expect(boxes[i]!.depth).toBeGreaterThan(30);
});

test('turning off at a junction: straight up to it, round, straight on; the setting ends it', async () => {
  const end = stage.places.village!.toM;
  const el = scene();
  const yaw = async (at: number): Promise<number> => {
    await stage.show({ at, live: { group: null } });
    return stage.yaw();
  };
  await expect(el).toHaveAttribute('data-turns', /^([6-9]|\d\d)$/);
  const from = await yaw(end - 40);
  await expect(el).toHaveAttribute('data-turn', '');
  expect(Math.abs((await yaw(end - 20)) - from)).toBeLessThan(0.02);
  const steps: number[] = [];
  for (let at = end - 20; at <= end + 25; at += 1) steps.push(await yaw(at));
  // Always the same way round (to the right), without a jump, by about a right angle.
  for (let i = 1; i < steps.length; i++) {
    expect(steps[i]! - steps[i - 1]!).toBeGreaterThan(-0.01);
    expect(steps[i]! - steps[i - 1]!).toBeLessThan(0.3);
  }
  expect(steps.at(-1)! - steps[0]!).toBeGreaterThan(1.3);
  expect(steps.at(-1)! - steps[0]!).toBeLessThan(1.8);
  await yaw(end);
  await expect(el).toHaveAttribute('data-turn', 'corner');
  const ring = stage.places['ring-straight']!;
  await yaw((ring.fromM + ring.toM) / 2);
  await expect(el).toHaveAttribute('data-turn', 'ring');

  await stage.main.evaluate(() => window.freilauf.settings.update({ scenery: { turns: false } }));
  await expect(el).toHaveAttribute('data-turns', '0');
  await stage.main.evaluate(() => window.freilauf.settings.update({ scenery: { turns: true } }));
  await expect(el).not.toHaveAttribute('data-turns', '0');
});

test('quick events: in the order of depth, never on the rider, no names behind the card', async () => {
  test.setTimeout(240_000);
  const wrong: string[] = [];
  const drawn = new Set<string>();
  const sign = stage.places.village!.fromM;
  // A straight, a bend and houses close by; the event at every distance and at several moments.
  const spots = [stage.places.meadows!.fromM + 60, sign + 60, stage.places.hairpin!.fromM - 20];
  for (const kind of RIDE_EVENT_KINDS)
    for (const phase of ['announce', 'act', 'made', 'missed'] as const)
      for (const at of spots)
        for (const step of [0, 1, 2, 3]) {
          const where = `${kind} ${phase} ${step} at ${at.toFixed(0)} m`;
          const aheadM = { announce: 55, act: 30, made: 10, missed: 6 }[phase] - step * 4;
          const base = eventLive(kind, phase) as { events: { active: { aheadM: number | null } } };
          const over = {
            ageS: step * 0.9,
            progress: phase === 'made' ? 1 : phase === 'act' ? step / 3 : 0,
            ...(base.events.active.aheadM === null ? {} : { aheadM }),
          };
          await stage.show({
            at: kind === 'townSprint' ? sign - Math.max(1, aheadM) : at,
            live: {
              ...group(rider('b', 'Ben', 12), rider('c', 'Clara', 26)),
              ...eventLive(kind, phase, over),
            },
          });
          const boxes = await stage.boxes();
          const own = boxes.findIndex((b) => b.layer === 'rider');
          const canvas = (await scene().locator('canvas').first().boundingBox())!;
          const c = (await stage.main.getByTestId('event-card').boundingBox())!;
          const card = {
            x0: c.x - canvas.x,
            x1: c.x + c.width - canvas.x,
            y0: c.y - canvas.y,
            y1: c.y + c.height - canvas.y,
          } as ProbeBox;
          if (overlap(card, boxes[own]!)) wrong.push(`${where}: the card on the rider`);
          boxes.forEach((b, i) => {
            if (b.kind === 'event') {
              drawn.add(`${kind} ${phase}`);
              if (i > own) wrong.push(`${where}: over the own rider`);
              // Level with the rider means beside them.
              if (
                b.layer === 'standing' &&
                b.alpha > 0.05 &&
                b.depth < boxes[own]!.depth + 0.5 &&
                overlap(b, boxes[own]!, 3)
              )
                wrong.push(`${where}: runs into the rider`);
            }
            if (FACES.has(b.kind) && b.layer !== 'hidden' && b.alpha > 0.5 && overlap(b, card))
              wrong.push(`${where}: ${name(b)} behind the card`);
            for (const d of boxes.slice(i + 1))
              if (
                b.layer === 'standing' &&
                d.layer === 'standing' &&
                (b.kind === 'event' || d.kind === 'event') &&
                b.kind !== 'building' &&
                d.kind !== 'building' &&
                d.depth > b.depth + 0.5 &&
                overlap(b, d)
              )
                wrong.push(`${where}: ${name(d)} over the nearer ${name(b)}`);
          });
        }
  expect(wrong).toEqual([]);
  for (const what of ['dog act', 'tractor act', 'car made', 'cow act', 'crossing act'])
    expect(drawn, what).toContain(what);
  for (const what of ['pothole act', 'branch act', 'townSprint missed'])
    expect(drawn, what).toContain(what);
  expect(stage.errors).toEqual([]);
});

test('simulated groups: beside or in line, never through the rider or each other, one label', async () => {
  test.setTimeout(180_000);
  const wrong: string[] = [];
  const labelled = new Set<string>();
  const last = Math.max(...Object.values(stage.places).map((p) => p.toM));
  for (const [at, lateral] of [
    [stage.places.meadows!.fromM + 60, 0],
    [stage.places.village!.toM - 30, 0],
    [stage.places.climb!.fromM + 60, 0.4],
    [Math.min(last - 100, stage.places.descent!.fromM + 40), -0.2],
  ] as const)
    for (const kind of ['touring', 'pair', 'strongRider'] as const)
      for (const picture of GROUP_PICTURES) {
        const where = `${kind} ${picture} at ${Math.round(at)} m`;
        await stage.show({
          at,
          lateral,
          live: { ...group(rider('b', 'Ben', 30)), ...groupLive(kind, picture) },
        });
        const boxes = await stage.boxes();
        const own = boxes.findIndex((b) => b.layer === 'rider');
        const riders = boxes.filter((b) => b.kind === 'group');
        boxes.forEach((b, i) => {
          if (b.kind !== 'group') return;
          if (i > own) wrong.push(`${where}: over the own rider`);
          // Whoever is that close to the lens is gone.
          if (b.y1 - b.y0 > 1.35 * (boxes[own]!.y1 - boxes[own]!.y0))
            wrong.push(`${where}: a giant beside the rider`);
          // Level with the rider means beside them.
          if (Math.abs(b.depth - boxes[own]!.depth) < 1.2 && overlap(b, boxes[own]!, 4))
            wrong.push(`${where}: runs into the rider`);
        });
        for (const [i, a] of riders.entries())
          for (const b of riders.slice(i + 1)) {
            if (Math.abs(a.depth - b.depth) < 1.5 && overlap(a, b, 4))
              wrong.push(`${where}: two riders in one place`);
            if (b.depth > a.depth + 0.5) wrong.push(`${where}: the farther one drawn later`);
          }
        const labels = boxes.filter(
          (b) => b.layer === 'label' && b.alpha > 0.5 && /simulated/.test(b.id),
        );
        if (labels.length > 1) wrong.push(`${where}: ${labels.length} labels`);
        if (labels.length === 1) labelled.add(picture);
        for (const l of labels)
          for (const b of boxes)
            if (
              b !== l &&
              b.layer === 'label' &&
              b.alpha > 0.5 &&
              FACES.has(b.kind) &&
              overlap(b, l)
            )
              wrong.push(`${where}: ${name(b)} on the label`);
        for (const l of labels) if (overlap(l, boxes[own]!)) wrong.push(`${where}: label on rider`);
      }
  expect(wrong).toEqual([]);
  for (const picture of ['passing', 'in', 'dropped', 'far', 'catching'])
    expect(labelled, picture).toContain(picture);
  expect(stage.errors).toEqual([]);
});

test('simulated groups in the side view: opaque, behind the rider, no card on any of them', async () => {
  test.setTimeout(240_000);
  await stage.main.getByTestId('scene-view-side').click();
  await expect(scene()).toHaveAttribute('data-view', 'side');
  const wrong: string[] = [];
  const ghostLive = {
    status: 'racing',
    label: 'Last ride',
    gapM: -9,
    gapS: -1.1,
    aheadM: 9,
    speedMps: 8,
    ghostDone: false,
    note: null,
    splits: [],
  };
  let shots = 0;
  const normal = await stage.main.evaluate(() => [innerWidth, innerHeight]);
  let time = 1_000_000;
  try {
    for (const size of [normal, [1500, 1000]]) {
      await stage.size(size[0]!, size[1]!);
      for (const gradePercent of [-8, -3, 0, 1.1, 1.6, 4, 9])
        for (const withGhost of [false, true])
          for (const picture of GROUP_PICTURES) {
            if (picture === 'asked' && gradePercent >= 4) continue; // never asked there
            const where = `${size[0]}: ${picture} at ${gradePercent} %${withGhost ? ' with ghost' : ''}`;
            const shot = {
              at: stage.places.meadows!.fromM + 60,
              live: {
                group: null,
                ghost: withGhost ? ghostLive : null,
                ride: { gradePercent },
                ...groupLive('touring', picture),
              },
            };
            await stage.show({ ...shot, timeMs: (time += 60_000) });
            await expect(scene()).toHaveAttribute('data-grade', gradePercent.toFixed(1));
            shots++;
            const boxes = await stage.boxes();
            const own = boxes.findIndex((b) => b.layer === 'rider');
            const riders = boxes.filter((b) => b.kind === 'group');
            if (boxes.some((b, i) => b.kind === 'group' && i > own))
              wrong.push(`${where}: over the own rider`);
            if (riders.some((r) => r.alpha < 1)) wrong.push(`${where}: see-through`);
            const label = boxes.find((b) => b.kind === 'grade')!;
            for (const r of [...riders, boxes[own]!])
              if (overlap(r, label, 0)) wrong.push(`${where}: the gradient on a rider`);
            const overlays = await stage.main.evaluate(() => {
              const root = document.querySelector('[data-testid="ride-scene"]')!;
              const o = root.querySelector('canvas')!.getBoundingClientRect();
              const pick = '.grp-card, .draft-chip, .ghost-chip, .scene-switch, .scene-attribution';
              const all = [...root.querySelectorAll<HTMLElement>(pick)];
              return all
                .filter((e) => e.offsetWidth > 0)
                .map((e) => {
                  const r = e.getBoundingClientRect();
                  return {
                    id: e.className.split(' ').at(-2) ?? e.className,
                    x0: r.x - o.x,
                    x1: r.right - o.x,
                    y0: r.y - o.y,
                    y1: r.bottom - o.y,
                  };
                });
            });
            const hit = (a: Rect, b: Rect): boolean =>
              Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 &&
              Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 2;
            overlays.forEach((a, i) => {
              if (hit(a, label)) wrong.push(`${where}: ${a.id} on the gradient`);
              for (const b of overlays.slice(i + 1))
                if (hit(a, b)) wrong.push(`${where}: ${a.id} on ${b.id}`);
            });
            for (const r of [boxes[own]!, ...boxes.filter((b) => b.layer === 'part')])
              for (const o of overlays)
                if (hit(o, r)) wrong.push(`${where}: ${o.id} on ${r.kind} ${r.id}`);
          }
    }
  } finally {
    await stage.size(normal[0]!, normal[1]!);
    await stage.main.getByTestId('scene-view-road').click();
  }
  expect(wrong).toEqual([]);
  expect(shots).toBeGreaterThan(200);
  expect(stage.errors).toEqual([]);
});

test('friends in the side view: opaque, behind the rider, names on no head; only the ghost is see-through', async () => {
  test.setTimeout(240_000);
  await stage.main.getByTestId('scene-view-side').click();
  await expect(scene()).toHaveAttribute('data-view', 'side');
  const wrong: string[] = [];
  const ghostLive = {
    status: 'racing',
    label: 'Last ride',
    gapM: -9,
    gapS: -1.1,
    aheadM: 9,
    speedMps: 8,
    ghostDone: false,
    note: null,
    splits: [],
  };
  const packs: [string, number[]][] = [
    ['level', [0.3, -0.4]],
    ['ahead', [3, 8, 20]],
    ['behind', [-3, -8, -20]],
    ['around', [2, 5, -4]],
    ['a crowd', [1, 2, 3, 4, -1, -2, -3]],
    ['far', [70, -70, 95]],
  ];
  const people = ['Ben', 'Clara', 'Maximilian', 'David', 'Eva', 'Finn', 'Greta'];
  let time = 3_000_000;
  let named = 0;
  try {
    for (const gradePercent of [-8, 0, 3, 9])
      for (const lateral of [-1, 0, 1])
        for (const withGhost of [false, true])
          for (const [what, gaps] of packs) {
            const where = `${what} at ${gradePercent} %, lateral ${lateral}${withGhost ? ', ghost' : ''}`;
            await stage.show({
              at: stage.places.meadows!.fromM + 60,
              lateral,
              timeMs: (time += 1000),
              live: {
                ...group(...gaps.map((g, i) => rider(`p${i}`, people[i]!, g))),
                ghost: withGhost ? ghostLive : null,
                ride: { gradePercent, cadenceRpm: gradePercent > 5 ? 55 : 90 },
              },
            });
            const boxes = await stage.boxes();
            const own = boxes.findIndex((b) => b.layer === 'rider');
            const friends = boxes.filter((b) => b.kind === 'friend' && b.layer === 'standing');
            if (what !== 'far') expect(friends.length, where).toBe(gaps.length);
            if (friends.some((b) => b.alpha < 1)) wrong.push(`${where}: a see-through friend`);
            const ghosts = boxes.filter((b) => b.kind === 'ghost' && b.layer === 'standing');
            expect(ghosts.length, where).toBe(withGhost ? 1 : 0);
            if (ghosts.some((b) => b.alpha > 0.5)) wrong.push(`${where}: a solid ghost`);
            if (boxes.some((b, i) => i > own && b.layer === 'standing'))
              wrong.push(`${where}: over the own rider`);
            const heads = boxes.filter((b) => b.layer === 'head');
            expect(heads.filter((b) => b.id === 'own').length, where).toBe(1);
            const labels = boxes.filter((b) => b.layer === 'label' && b.kind === 'name');
            named += labels.length;
            if (what !== 'far' && what !== 'a crowd' && labels.length < gaps.length)
              wrong.push(`${where}: a name is missing`);
            labels.forEach((l, i) => {
              for (const head of heads)
                if (overlap(l, head)) wrong.push(`${where}: ${l.id} on a head`);
              for (const m of labels.slice(i + 1))
                if (overlap(l, m)) wrong.push(`${where}: ${l.id} on ${m.id}`);
            });
          }
  } finally {
    await stage.main.getByTestId('scene-view-road').click();
  }
  expect(wrong).toEqual([]);
  expect(named).toBeGreaterThan(300);
  expect(stage.errors).toEqual([]);
});

const rumble = () => {
  const timer = { remainingS: 9, durationS: 20 };
  return {
    blocked: null,
    held: null,
    hand: [],
    capacity: 2,
    canActivate: false,
    effect: null,
    challenge: null,
    // Beyond the side view: the chip at the end of the road says how far.
    upcoming: [60],
    raceOffsetM: 0,
    picked: 0,
    used: 0,
    event: null,
    rumble: {
      slots: ['tool', 'tool'],
      slotNotes: ['Only with a flat or chain off', 'Only with a flat or chain off'],
      slotTargets: [null, null],
      hit: { kind: 'hornets', by: 'Ben', ...timer },
      cape: timer,
      protection: null,
      incoming: null,
      outgoing: null,
      puddles: [],
      lossM: -8,
      gainM: 12,
    },
  };
};
const GHOST = {
  status: 'racing',
  label: 'Last ride',
  gapM: -9,
  gapS: -1.1,
  aheadM: 9,
  speedMps: 8,
  ghostDone: false,
  note: null,
  splits: [],
};
const WIND = {
  headMps: 3,
  crossMps: 1,
  relativeDeg: 20,
  speed10Mps: 5,
  fromDeg: 200,
  gustMps: 8,
  tempC: 14,
  precipMm: 0,
  code: 1,
  label: '14 June 2025',
  active: true,
};

test('the overlays leave the rider and each other alone', async () => {
  await stage.show({
    at: stage.places.village!.fromM + 60,
    live: {
      ...group(rider('b', 'Ben', 18)),
      braking: 0.6,
      ...eventLive('pothole', 'announce'),
      draft: groupLive('touring', 'in').draft,
      powerUps: rumble(),
    },
  });
  const own = (await stage.boxes()).find((b) => b.layer === 'rider')!;
  const found = await stage.main.evaluate(() => {
    const root = document.querySelector('[data-testid="ride-scene"]')!;
    const o = root.querySelector('canvas')!.getBoundingClientRect();
    const pick =
      '.ev-card, .draft-chip, .scene-brake, .scene-switch, .rb-chip, .rb-item, .scene-attribution, .brake-cue';
    return [...root.querySelectorAll<HTMLElement>(pick)].map((e) => {
      const r = e.getBoundingClientRect();
      const cut = [...e.querySelectorAll<HTMLElement>('*')].some(
        (c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflow === 'hidden',
      );
      return {
        what: e.className,
        cut,
        x0: r.x - o.x,
        x1: r.right - o.x,
        y0: r.y - o.y,
        y1: r.bottom - o.y,
      };
    });
  });
  expect(found.length).toBeGreaterThanOrEqual(7);
  for (const [i, a] of found.entries()) {
    const hit = (b: { x0: number; x1: number; y0: number; y1: number }): boolean =>
      Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 &&
      Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1;
    expect(hit(own), `${a.what} on the rider`).toBe(false);
    expect(a.cut, `${a.what} cuts its text`).toBe(false);
    for (const b of found.slice(i + 1))
      expect(hit(b), `${JSON.stringify(a)} on ${JSON.stringify(b)}`).toBe(false);
  }
});

/** The power-ups outside a Rumble: an item in hand and an effort challenge. */
const dock = () => ({
  ...rumble(),
  rumble: undefined,
  held: 'slipstream',
  capacity: 1,
  challenge: { phase: 'offered', targetW: 260, holdS: 20, heldS: 0, remainingS: 40, powerW: 190 },
});

/** A new one each time: only what is new is told. */
let cues = 0;
const cue = () => ({ type: 'skipped', kind: 'bottle', seq: ++cues });

/** What can be around at once; an event may also come while a reminder is there. */
const COMPANY: Record<string, () => Record<string, unknown>> = {
  nothing: () => ({}),
  'an event': () => eventLive('pothole', 'act'),
  'ghost, draft and group': () => ({ ghost: GHOST, ...groupLive('touring', 'in') }),
  'ghost and event': () => ({ ghost: GHOST, ...eventLive('dog', 'act') }),
  'a question, wind and brake': () => ({
    wind: WIND,
    braking: 0.5,
    ...groupLive('touring', 'asked'),
  }),
  'uphill in a group': () => ({
    ...groupLive('touring', 'in'),
    ride: { gradePercent: 9 },
    wind: WIND,
  }),
  'ghost, draft, group and wind': () => ({
    ghost: GHOST,
    wind: WIND,
    ...groupLive('touring', 'in'),
  }),
  'event, draft and wind': () => ({
    wind: WIND,
    draft: groupLive('touring', 'in').draft,
    ...eventLive('pothole', 'act'),
  }),
  'a question with everything': () => ({
    ghost: GHOST,
    wind: WIND,
    braking: 0.5,
    powerUps: { ...dock(), event: cue() },
    ...groupLive('touring', 'asked'),
  }),
  'a question in a Rumble': () => ({
    ...group(rider('b', 'Ben', 18)),
    powerUps: rumble(),
    wind: WIND,
    ...groupLive('touring', 'asked'),
  }),
  'Rumble with a notice': () => ({
    ...group(rider('b', 'Ben', 18)),
    wind: WIND,
    powerUps: { ...rumble(), event: cue() },
  }),
  'uphill with everything': () => ({
    ghost: GHOST,
    wind: WIND,
    powerUps: dock(),
    ...groupLive('touring', 'in'),
    ride: { gradePercent: 9 },
  }),
  'downhill in a group with power-ups': () => ({
    wind: WIND,
    powerUps: dock(),
    ...groupLive('touring', 'in'),
    ride: { gradePercent: -8 },
  }),
  'friends all round': () => ({
    ...group(rider('b', 'Ben', 12), rider('c', 'Cleo', 2.5), rider('d', 'Dora', -5)),
    wind: WIND,
    powerUps: dock(),
  }),
  'a feed bag beyond the others': () => ({
    ...group(rider('b', 'Ben', 24), rider('c', 'Cleo', 60), rider('d', 'Dora', -5)),
    powerUps: rumble(),
  }),
  'a gate beyond the others': () => ({
    ...group(rider('b', 'Ben', 24), rider('c', 'Cleo', 60), rider('d', 'Dora', -5)),
    powerUps: { ...dock(), held: null, challenge: null },
  }),
  'a gate uphill': () => ({
    ...group(rider('b', 'Ben', 24), rider('c', 'Cleo', 60)),
    powerUps: { ...dock(), held: null, challenge: null },
    ride: { gradePercent: 9 },
  }),
  'a gate downhill': () => ({
    ...group(rider('b', 'Ben', 24), rider('c', 'Cleo', 60)),
    powerUps: { ...dock(), held: null, challenge: null },
    ride: { gradePercent: -8 },
  }),
  'downhill with a ghost': () => ({ ghost: GHOST, ride: { gradePercent: -8 } }),
  Rumble: () => ({ ...group(rider('b', 'Ben', 18)), powerUps: rumble() }),
  'Rumble with an event and draft': () => ({
    ...group(rider('b', 'Ben', 18)),
    powerUps: rumble(),
    draft: groupLive('touring', 'in').draft,
    ...eventLive('pothole', 'announce'),
  }),
};

test('the cards in the scene stay put while only their numbers change', async () => {
  const live = (gapM: number, savedW: number, headMps: number) => {
    const g = groupLive('touring', 'in');
    return {
      ghost: { ...GHOST, gapM, gapS: gapM / 8 },
      wind: { ...WIND, headMps },
      ...g,
      draft: { ...(g.draft as object), savedW },
    };
  };
  const places = () =>
    scene()
      .locator('[data-spot]:not([data-form="none"])')
      .evaluateAll((all) =>
        all.map((e) => {
          const { left, top, right, bottom } = (e as HTMLElement).style;
          const { form, spot } = (e as HTMLElement).dataset;
          return [e.className.split(' ')[0], form, spot, left, top, right, bottom].join(' ');
        }),
      );
  const at = stage.places.village!.fromM + 60;
  await stage.show({ at, live: live(-9, 44, 3) });
  const before = await places();
  expect(before.length).toBeGreaterThanOrEqual(6);
  // Two digits more on the ghost's chip: only the wind beside it goes aside, and stays there.
  await stage.show({ at, live: live(-14, 48, 4) });
  const wide = await places();
  const rest = (all: string[]) => all.filter((p) => !p.startsWith('wind-chip'));
  expect(rest(wide)).toEqual(rest(before));
  expect(wide.find((p) => p.startsWith('wind-chip'))).toMatch(/ full (over|top left) /);
  for (const numbers of [live(-8, 9, 2.6), live(-12.4, 51, 4), live(-9, 44, 3)]) {
    await stage.show({ at, live: numbers });
    expect(await places()).toEqual(wide);
  }
  // Side view: nor while a friend ahead comes closer and goes, or the slope changes a little.
  await stage.main.getByTestId('scene-view-side').click();
  try {
    const seen = new Set<string>();
    for (const [i, gapM] of [70, 30, 12, 4, 1, 25].entries()) {
      await stage.show({
        at,
        live: {
          ...group(rider('b', 'Ben', gapM)),
          ghost: GHOST,
          wind: WIND,
          powerUps: dock(),
          ride: { gradePercent: i % 2 ? 0.4 : -0.3 },
        },
      });
      seen.add((await places()).join('\n'));
    }
    expect([...seen]).toHaveLength(1);
  } finally {
    await stage.main.getByTestId('scene-view-road').click();
  }
});

test('no card or chip in the scene covers another or the rider, and a reminder moves nothing', async () => {
  test.setTimeout(600_000);
  const { main } = stage;
  const reminder = (kinds: string[], text: string) => ({
    seq: kinds.length,
    kinds,
    text,
    sounds: [],
  });
  const long = reminder(['drink', 'eat'], 'Bottle on the left + Gel in the pocket');
  const short = reminder(['drink'], '');
  const look = () =>
    main.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="ride-scene"]')!;
      const o = root.querySelector('canvas')!.getBoundingClientRect();
      const box = (e: Element) => {
        const r = e.getBoundingClientRect();
        return {
          what: e.className || (e.textContent ?? ''),
          form: (e as HTMLElement).dataset.form ?? '',
          inScene: root.contains(e),
          cut: [e, ...e.querySelectorAll('strong')].some(
            (c) => c.clientWidth > 1 && c.scrollWidth > c.clientWidth + 1,
          ),
          x0: r.left - o.left,
          x1: r.right - o.left,
          y0: r.top - o.top,
          y1: r.bottom - o.top,
        };
      };
      const chips = [...document.querySelectorAll('[data-testid="reminder"]')];
      const chip = chips[0];
      const cards =
        '.ev-card, .draft-chip, .wind-chip, .ghost-chip, .scene-brake, .scene-switch, .scene-attribution, .rb-chip, .rb-item, .rb-notice, .rb-incoming, .rb-line, .pu-card, .pu-cue, .pu-gain, .gate-chip';
      const tools = '.ride-top button, .ride-top .badge, .ride-top .dot';
      return {
        chips: chips.length,
        place: chip?.getAttribute('data-place') ?? null,
        spot: chip?.closest<HTMLElement>('.rem-hud')?.dataset.spot ?? null,
        chip: chip ? box(chip) : null,
        cut: chip
          ? [...chip.querySelectorAll('.rem-title')].some(
              (t) => t.getBoundingClientRect().right > chip.getBoundingClientRect().right,
            )
          : false,
        others: [...root.querySelectorAll(cards), ...document.querySelectorAll(tools)]
          .filter((e) => !e.closest('.rem-slot, .rem-hud'))
          .map(box)
          .filter((b) => b.x1 > b.x0),
        out: [...root.querySelectorAll('[data-form="none"]:not(.rem-hud, [hidden])')].map(
          (e) => e.className,
        ),
        width: o.width,
        height: o.height,
        top: o.top,
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      };
    });
  // Only where things come to rest is compared.
  const still = await main.addStyleTag({
    content: '*, *::before { animation: none !important; transition: none !important; }',
  });
  const spots = new Set<string>();
  let gates = 0;
  const wrong: string[] = [];
  const out = new Set<string>();
  try {
    for (const [w, h] of [
      [1920, 1080],
      [1500, 900],
      [1280, 860],
      [1100, 760],
      [900, 640],
      [720, 480],
    ] as const) {
      await stage.size(w, h);
      for (const view of ['road', 'side'] as const) {
        // In the smallest window the event's card covers the switch.
        await main.getByTestId(`scene-view-${view}`).dispatchEvent('click');
        for (const [name, live] of Object.entries(COMPANY))
          for (const active of [short, long]) {
            const where = `${w}×${h} ${view}, ${name}, ${active === long ? 'both' : 'drink'}`;
            const show = (r: object | null, lateral = 0) =>
              stage.show({
                at: stage.places.village!.fromM + 60,
                lateral,
                live: { ...live(), reminders: { active: r } },
              });
            await show(null);
            const before = await look();
            await show(active);
            const after = await look();
            if (after.chips !== 1 || !after.chip) {
              wrong.push(`${where}: ${after.chips} reminders`);
              continue;
            }
            const { chip } = after;
            for (const what of after.out)
              out.add(`${w} ${view}, ${name}: ${what.split(' ').at(-1)}`);
            // Everything in the scene, against everything else in it.
            const inside = after.others.filter((b) => b.inScene);
            const gate = inside.some((b) => b.what === 'gate-chip');
            if (gate) gates++;
            else if (view === 'side' && /^a (gate|feed bag)/.test(name) && w >= 900)
              wrong.push(`${where}: no way to the next gate`);
            const cards = after.place === 'scene' ? [...inside, { ...chip, cut: false }] : inside;
            cards.forEach((a, i) => {
              if (a.cut) wrong.push(`${where}: ${a.what} (${a.form}) is cut`);
              if (a.x0 < 0 || a.y0 < 0 || a.x1 > after.width || a.y1 > after.height)
                wrong.push(`${where}: ${a.what} is outside the scene`);
              for (const b of cards.slice(i + 1))
                if (overlap(a, b)) wrong.push(`${where}: ${a.what} on ${b.what}`);
            });
            // The road view's gradient, under the ghost's chip.
            const ghost = inside.find((b) => b.what.includes('ghost-chip'));
            const y0 = ghost ? ghost.y1 + 6 : Math.max(8, after.height * 0.03);
            const grade = { x0: after.width - 80, x1: after.width, y0, y1: y0 + 20 };
            if (view === 'road')
              for (const a of cards)
                if (overlap(a, grade)) wrong.push(`${where}: ${a.what} on the gradient`);
            // The road ahead up to the horizon, and the sky over it but for one row.
            const over = Math.max(0.22 * after.height, 3.2 * after.rem) + 1;
            if (view === 'road')
              for (const a of cards)
                if (a.x1 > 0.43 * after.width + 1.5 && a.x0 < 0.6 * after.width && a.y1 > over)
                  wrong.push(`${where}: ${a.what} in the middle, down to ${a.y1}`);
            for (const lateral of [-1, 0, 1]) {
              await show(active, lateral);
              for (const b of await stage.boxes())
                if (b.layer === 'cape') {
                  // An ellipse: its corners are free.
                  const [rx, ry] = [(b.x1 - b.x0) / 2, (b.y1 - b.y0) / 2];
                  const [x, y] = [b.x0 + rx, b.y0 + ry];
                  const to = (at: number, lo: number, hi: number) => Math.max(lo - at, at - hi, 0);
                  for (const a of cards)
                    if (
                      view === 'side' &&
                      Math.hypot(to(x, a.x0, a.x1) / rx, to(y, a.y0, a.y1) / ry) < 1
                    )
                      wrong.push(`${where}: ${a.what} on the cape at ${lateral}`);
                } else if (
                  b.layer === 'rider' ||
                  (view === 'side' && b.layer === 'part') ||
                  (b.layer === 'label' && b.kind === 'grade')
                )
                  for (const a of cards)
                    if (overlap(a, b))
                      wrong.push(`${where}: ${a.what} on the ${b.layer} ${b.id} at ${lateral}`);
            }
            const key = `${after.place}${after.spot ? ` ${view} ${after.spot}` : ''}`;
            spots.add(key);
            if (after.cut) wrong.push(`${where}: the title is cut`);
            for (const b of after.others)
              if (!b.inScene && overlap(chip, b)) wrong.push(`${where} (${key}): on ${b.what}`);
            // Everything else is where it was, but for the way to the next gate.
            const place = (l: typeof before): string =>
              l.others
                .filter((b) => b.inScene && b.what !== 'gate-chip')
                .map((b) => `${b.what} ${Math.round(b.x0)} ${Math.round(b.y0)}`)
                .join();
            if (Math.abs(after.top - before.top) > 0.6 || place(after) !== place(before))
              wrong.push(`${where}: something moves: ${place(before)} → ${place(after)}`);
            const small = after.width < 520 || after.height < 300;
            // A full scene, or long words in a rather small one, may leave no room.
            const full =
              /Rumble|everything|power-ups|all round|^a (gate|feed bag)/.test(name) ||
              (w < 1920 && active === long && /group/.test(name)) ||
              (w < 1280 && (active === long || /^uphill|group and wind/.test(name)));
            if (small ? after.place !== 'row' : !full && after.place !== 'scene')
              wrong.push(`${where}: in the ${after.place}: ${place(after)}`);
          }
      }
    }
  } finally {
    await still.evaluate((e) => e.parentNode?.removeChild(e));
    await stage.size(1280, 860);
    await main.getByTestId('scene-view-road').dispatchEvent('click');
  }
  expect(wrong).toEqual([]);
  expect(gates).toBeGreaterThan(50);
  // Only small windows have no room for all; the way to the next gate is the first to go.
  expect([...out].filter((o) => Number.parseInt(o) >= 1100 && !o.endsWith('gate-chip'))).toEqual(
    [],
  );
  expect([...spots].sort()).toEqual([
    'row',
    'scene road right',
    'scene road top left',
    'scene side bottom',
    'scene side top',
  ]);
  expect(stage.errors).toEqual([]);
});
