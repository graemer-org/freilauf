import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { atStart, launch, windows } from './helpers';

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG');
  expect(b.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/**
 * Freilauf Wrap (docs/wrap.md): in simulation mode, Activity → the demo history → open the
 * story, step through every card with the keyboard, then save the summary poster as a portrait
 * and a square PNG (the save dialog is stubbed to a temporary folder).
 */
test('demo history → Wrap story → every card → save portrait and square images', async () => {
  test.setTimeout(120_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-wrap-'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-wrap-out-'));
  const app = await launch(userData);
  try {
    const { main } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    main.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await atStart(main);

    // From 1 December to 31 January the start screen offers the Wrap (here: the demo, marked).
    const month = new Date().getMonth();
    if (month === 11 || month === 0) {
      // Not while the welcome asks its three questions: skip it first.
      await expect(main.getByTestId('wrap-season')).toHaveCount(0);
      await main.getByRole('button', { name: 'Skip' }).click();
      const season = main.getByTestId('wrap-season');
      await expect(season).toBeVisible();
      await expect(season).toContainText(/Your \d{4} Wrap is ready/);
      await expect(season).toContainText('Demo');
    }

    await main.getByTestId('nav-activity').click();
    const launcher = main.getByTestId('wrap-launch');
    await expect(launcher).toBeVisible();
    // No real rides yet: nothing to open until the demo history is chosen.
    await expect(main.getByTestId('wrap-no-rides')).toBeVisible();
    await expect(main.getByTestId('wrap-open')).toBeDisabled();
    await main.getByTestId('wrap-demo').check();
    await expect(main.getByTestId('wrap-open')).toBeEnabled();
    // In January the year to look back on is the one just over; the new one has hardly a ride.
    const today = new Date();
    const year = String(today.getFullYear() - (today.getMonth() === 0 ? 1 : 0));
    await main.getByTestId('wrap-period').selectOption(year);
    await main.getByTestId('wrap-open').click();

    const story = main.getByTestId('wrap-story');
    await expect(story).toBeVisible();
    await expect(main.getByTestId('wrap-demo-badge')).toBeVisible({ timeout: 20_000 });
    const segments = main.getByTestId('wrap-segment');
    const count = await segments.count();
    expect(count).toBeGreaterThanOrEqual(10);
    expect(count).toBeLessThanOrEqual(16);

    // Pause autoplay, then step through every card with the keyboard.
    await main.getByTestId('wrap-pause').click();
    const seen: string[] = [];
    for (let i = 0; i < count; i++) {
      const card = main.getByTestId('wrap-card');
      await expect(card).toHaveAttribute('aria-label', new RegExp(`^${i + 1} of ${count}:`));
      seen.push((await card.getAttribute('data-card'))!);
      if (i < count - 1) await main.keyboard.press('ArrowRight');
    }
    expect(seen[0]).toBe('intro');
    expect(seen.at(-1)).toBe('poster');
    expect(new Set(seen).size).toBe(count);
    await expect(main.getByTestId('wrap-poster-facts')).toBeVisible();
    // Back one and forward again; a tap on the left third goes back.
    await main.keyboard.press('ArrowLeft');
    await expect(main.getByTestId('wrap-card')).toHaveAttribute('data-card', seen.at(-2)!);
    await main.keyboard.press('ArrowRight');
    await expect(main.getByTestId('wrap-card')).toHaveAttribute('data-card', 'poster');

    // Save as image: the dialog answers with a file in the temporary folder.
    await app.evaluate(({ dialog }, dir) => {
      let n = 0;
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { defaultPath?: string };
        n++;
        const name = `${n}-${(opts.defaultPath ?? 'x.png').split(/[\\/]/).pop()}`;
        return { canceled: false, filePath: `${dir}/${name}` };
      }) as typeof dialog.showSaveDialog;
    }, outDir);
    await main.getByTestId('wrap-save-image').click();
    await expect(main.getByTestId('wrap-note')).toContainText('Saved:', { timeout: 20_000 });
    await main.getByTestId('wrap-format').selectOption('square');
    await main.getByTestId('wrap-save-image').click();
    await expect.poll(() => fs.readdirSync(outDir).length, { timeout: 20_000 }).toBe(2);
    const files = fs.readdirSync(outDir).sort();
    expect(files[0]).toMatch(new RegExp(`^1-freilauf-wrap-${year}-poster-portrait\\.png$`));
    expect(files[1]).toMatch(new RegExp(`^2-freilauf-wrap-${year}-poster-square\\.png$`));
    expect(pngSize(path.join(outDir, files[0]!))).toEqual({ width: 1080, height: 1920 });
    expect(pngSize(path.join(outDir, files[1]!))).toEqual({ width: 1080, height: 1080 });

    // Escape closes the story; nothing was saved as a ride.
    await main.keyboard.press('Escape');
    await expect(story).toBeHidden();
    expect(await main.evaluate(() => window.freilauf.rides.list().then((l) => l.length))).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
    if (!process.env.FREILAUF_KEEP_WRAP_IMAGES) fs.rmSync(outDir, { recursive: true, force: true });
  }
});
