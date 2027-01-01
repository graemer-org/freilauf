import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { atStart, finishRide, launch, windows } from './helpers';

/** Set to a directory to keep pictures of the list and the ride. */
const shots = process.env['CATALOGUE_SHOTS'];

/** The built-in real roads (docs/built-in-routes.md): filter, sort, details, ride one. */
test('built-in routes: find a climb in the list and ride it', async () => {
  test.setTimeout(120_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-catalogue-'));
  const app = await launch(userData);
  try {
    const { main } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name: string): Promise<void> => {
      if (shots) await main.screenshot({ path: path.join(shots, `${name}.png`) });
    };
    await main.emulateMedia({ colorScheme: 'light' });
    await atStart(main);
    await main.getByTestId('ride-kind-route').click();

    // The rider's own routes come first, then the built-in ones.
    const top = async (id: string): Promise<number> =>
      (await main.getByTestId(id).boundingBox())?.y ?? Number.NaN;
    expect(await top('routes-mine')).toBeLessThan(await top('routes-builtin'));

    const rows = main.getByTestId('routes-builtin').getByTestId('route-row');
    const all = await rows.count();
    await expect(main.getByTestId('routes-attribution')).toContainText(
      '© OpenStreetMap contributors (ODbL)',
    );
    await shot('picker');
    await main.getByTestId('route-kind-climb').click();
    await main.getByTestId('route-sort').selectOption('most-climbing');
    expect(await rows.count()).toBeLessThan(all);
    await expect(rows.first()).toContainText('Geneva to Nice');
    await shot('picker-climbs');

    await main.getByTestId('route-search').fill('giau');
    await expect(rows).toHaveCount(1);
    await rows.first().getByTestId('route-details-toggle').click();
    await expect(main.getByTestId('route-challenge')).toContainText('8,848 m');
    await expect(main.getByTestId('route-scenery-load')).toBeVisible();
    await main.getByTestId('route-search').fill('');

    const row = rows.filter({ hasText: 'Col du Tourmalet' });
    await expect(row.getByTestId('route-where')).toHaveText('Pyrenees, France · Climb');
    await row.getByTestId('route-details-toggle').click();
    await expect(row.getByTestId('route-steepest')).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await shot('details');
    await row.getByTestId('route-select').click();
    await row.getByTestId('route-go-ride').click();
    await main.getByTestId('start-open-ride').click();
    await expect(main.getByTestId('ride-scene')).toHaveAttribute('data-view', 'road');
    await main.getByTestId('sim-effort').fill('300');
    await main.getByTestId('ride-start').click();
    await expect
      .poll(
        async () =>
          Number(await main.getByTestId('stat-distance').locator('.tile-number').textContent()),
        {
          timeout: 40_000,
        },
      )
      .toBeGreaterThan(0.05);
    await shot('ride');
    await finishRide(main);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
