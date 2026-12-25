import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { atStart, launch, openRideView, windows } from './helpers';

/** Headless there is nothing to hear: the app appends every cue asked for to this array. */
async function record(main: Page): Promise<void> {
  await main.evaluate(() => {
    globalThis.__freilaufCues = [];
  });
}
const cues = (main: Page, result = 'played'): Promise<string[]> =>
  main.evaluate(
    (r) => (globalThis.__freilaufCues ?? []).filter((c) => c.result === r).map((c) => c.name),
    result,
  );

const ZWO = `<?xml version="1.0" encoding="UTF-8"?>
<workout_file><name>Sound test</name><sportType>bike</sportType><workout>
  <SteadyState Duration="14" Power="0.6"/>
  <SteadyState Duration="300" Power="0.9"/>
  <SteadyState Duration="300" Power="0.5"/>
</workout></workout_file>`;

test('sound: pre-roll and tone at a step change, target change, mute with M', async () => {
  test.setTimeout(120_000);
  const app = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-sound-')));
  try {
    const { main } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    main.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await atStart(main);
    await main.getByTestId('ride-kind-workout').click();
    await main
      .getByTestId('workout-import')
      .setInputFiles({ name: 'sound.zwo', mimeType: 'text/xml', buffer: Buffer.from(ZWO) });
    const row = main.getByTestId('workout-row').filter({ hasText: 'Sound test' });
    await row.getByTestId('workout-select').click();
    await row.getByTestId('workout-go-ride').click();
    await openRideView(main);

    await record(main);
    await main.getByTestId('ride-start').click();
    // The 3 s countdown: three ticks and the start tone.
    await expect.poll(() => cues(main)).toEqual(['tick', 'tick', 'tick', 'ride-start']);
    // The simulated controller's battery is low, which is said once. The first step ends after
    // 14 s: three more ticks and "harder", one second apart.
    await expect(main.getByTestId('workout-target-value')).toHaveText('180', { timeout: 30_000 });
    expect((await cues(main)).slice(4)).toEqual([
      'battery-low',
      'tick',
      'tick',
      'tick',
      'step-harder',
    ]);
    const times = await main.evaluate(() => globalThis.__freilaufCues!.slice(5).map((c) => c.atMs));
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeCloseTo(1000, -1);

    await main.getByTestId('stat-power').click(); // focus off the buttons
    await main.getByTestId('workout-intensity-up').click();
    await expect.poll(async () => (await cues(main)).at(-1)).toBe('target-up');

    // M mutes: a mark in the toolbar, and nothing sounds.
    await expect(main.locator('.shortcuts')).toContainText('M mute');
    await main.keyboard.press('m');
    await expect(main.getByTestId('sound-muted')).toBeVisible();
    await main.getByTestId('workout-skip').click();
    await expect.poll(() => cues(main, 'off')).toEqual(['step-last']);
    await main.getByTestId('sound-muted').click();
    await expect(main.getByTestId('sound-muted')).toHaveCount(0);
    await record(main);
    // A lost trainer, and back.
    await main.getByTestId('sim-drop-trainer').click();
    await expect
      .poll(() => cues(main), { timeout: 20_000 })
      .toEqual(['trainer-lost', 'device-back']);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('sound: collecting and using a power-up', async () => {
  test.setTimeout(120_000);
  const app = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-sound-pu-')));
  try {
    const { main } = await windows(app);
    await atStart(main);
    await main.evaluate(() =>
      localStorage.setItem('freilauf.powerUps.tuning', JSON.stringify({ spacingM: [60, 80] })),
    );
    await openRideView(main);
    await main.getByTestId('sim-effort').fill('320');
    await record(main);
    await main.getByTestId('ride-start').click();
    await expect.poll(() => cues(main), { timeout: 60_000 }).toContain('item-collected');
    await main.getByTestId('stat-power').click();
    await main.keyboard.press('p');
    await expect.poll(() => cues(main)).toContain('item-used');
  } finally {
    await app.close();
  }
});

test('sound settings: switches persist, "Test" plays the cues by name', async () => {
  test.setTimeout(90_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-sound-set-'));
  let app = await launch(userData);
  try {
    let { main } = await windows(app);
    // The samples decode in the built app: a failure would only be heard as plainer tones.
    // Before the first click, which opens the audio context.
    await main.evaluate(() => {
      const decode = BaseAudioContext.prototype.decodeAudioData;
      const seconds: number[] = [];
      (globalThis as { __decoded?: number[] }).__decoded = seconds;
      BaseAudioContext.prototype.decodeAudioData = async function (data) {
        const buffer = await decode.call(this, data);
        seconds.push(buffer.duration);
        return buffer;
      };
    });
    await atStart(main);
    await main.getByTestId('nav-settings').click();
    const section = main.getByTestId('settings-sound');
    await expect(section.getByTestId('settings-sound-enabled')).toBeChecked();
    await expect(section.getByTestId('settings-sound-speech')).not.toBeChecked();

    await record(main);
    await section.getByTestId('settings-sound-devices-open').click();
    await section.getByTestId('settings-sound-devices-test').click();
    await expect(section.getByTestId('sound-cue-trainer-lost')).toHaveAttribute(
      'data-playing',
      'true',
    );
    await expect
      .poll(() => cues(main), { timeout: 15_000 })
      .toEqual([
        'trainer-lost',
        'heart-rate-lost',
        'controller-lost',
        'device-back',
        'battery-low',
      ]);
    const decoded = await main.evaluate(
      () => (globalThis as { __decoded?: number[] }).__decoded ?? [],
    );
    expect(decoded).toHaveLength(6);
    expect(Math.min(...decoded)).toBeGreaterThan(0.2);
    // Pictures for a look at the section (kept only when asked for).
    const shots = process.env.FREILAUF_SHOTS;
    if (shots) {
      for (const colorScheme of ['light', 'dark'] as const) {
        await main.emulateMedia({ colorScheme });
        for (const part of ['top', 'end'] as const) {
          await section.evaluate(
            (el, block) => el.scrollIntoView({ block: block === 'top' ? 'start' : 'end' }),
            part,
          );
          await main.screenshot({
            path: path.join(shots, `settings-sound-${colorScheme}-${part}.png`),
          });
        }
      }
    }

    await section.getByTestId('settings-sound-ghost-enabled').click();
    await section.getByTestId('settings-sound-volume').fill('0.3');
    await expect
      .poll(() => main.evaluate(async () => (await window.freilauf.settings.get()).sound))
      .toMatchObject({ enabled: true, volume: 0.3, categories: { ghost: false, workout: true } });
    await app.close();

    app = await launch(userData);
    ({ main } = await windows(app));
    await atStart(main);
    const stored = await main.evaluate(async () => (await window.freilauf.settings.get()).sound);
    expect(stored).toMatchObject({ volume: 0.3, categories: { ghost: false } });
  } finally {
    await app.close();
  }
});
