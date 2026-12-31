/** Drafting and simulated groups (docs/drafting.md), forced through their tuning in simulation mode. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { atStart, finishRide, launch, openRideView, press, windows } from './helpers';

const QUICK = {
  notBeforeS: 6,
  gapS: [8, 8],
  aheadShare: 0,
  kinds: ['touring'],
  askAfterS: [400, 400],
  askS: 40,
  pullS: 10,
};
/** FREILAUF_DRAFT_SHOTS: a folder for pictures along the way (a tool, not a check). */
const shots = process.env.FREILAUF_DRAFT_SHOTS;

async function start(name: string, tuning: object) {
  const app = await launch(
    fs.mkdtempSync(path.join(os.tmpdir(), `freilauf-e2e-${name}-`)),
    shots ? ['--force-device-scale-factor=2'] : [],
  );
  const { main, overlay } = await windows(app);
  const errors: string[] = [];
  for (const page of [main, overlay]) {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  }
  await atStart(main);
  await main.evaluate((t) => {
    localStorage.setItem('freilauf.groups.tuning', JSON.stringify(t));
    // Other things stay out of the way: this is about groups.
    localStorage.setItem('freilauf.events.tuning', JSON.stringify({ notBeforeS: 7000 }));
    globalThis.__freilaufScene = {};
    globalThis.__freilaufCues = [];
  }, tuning);
  await main.evaluate(() => window.freilauf.settings.update({ powerUps: { enabled: false } }));
  return { app, main, overlay, errors };
}
async function shot(main: Page, name: string, id?: string): Promise<void> {
  if (!shots) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await main.emulateMedia({ colorScheme });
    await main.waitForTimeout(250);
    const dir = path.join(shots, colorScheme);
    fs.mkdirSync(dir, { recursive: true });
    await (id ? main.getByTestId(id) : main).screenshot({ path: path.join(dir, `${name}.png`) });
  }
}

/** A rider in the page who holds on to a group, takes a turn, or lets go, as the test says. */
type Will = 'hang on' | 'let go' | 'steady';
const ride = (main: Page, will: Will): Promise<void> =>
  main.evaluate((w) => {
    interface Live {
      ride: { speedMps: number };
      passing?: {
        active: {
          phase: string;
          joined: boolean;
          speedMps: number;
          riders: { gapM: number }[];
          turn: { phase: string } | null;
        } | null;
      };
    }
    const g = globalThis as unknown as {
      __will?: string;
      __rider?: ReturnType<typeof setInterval>;
      __freilaufSimTrainer: { setRiderEffort(w: number): void };
    };
    g.__will = w;
    g.__rider ??= setInterval(() => {
      const live = globalThis.__freilaufScene?.store?.getState().live as unknown as Live | null;
      const a = live?.passing?.active;
      const set = (watts: number): void => g.__freilaufSimTrainer.setRiderEffort(watts);
      if (g.__will === 'let go') return set(60);
      if (g.__will === 'steady' || !live || !a || a.phase === 'coming') return set(170);
      const tail = a.riders.at(-1)!.gapM;
      if (!a.joined) return set(tail > -2 && a.phase !== 'leaving' ? 320 : 170);
      if (a.turn?.phase === 'front' || a.turn?.phase === 'toFront') return set(200);
      set(Math.max(30, 135 + 25 * (tail - 2.4) + 60 * (a.speedMps - live.ride.speedMps)));
    }, 250);
  }, will);
/** Wind resistance the simulated trainer was told last, and the most it ever was. */
const drag = (main: Page): Promise<{ last: number; most: number }> =>
  main.evaluate(() => {
    const { commands } = (
      globalThis as unknown as {
        __freilaufSimTrainer: {
          commands: { type: string; params?: { windResistanceKgM: number } }[];
        };
      }
    ).__freilaufSimTrainer;
    const all = commands.flatMap((c) =>
      c.type === 'simulation' ? [c.params!.windResistanceKgM] : [],
    );
    return { last: all.at(-1)!, most: Math.max(...all) };
  });
const cues = (main: Page): Promise<string[]> =>
  main.evaluate(() =>
    (globalThis.__freilaufCues ?? [])
      .map((c) => c.name)
      .filter((n) => /^(group-coming|group-turn|draft-)/.test(n)),
  );
const card = (main: Page) => main.getByTestId('group-card');

test('hang on, feel the draft, get dropped: lighter trainer, sounds, overlay, the mark', async () => {
  test.setTimeout(240_000);
  const { app, main, overlay, errors } = await start('draft', QUICK);
  try {
    await main.getByTestId('ride-kind-route').click();
    const row = main.getByTestId('route-row').filter({ hasText: 'Rolling loop' });
    await row.getByTestId('route-select').click();
    await row.getByTestId('route-go-ride').click();
    await expect(main.getByTestId('start-groups-toggle')).toBeChecked();
    await shot(main, 'start-dialog', 'start-summary');
    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('ride-start').click();
    await main.getByTestId('stat-power').click();
    await ride(main, 'hang on');

    await expect(card(main)).toContainText('Group coming – ', { timeout: 40_000 });
    await expect(card(main)).toContainText('simulated');
    await expect(overlay.getByTestId('overlay-powerup-group')).toContainText('Group coming');
    await expect(main.getByTestId('ride-scene')).toHaveAttribute('data-group', /^touring:/);
    await shot(main, 'live-1-coming');
    await expect(card(main)).toHaveAttribute('data-phase', 'in', { timeout: 60_000 });
    const chip = main.getByTestId('draft-chip');
    await expect(chip).toContainText(/Draft −\d+ %/, { timeout: 30_000 });
    await expect
      .poll(async () => Number(await chip.getAttribute('data-saving')), { timeout: 60_000 })
      .toBeGreaterThan(0.2);
    await expect(chip).toContainText('W saved');
    await expect(overlay.getByTestId('overlay-powerup-draft')).toContainText('Draft −');
    await expect
      .poll(async () => (await drag(main)).last / (await drag(main)).most, { timeout: 20_000 })
      .toBeLessThan(0.85);
    await shot(main, 'live-2-in-the-draft');
    await main.getByTestId('scene-view-side').click();
    await expect(main.getByTestId('ride-scene')).toHaveAttribute('data-group', /^touring:/);
    await main.waitForTimeout(500);
    await shot(main, 'live-3-side-view');
    await main.getByTestId('scene-view-road').click();

    await ride(main, 'let go');
    await expect(card(main)).toContainText('You let them go', { timeout: 90_000 });
    await shot(main, 'live-4-dropped');
    await ride(main, 'steady');
    await expect(chip).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(async () => (await drag(main)).last / (await drag(main)).most, { timeout: 20_000 })
      .toBeGreaterThan(0.95);
    const heard = await cues(main);
    expect(heard.slice(0, 2)).toEqual(['group-coming', 'draft-on']);
    expect(heard).toContain('draft-off');

    await finishRide(main);
    await expect(main.getByTestId('summary-drafting')).toContainText('With drafting');
    await expect(main.getByTestId('summary-drafting')).toContainText('one group joined');
    await shot(main, 'summary');
    const stored = await main.evaluate(async () => {
      const [ride] = await window.freilauf.rides.list();
      const full = await window.freilauf.rides.load(ride!.id);
      return { item: ride!.drafting, ride: full!.drafting, recap: full!.recap?.drafting };
    });
    expect(stored.item).toBe(true);
    expect(stored.ride!.timeS).toBeGreaterThan(5);
    expect(stored.recap).toMatchObject({ groups: 1 });
    await main.getByTestId('summary-done').click();
    await main.getByTestId('nav-activity').click();
    await expect(main.getByTestId('history-drafting').first()).toHaveText('with drafting');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a turn at the front: chosen with the d-pad and the arrows, taken with T; G sends them away for this ride only', async () => {
  test.setTimeout(240_000);
  const { app, main, errors } = await start('draft-turn', { ...QUICK, askAfterS: [12, 12] });
  try {
    // Without a route: the group is in the side view.
    await openRideView(main);
    await main.getByTestId('ride-start').click();
    await main.getByTestId('stat-power').click();
    await ride(main, 'hang on');
    await expect(main.getByTestId('group-turn-yes')).toBeVisible({ timeout: 120_000 });
    await expect(main.locator('.shortcuts')).toContainText('A yes');
    const picked = main.locator('.grp-answers .is-picked');
    await expect(picked).toHaveAttribute('data-testid', 'group-turn-yes');
    await expect(picked.locator('.prompt-hint')).toHaveAttribute('data-hint', 'A');
    await press(main, 'right');
    await expect(picked).toHaveAttribute('data-testid', 'group-turn-no');
    await main.keyboard.press('ArrowLeft');
    await expect(picked).toHaveAttribute('data-testid', 'group-turn-yes');
    await main.keyboard.press('t');
    await expect(card(main)).toContainText('You lead', { timeout: 60_000 });
    await expect(card(main)).toContainText('Thanks!', { timeout: 40_000 });
    expect(await cues(main)).toEqual(expect.arrayContaining(['group-turn', 'group-turn-done']));

    await main.keyboard.press('g');
    await expect(card(main)).toHaveCount(0);
    await expect(main.getByTestId('groups-tool')).toHaveAttribute('aria-pressed', 'false');
    await expect(main.getByTestId('ride-scene')).toHaveAttribute('data-group', '', {
      timeout: 5_000,
    });
    await main.waitForTimeout(20_000);
    await expect(card(main)).toHaveCount(0);
    await main.getByTestId('groups-tool').click();
    await expect(card(main)).toBeVisible({ timeout: 40_000 });
    await main.keyboard.press('g');
    await finishRide(main);
    await expect(main.getByTestId('summary-drafting')).toContainText('one turn at the front');
    await main.getByTestId('summary-done').click();
    // What was said applied to that ride.
    await expect(main.getByTestId('start-groups-toggle')).toBeChecked();
    expect((await main.evaluate(() => window.freilauf.settings.get())).drafting).toEqual({
      enabled: true,
      ghost: false,
      groups: 'normal',
      turns: true,
    });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

const ZWO = `<?xml version="1.0" encoding="UTF-8"?>
<workout_file><name>Groups test</name><sportType>bike</sportType><workout>
  <SteadyState Duration="60" Power="0.6"/>
  <FreeRide Duration="600"/>
  <SteadyState Duration="300" Power="0.5"/>
</workout></workout_file>`;

test('a workout with targets: none unless wanted, and then never in an interval; settings', async () => {
  test.setTimeout(180_000);
  const { app, main, errors } = await start('draft-workout', QUICK);
  try {
    await main.getByTestId('ride-kind-workout').click();
    await main
      .getByTestId('workout-import')
      .setInputFiles({ name: 'groups.zwo', mimeType: 'text/xml', buffer: Buffer.from(ZWO) });
    const row = main.getByTestId('workout-row').filter({ hasText: 'Groups test' });
    await row.getByTestId('workout-select').click();
    await row.getByTestId('workout-go-ride').click();
    const toggle = main.getByTestId('start-groups-toggle');
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(main.getByTestId('start-groups-hint')).toContainText('Only where the workout');

    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('workout-panel')).toBeVisible();
    // Nothing during the first step, though one is due after a few seconds.
    await main.waitForTimeout(18_000);
    await expect(card(main)).toHaveCount(0);
    await main.getByTestId('workout-skip').click();
    await expect(card(main)).toBeVisible({ timeout: 60_000 });
    await main.getByTestId('workout-skip').click();
    await expect(card(main)).toHaveCount(0);
    await finishRide(main);
    await expect(main.getByTestId('summary-drafting')).toHaveCount(0);
    await main.getByTestId('summary-done').click();

    await main.getByTestId('nav-settings').click();
    const section = main.getByTestId('settings-drafting');
    await section.scrollIntoViewIfNeeded();
    await shot(main, 'settings', 'settings-drafting');
    await expect(main.getByTestId('settings-drafting-ghost')).not.toBeChecked();
    await main.getByTestId('settings-drafting-enabled').uncheck();
    await expect(main.getByTestId('settings-drafting-groups')).toBeDisabled();
    await main.getByTestId('screen-back').click();
    await expect(main.getByTestId('start-groups-hint')).toHaveText('Switched off in Settings.');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
