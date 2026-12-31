/** Quick events (docs/events.md), forced through their tuning in simulation mode. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { atStart, finishRide, launch, openRideView, press, windows } from './helpers';

const QUICK = { notBeforeS: 6, gapS: [4, 4], announceS: 2, windowS: 6, resultS: 3 };
const num = (v: string | null): number => Number(v ?? Number.NaN);

async function tune(main: Page, tuning: unknown): Promise<void> {
  await main.evaluate(
    (t) => localStorage.setItem('freilauf.events.tuning', JSON.stringify(t)),
    tuning,
  );
}
async function start(name: string, args: string[] = []) {
  const app = await launch(fs.mkdtempSync(path.join(os.tmpdir(), `freilauf-e2e-${name}-`)), args);
  const { main, overlay } = await windows(app);
  const errors: string[] = [];
  for (const page of [main, overlay]) {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  }
  await atStart(main);
  return { app, main, overlay, errors };
}
const cues = (main: Page): Promise<string[]> =>
  main.evaluate(() =>
    (globalThis.__freilaufCues ?? []).map((c) => c.name).filter((n) => n.startsWith('event-')),
  );
const card = (main: Page, phase: string) =>
  main.locator(`[data-testid="event-card"][data-phase="${phase}"]`);

test('dodged with A on the controller, missed without; sounds, overlay, scene, summary and the stored counters', async () => {
  test.setTimeout(150_000);
  const { app, main, overlay, errors } = await start('events');
  try {
    await tune(main, { ...QUICK, kinds: ['pothole'] });
    await main.getByTestId('ride-kind-route').click();
    const row = main.getByTestId('route-row').filter({ hasText: 'Rolling loop' });
    await row.getByTestId('route-select').click();
    await row.getByTestId('route-go-ride').click();
    await expect(main.getByTestId('start-events-toggle')).toBeChecked();
    await main.getByTestId('start-open-ride').click();
    await main.evaluate(() => void (globalThis.__freilaufCues = []));
    await main.getByTestId('ride-start').click();
    await main.getByTestId('stat-power').click();

    await expect(card(main, 'announce')).toBeVisible({ timeout: 30_000 });
    await expect(card(main, 'announce')).toContainText('Pothole!');
    await expect(main.getByTestId('ride-scene')).toHaveAttribute('data-event', /^pothole:/);
    await expect(overlay.getByTestId('overlay-powerup-event')).toContainText('Pothole!');
    await expect(main.getByTestId('event-dodge').locator('.prompt-hint')).toHaveText('A');
    await press(main, 'a');
    await expect(card(main, 'made')).toContainText('+10 points', { timeout: 10_000 });
    expect(await cues(main)).toEqual(['event-dodge', 'event-dodge-made']);

    // The next one is left alone: only a joke, and the ride rolls on.
    await expect(card(main, 'act')).toBeVisible({ timeout: 20_000 });
    await expect(card(main, 'missed')).toContainText('Clonk!', { timeout: 15_000 });
    await expect(card(main, 'missed')).toContainText('Nothing lost');
    await expect(main.getByTestId('ride-state')).toHaveAttribute('data-state', 'riding');
    expect((await cues(main)).slice(2)).toEqual(['event-dodge', 'event-dodge-missed']);

    await finishRide(main);
    await expect(main.getByTestId('summary-events')).toContainText('1 of 2 quick events made');
    const recap = await main.evaluate(async () => {
      const [ride] = await window.freilauf.rides.list();
      return (await window.freilauf.rides.load(ride!.id))!.recap;
    });
    expect(recap?.events).toEqual({ seen: 2, made: 1, bestStreak: 1, kinds: { pothole: 1 } });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a push is made with the legs; E ends events for this ride only', async () => {
  test.setTimeout(150_000);
  const { app, main, errors } = await start('events-push');
  try {
    await tune(main, { ...QUICK, windowS: 20, kinds: ['dog'] });
    // Without a route: the card is over the side view.
    await openRideView(main);
    await main.getByTestId('sim-effort').fill('140');
    await main.getByTestId('ride-start').click();
    await expect(card(main, 'act')).toBeVisible({ timeout: 30_000 });
    const ask = (await card(main, 'act').textContent()) ?? '';
    const target = num(/Push! (\d+) W/.exec(ask)?.[1] ?? null);
    expect(target).toBeGreaterThan(150);
    await main.getByTestId('sim-effort').fill(String(Math.ceil((target + 60) / 10) * 10));
    await expect(card(main, 'made')).toContainText('The dog gives up', { timeout: 20_000 });
    await main.getByTestId('sim-effort').fill('140');

    // The next one is on its way when the rider has had enough of them.
    await main.getByTestId('stat-power').click();
    await expect(main.getByTestId('event-card').and(card(main, 'announce'))).toBeVisible({
      timeout: 30_000,
    });
    await expect(main.locator('.shortcuts')).toContainText('E quick events off');
    await main.keyboard.press('e');
    await expect(main.getByTestId('event-card')).toHaveCount(0);
    await expect(main.getByTestId('events-tool')).toHaveAttribute('aria-pressed', 'false');
    await main.waitForTimeout(12_000);
    await expect(main.getByTestId('event-card')).toHaveCount(0);
    await main.getByTestId('events-tool').click();
    await expect(main.getByTestId('event-card')).toBeVisible({ timeout: 20_000 });

    await main.keyboard.press('e');
    await finishRide(main);
    // What was said applied to that ride.
    const settings = await main.evaluate(() => window.freilauf.settings.get());
    expect(settings.events).toEqual({ frequency: 'normal', workouts: {} });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

const ZWO = `<?xml version="1.0" encoding="UTF-8"?>
<workout_file><name>Events test</name><sportType>bike</sportType><workout>
  <SteadyState Duration="30" Power="0.6"/>
  <FreeRide Duration="300"/>
  <SteadyState Duration="300" Power="0.5"/>
</workout></workout_file>`;

test('a structured workout: off by default, remembered when on, and only in its free sections', async () => {
  test.setTimeout(180_000);
  const { app, main, errors } = await start('events-workout');
  try {
    await tune(main, { ...QUICK, kinds: ['dog'] });
    const pick = async (): Promise<void> => {
      await main.getByTestId('ride-kind-workout').click();
      const row = main.getByTestId('workout-row').filter({ hasText: 'Events test' });
      await row.getByTestId('workout-select').click();
      await row.getByTestId('workout-go-ride').click();
    };
    const toggle = main.getByTestId('start-events-toggle');
    await main.getByTestId('ride-kind-workout').click();
    await main
      .getByTestId('workout-import')
      .setInputFiles({ name: 'events.zwo', mimeType: 'text/xml', buffer: Buffer.from(ZWO) });
    const row = main.getByTestId('workout-row').filter({ hasText: 'Events test' });
    await row.getByTestId('workout-select').click();
    await row.getByTestId('workout-go-ride').click();
    await expect(toggle).not.toBeChecked();
    await expect(main.getByTestId('start-events-hint')).toContainText('None in this workout');

    // Off: nothing, not even in the free section.
    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('workout-panel')).toBeVisible();
    await main.getByTestId('workout-skip').click();
    await main.waitForTimeout(35_000);
    await expect(main.getByTestId('event-card')).toHaveCount(0);
    await finishRide(main);
    await expect(main.getByTestId('summary-events')).toHaveCount(0);
    await main.getByTestId('summary-done').click();

    // On for this workout, and still so after choosing something else.
    // The workout is still chosen.
    await toggle.check();
    await expect(toggle).toBeChecked();
    await expect(main.getByTestId('start-events-hint')).toContainText('Only where the workout');
    await main.getByTestId('start-workout-clear').click();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await pick();
    await expect(toggle).toBeChecked();

    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('workout-panel')).toBeVisible();
    // Nothing during the first step, though one is due after a few seconds.
    await main.waitForTimeout(15_000);
    await expect(main.getByTestId('event-card')).toHaveCount(0);
    await main.getByTestId('workout-skip').click();
    await expect(main.getByTestId('event-card')).toBeVisible({ timeout: 45_000 });
    // The next step begins: whatever is under way goes.
    await main.getByTestId('workout-skip').click();
    await expect(main.getByTestId('event-card')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('settings: off for good takes the switches away with it', async () => {
  test.setTimeout(90_000);
  // FREILAUF_EVENT_SHOTS: a folder for pictures of the switches (a tool, not a check).
  const shots = process.env.FREILAUF_EVENT_SHOTS;
  const { app, main, errors } = await start(
    'events-settings',
    shots ? ['--force-device-scale-factor=2'] : [],
  );
  try {
    const shot = async (id: string, name: string): Promise<void> => {
      if (!shots) return;
      for (const colorScheme of ['light', 'dark'] as const) {
        await main.emulateMedia({ colorScheme });
        await main.waitForTimeout(300);
        fs.mkdirSync(path.join(shots, colorScheme), { recursive: true });
        await main
          .getByTestId(id)
          .screenshot({ path: path.join(shots, colorScheme, `${name}.png`) });
      }
    };
    await shot('start-summary', 'start-free-on');
    await main.getByTestId('start-events-toggle').uncheck();
    await expect(main.getByTestId('start-events-hint')).toHaveText('None in this ride.');
    await main.getByTestId('ride-kind-workout').click();
    const row = main.locator('[data-workout-id="builtin-sweet-spot-3x12"]');
    await row.getByTestId('workout-select').click();
    await row.getByTestId('workout-go-ride').click();
    await expect(main.getByTestId('start-events-toggle')).not.toBeChecked();
    await shot('start-summary', 'start-workout-off');
    // A saved switch shows its new state with the click, not after the round trip to the main
    // process: read in the same task, before any answer can arrive.
    const atOnce = await main.getByTestId('start-events-toggle').evaluate((el) => {
      (el as HTMLInputElement).click();
      return Promise.resolve().then(() => (el as HTMLInputElement).checked);
    });
    expect(atOnce).toBe(true);
    await expect(main.getByTestId('start-events-toggle')).toBeChecked();
    await expect(main.getByTestId('start-events-hint')).toContainText('sets a target all the way');
    await shot('start-summary', 'start-workout-on');

    // An FTP test does not offer them.
    await main.getByTestId('ride-kind-ftp').click();
    await main.getByTestId('workout-select').first().click();
    await main.getByTestId('workout-go-ride').first().click();
    await expect(main.getByTestId('start-workout-summary')).toContainText('FTP test');
    await expect(main.getByTestId('start-events')).toHaveCount(0);

    await main.getByTestId('nav-settings').click();
    const often = main.getByTestId('settings-events-frequency');
    await expect(often).toHaveValue('normal');
    await shot('settings-events', 'settings-events');
    await often.selectOption('off');
    await expect
      .poll(() => main.evaluate(async () => (await window.freilauf.settings.get()).events))
      .toEqual({ frequency: 'off', workouts: { 'builtin-sweet-spot-3x12': true } });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
