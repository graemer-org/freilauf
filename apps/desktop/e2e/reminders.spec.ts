/** Drink and eat reminders (docs/reminders.md), with short intervals in simulation mode. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { atStart, finishRide, launch, openRideView, press, windows } from './helpers';

const FAR = { notBeforeS: 7000 };

async function start(dir: string, tuning: { reminders: object; events?: object }) {
  const app = await launch(dir);
  const { main, overlay } = await windows(app);
  const errors: string[] = [];
  for (const page of [main, overlay]) {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  }
  await atStart(main);
  await main.evaluate(
    (t) => {
      for (const [key, value] of Object.entries(t))
        localStorage.setItem(`freilauf.${key}.tuning`, JSON.stringify(value));
    },
    { events: FAR, groups: FAR, ...tuning },
  );
  return { app, main, overlay, errors };
}
const folder = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-reminders-'));
const cues = (main: Page): Promise<string[]> =>
  main.evaluate(() =>
    (globalThis.__freilaufCues ?? []).map((c) => c.name).filter((n) => n.startsWith('remind-')),
  );

test('a drink, then both at once: seen, heard, in the overlay, put away by key and click', async () => {
  test.setTimeout(120_000);
  const { app, main, overlay, errors } = await start(folder(), {
    reminders: { drinkS: 8, eatS: 16, showS: 6 },
  });
  try {
    await openRideView(main);
    await main.evaluate(() => void (globalThis.__freilaufCues = []));
    await main.getByTestId('ride-start').click();
    const chip = main.getByTestId('reminder');
    await expect(chip).toHaveAttribute('data-kinds', 'drink', { timeout: 30_000 });
    await expect(chip).toContainText('Time to drink');
    await expect(main.getByTestId('ride-scene').getByTestId('reminder')).toBeVisible();
    await expect(overlay.getByTestId('overlay-powerup-reminder')).toContainText('Time to drink');
    await main.keyboard.press('r');
    await expect(chip).toBeHidden();
    await expect(overlay.getByTestId('overlay-powerup-reminder')).toBeHidden();
    await expect(main.getByTestId('ride-state')).toHaveAttribute('data-state', 'riding');

    await expect(chip).toHaveAttribute('data-kinds', 'drink+eat', { timeout: 20_000 });
    await expect(chip).toContainText('Drink and eat');
    await chip.click();
    await expect(chip).toBeHidden();
    expect(await cues(main)).toEqual(['remind-drink', 'remind-both']);

    // The next one goes by itself. In a small window it is above the scene.
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows())
        if (!win.webContents.getURL().includes('overlay')) win.setContentSize(740, 500);
    });
    await expect(chip).toHaveAttribute('data-place', 'row', { timeout: 20_000 });
    await expect(chip).toBeHidden({ timeout: 10_000 });
    await finishRide(main);
    await expect(chip).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('put away with the controller, whose button the card shows; without one it shows the key', async () => {
  test.setTimeout(120_000);
  const { app, main, errors } = await start(folder(), {
    reminders: { drinkS: 8, eatS: 7000, showS: 6 },
  });
  try {
    await openRideView(main);
    await main.getByTestId('ride-start').click();
    const chip = main.getByTestId('reminder');
    const hint = chip.locator('.prompt-hint');
    for (const button of ['b', 'a']) {
      await expect(chip).toBeVisible({ timeout: 30_000 });
      await expect(hint).toBeVisible();
      await expect(hint).toHaveText('B');
      await press(main, button);
      await expect(chip).toBeHidden({ timeout: 1_000 });
    }
    await main.evaluate(() => {
      const g = globalThis as unknown as {
        __freilaufSimController: { disconnect(): Promise<void> };
      };
      return g.__freilaufSimController.disconnect();
    });
    await expect(hint).toHaveText('R', { timeout: 20_000 });
    await expect(hint).toBeVisible();
    await main.keyboard.press('Escape');
    await expect(chip).toBeHidden({ timeout: 1_000 });
    await finishRide(main);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('waits for a quick event to pass', async () => {
  test.setTimeout(120_000);
  const { app, main, errors } = await start(folder(), {
    reminders: { drinkS: 14, eatS: 7000 },
    events: {
      notBeforeS: 6,
      gapS: [4, 300],
      announceS: 4,
      windowS: 14,
      resultS: 3,
      kinds: ['pothole'],
    },
  });
  try {
    await openRideView(main);
    await main.getByTestId('ride-start').click();
    const event = main.getByTestId('event-card');
    const chip = main.getByTestId('reminder');
    await expect(event).toBeVisible({ timeout: 30_000 });
    // Every look until the reminder is there: never both.
    const looks = await main.evaluate(
      () =>
        new Promise<{ event: boolean; reminder: boolean }[]>((done) => {
          const seen: { event: boolean; reminder: boolean }[] = [];
          const has = (id: string): boolean => !!document.querySelector(`[data-testid="${id}"]`);
          const timer = setInterval(() => {
            seen.push({ event: has('event-card'), reminder: has('reminder') });
            if (!seen.at(-1)!.reminder && seen.length < 900) return;
            clearInterval(timer);
            done(seen);
          }, 50);
        }),
    );
    expect(looks.filter((l) => l.event).length).toBeGreaterThan(40);
    expect(looks.at(-1)).toEqual({ event: false, reminder: true });
    expect(looks.at(-2)!.event).toBe(false);
    await expect(chip).toContainText('Time to drink');
    await finishRide(main);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Settings → Reminders: everything can be set, and is still there after a restart', async () => {
  test.setTimeout(120_000);
  const dir = folder();
  const first = await start(dir, { reminders: { drinkS: 6, eatS: 7000 } });
  try {
    const { main } = first;
    await main.getByTestId('nav-settings').click();
    const field = (id: string) => main.getByTestId(`settings-reminders-${id}`);
    await expect(field('drink')).toBeChecked();
    await expect(field('drink-min')).toHaveValue('15');
    await expect(field('eat-min')).toHaveValue('45');
    await field('drink-min').fill('20');
    await field('drink-min').press('Enter');
    await field('drink-text').fill('  Bottle ');
    await field('drink-text').press('Enter');
    await field('drink-sound').click();
    await field('eat-mode').selectOption('energy');
    await expect(main.getByTestId('settings-reminders')).toContainText('rough estimate');
    await field('eat-g').fill('80');
    await field('eat-g').press('Enter');
    const saved = () => main.evaluate(async () => (await window.freilauf.settings.get()).reminders);
    await expect.poll(saved).toEqual({
      drink: { enabled: true, intervalMin: 20, text: 'Bottle', sound: false },
      eat: { enabled: true, mode: 'energy', intervalMin: 45, carbG: 80, text: '', sound: true },
    });
    // Its own words, and no sound.
    await main.getByTestId('screen-back').click();
    await openRideView(main);
    await main.evaluate(() => void (globalThis.__freilaufCues = []));
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('reminder')).toContainText('Bottle', { timeout: 30_000 });
    expect(await cues(main)).toEqual([]);
    await finishRide(main);
    expect(first.errors).toEqual([]);
  } finally {
    await first.app.close();
  }
  const again = await start(dir, { reminders: {} });
  try {
    const { main } = again;
    await main.getByTestId('nav-settings').click();
    await expect(main.getByTestId('settings-reminders-drink-min')).toHaveValue('20');
    await expect(main.getByTestId('settings-reminders-drink-text')).toHaveValue('Bottle');
    await expect(main.getByTestId('settings-reminders-eat-g')).toHaveValue('80');
    await main.getByTestId('settings-reminders-eat').click();
    await expect(main.getByTestId('settings-reminders-eat-g')).toBeHidden();
  } finally {
    await again.app.close();
  }
});
