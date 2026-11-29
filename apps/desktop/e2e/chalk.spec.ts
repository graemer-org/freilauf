import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { chromium, devices, expect, test } from '@playwright/test';
import { appDir, atStart, launch, windows } from './helpers';

/**
 * Chalk messages on the road (ADR 0014), end to end over a local signalling server (the sandbox
 * cannot reach public relays):
 *
 * 1. Anna rides the built-in "Rolling loop" with her circle's meeting point on. Sam opens the
 *    circle link on a phone (mobile-emulated Chromium), picks the route Anna's app offers, taps a
 *    point a little ahead of her on the elevation profile and writes. The phone shows "Waiting to
 *    be delivered", then "Delivered to Anna"; Anna's road view draws it on the tarmac as she
 *    approaches, the ride view and the overlay show "✎ Sam: …" as she passes, and the summary
 *    counts it.
 * 2. Two apps: Anna writes on a route from its details; Ben's app gets it over the meeting point
 *    and lists it under "Messages on this route"; Anna's list says "Delivered to Ben".
 */

const signallingMain = path.resolve(appDir, '../signalling/src/main.ts');
const companionDir = path.resolve(appDir, '../companion');
const num = (v: string | null): number => Number(v ?? 'NaN');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function startSignalling(port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [signallingMain], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`signalling exited with ${code}`)));
    child.stdout?.on('data', (d: Buffer) => {
      if (String(d).includes('listening')) resolve();
    });
  });
  return child;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

async function serveCompanion(): Promise<{ url: string; close: () => void }> {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-companion-'));
  execFileSync(
    process.execPath,
    [path.join(companionDir, 'scripts', 'publish.mjs'), '--out', out],
    {
      stdio: 'ignore',
    },
  );
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const file = path.join(out, p.endsWith('/') ? `${p}index.html` : p);
    if (!file.startsWith(out) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  const port = await freePort();
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => {
      server.close();
      fs.rmSync(out, { recursive: true, force: true });
    },
  };
}

async function phoneBrowser(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (err) {
    const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '';
    const found =
      process.env.FREILAUF_E2E_CHROMIUM ??
      (fs.existsSync(root)
        ? fs
            .readdirSync(root)
            .filter((d) => /^chromium-\d+$/.test(d))
            .map((d) => path.join(root, d, 'chrome-linux64', 'chrome'))
            .find((f) => fs.existsSync(f))
        : undefined);
    if (!found) throw err;
    return chromium.launch({ executablePath: found });
  }
}

/** First run, own signalling server, and a circle (created, or joined from a link). */
async function setUp(
  main: Page,
  name: string,
  port: number,
  circle: { create: string } | { join: string },
) {
  await expect(main.getByTestId('first-run')).toBeVisible({ timeout: 20_000 });
  await main.getByTestId('first-run-name').fill(name);
  await main.getByTestId('first-run-save').click();
  await atStart(main);
  await main.getByTestId('with-group').click();
  await main.getByTestId('group-advanced').locator(':scope > summary').click();
  await main.getByTestId('group-server-input').fill(`ws://127.0.0.1:${port}`);
  await main.getByTestId('group-server-save').click();
  await main.getByTestId('with-alone').click();
  if ('create' in circle) {
    await main.getByTestId('circle-name-input').fill(circle.create);
    await main.getByTestId('circle-create').click();
  } else {
    await main.getByTestId('circle-join-input').fill(circle.join);
    await main.getByTestId('circle-join').click();
  }
  await expect(main.getByTestId('circle-name')).toBeVisible();
  await main.getByTestId('pref-presence').check();
  await expect(main.getByTestId('meeting-point')).toHaveAttribute('data-status', 'ready', {
    timeout: 15_000,
  });
}

async function circleLink(main: Page): Promise<string> {
  await main.getByTestId('circle-show-invite').click();
  return (await main.getByTestId('circle-link').textContent())!;
}

async function chooseRoute(main: Page, name: string): Promise<void> {
  await main.getByTestId('ride-kind-route').click();
  await expect(main.getByTestId('panel-routes')).toBeVisible();
  const row = main.getByTestId('route-row').filter({ hasText: name });
  await row.getByTestId('route-select').click();
  await row.getByTestId('route-go-ride').click();
}

test('chalk: a phone writes on the road of a riding app; the rider sees it and passes it', async () => {
  test.setTimeout(300_000);
  const port = await freePort();
  const signalling = await startSignalling(port);
  const companion = await serveCompanion();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-chalk-'));
  const app = await launch(dir);
  let browser: Browser | null = null;
  try {
    const { main, overlay } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    await setUp(main, 'Anna', port, { create: 'Tuesday crew' });
    const link = await circleLink(main);

    // Anna rides the built-in loop (its id is the same in every app).
    await chooseRoute(main, 'Rolling loop');
    await main.getByTestId('start-open-ride').click();
    const scene = main.getByTestId('ride-scene');
    await expect(scene).toHaveAttribute('data-view', 'road');
    await main.getByTestId('sim-effort').fill('260');
    await main.getByTestId('ride-start').click();
    await expect(scene).toHaveAttribute('data-state', 'riding', { timeout: 15_000 });

    // Sam's phone.
    browser = await phoneBrowser();
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await phone.newPage();
    const phoneErrors: string[] = [];
    page.on('pageerror', (e) => phoneErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || /Content Security Policy/i.test(m.text()))
        phoneErrors.push(m.text());
    });
    await page.goto(`${companion.url}#${link.split('#')[1]}`);
    await page.getByTestId('name-input').fill('Sam');
    await page.getByTestId('name-save').click();
    await expect(page.locator('[data-testid="member"][data-name="Anna"]')).toHaveAttribute(
      'data-state',
      'riding',
      { timeout: 30_000 },
    );
    await page.getByTestId('chalk-open').click();
    const routeRow = page.locator('[data-testid="chalk-route"][data-name="Rolling loop"]');
    await expect(routeRow).toBeVisible({ timeout: 20_000 });
    await expect(routeRow).toContainText('Anna');
    await routeRow.getByTestId('chalk-route-open').click();
    await expect(page.getByTestId('screen-route')).toBeVisible();

    // A point ~140 m ahead of Anna, on the profile (the whole route is its width).
    const lengthM = 12_000;
    const here = num(await scene.getAttribute('data-distance'));
    const target = here + 140;
    const profile = page.getByTestId('chalk-profile');
    const box = (await profile.boundingBox())!;
    await profile.click({ position: { x: (box.width * target) / lengthM, y: box.height / 2 } });
    const at = num(await profile.getAttribute('data-at'));
    expect(Math.abs(at - target)).toBeLessThan(lengthM / box.width + 5);
    await expect(page.getByTestId('chalk-point')).toContainText(/^km \d+\.\d · \d+ m$/);
    await page.getByTestId('chalk-text').fill('Auf geht’s!');
    await page.getByTestId('chalk-style-yellow').click();
    await page.getByTestId('chalk-write').click();
    await expect(page.getByTestId('chalk-feedback')).toContainText('Saved on this phone');
    const row = page.getByTestId('outbox-row').first();
    await expect(row).toHaveAttribute('data-state', 'delivered', { timeout: 30_000 });
    await expect(row.getByTestId('outbox-state')).toHaveText('Delivered to Anna');

    // Anna: drawn on the road as she approaches, then the pill and the overlay as she passes.
    await expect
      .poll(async () => num(await scene.getAttribute('data-chalk')), { timeout: 60_000 })
      .toBeGreaterThan(0);
    await expect(main.getByTestId('route-chalk-marker')).toHaveCount(1);
    const pill = main.getByTestId('chalk-pill');
    await expect(pill).toBeVisible({ timeout: 60_000 });
    await expect(pill).toContainText('Sam: Auf geht’s!');
    await expect(overlay.getByTestId('overlay-chalk')).toHaveText('✎ Sam: Auf geht’s!', {
      timeout: 5_000,
    });
    expect(num(await scene.getAttribute('data-distance'))).toBeGreaterThan(at - 5);

    // Summary.
    await main.getByTestId('ride-finish').click();
    await main.getByTestId('ride-finish-confirm').click();
    await expect(main.getByTestId('summary-screen')).toBeVisible();
    await expect(main.getByTestId('summary-chalk')).toHaveText(/1 message on the road from Sam/);
    expect(errors).toEqual([]);
    expect(phoneErrors).toEqual([]);
  } finally {
    await browser?.close();
    await app.close();
    signalling.kill();
    companion.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chalk: one app writes on a route, another app of the circle gets it', async () => {
  test.setTimeout(240_000);
  const port = await freePort();
  const signalling = await startSignalling(port);
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-chalk2-')));
  const annaApp = await launch(dirs[0]!);
  const benApp = await launch(dirs[1]!);
  try {
    const anna = (await windows(annaApp)).main;
    const ben = (await windows(benApp)).main;
    const errors: string[] = [];
    for (const p of [anna, ben]) p.on('pageerror', (e) => errors.push(e.message));
    await setUp(anna, 'Anna', port, { create: 'Tuesday crew' });
    const link = await circleLink(anna);
    await setUp(ben, 'Ben', port, { join: link });

    // Anna: Routes → Steady climb → details → click the profile → Write on the road here.
    await anna.getByTestId('ride-kind-route').click();
    const row = anna.getByTestId('route-row').filter({ hasText: 'Steady climb' });
    await row.getByTestId('route-details-toggle').click();
    const pick = row.getByTestId('route-details-profile-pick');
    const box = (await pick.boundingBox())!;
    await pick.click({ position: { x: box.width * 0.5, y: box.height / 2 } });
    await anna.getByTestId('chalk-write-here').click();
    await expect(anna.getByTestId('chalk-compose')).toBeVisible();
    await anna.getByTestId('chalk-text').fill('Halbzeit, weiter!');
    await anna.getByTestId('chalk-style-blue').check();
    await anna.getByTestId('chalk-write').click();
    await expect(anna.getByTestId('chalk-compose')).toHaveCount(0);
    const annaRow = row.getByTestId('chalk-row');
    await expect(annaRow).toHaveCount(1);
    await expect(annaRow.getByTestId('chalk-row-text')).toHaveText('Halbzeit, weiter!');
    await expect(row.getByTestId('route-chalk-marker')).toHaveCount(1);

    // Ben's app gets it over the meeting point.
    await ben.getByTestId('ride-kind-route').click();
    const benRow = ben.getByTestId('route-row').filter({ hasText: 'Steady climb' });
    await benRow.getByTestId('route-details-toggle').click();
    await expect(benRow.getByTestId('chalk-row')).toHaveCount(1, { timeout: 40_000 });
    await expect(benRow.getByTestId('chalk-row')).toContainText('Anna · km');
    await expect(annaRow.getByTestId('chalk-row-state')).toContainText('Delivered to Ben', {
      timeout: 20_000,
    });
    // Ben hides it, then hides everything from Anna.
    await benRow.getByTestId('chalk-hide').click();
    await expect(benRow.getByTestId('chalk-row')).toHaveAttribute('data-hidden', 'true');
    await benRow.getByTestId('chalk-block').click();
    await benRow.getByTestId('chalk-block-confirm').click();
    await expect(benRow.getByTestId('chalk-row')).toHaveCount(0);
    await expect(benRow.getByTestId('chalk-blocked')).toContainText('Anna');
    expect(errors).toEqual([]);
  } finally {
    await annaApp.close();
    await benApp.close();
    signalling.kill();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});
