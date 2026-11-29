import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from '@playwright/test';
import { chromium, devices, expect, test } from '@playwright/test';
import { appDir, atStart, launch, windows } from './helpers';

const signallingMain = path.resolve(appDir, '../signalling/src/main.ts');
const companionDir = path.resolve(appDir, '../companion');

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

/** The companion page as static files (as GitHub Pages would serve it), built fresh. */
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

/**
 * Chromium for the phone: Playwright's own build; where only another Playwright release's
 * browsers are installed (some sandboxes), any Chromium found under PLAYWRIGHT_BROWSERS_PATH, or
 * the one named by FREILAUF_E2E_CHROMIUM.
 */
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

/**
 * The companion end to end, over a local signalling server (the sandbox cannot reach public
 * relays): Anna's app (simulation mode) creates a circle on her own server, switches the meeting
 * point on and rides alone. Sam opens the circle link on a phone (mobile-emulated Chromium),
 * gives his name, sees Anna riding, taps Watch — Anna's app opens a room on request — sees her
 * live numbers and cheers. The cheer shows in Anna's ride view and overlay, "Sam is watching"
 * in the toolbar, and the summary counts it.
 */
test('companion: phone sees the rider in the meeting point, watches and cheers', async () => {
  test.setTimeout(240_000);
  const port = await freePort();
  const signalling = await startSignalling(port);
  const companion = await serveCompanion();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-companion-'));
  const app = await launch(dir);
  let browser: Browser | null = null;
  try {
    const { main, overlay } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    await expect(main.getByTestId('first-run')).toBeVisible({ timeout: 20_000 });
    await main.getByTestId('first-run-name').fill('Anna');
    await main.getByTestId('first-run-save').click();
    await atStart(main);

    // Own server (the advanced group option) so the circle uses it.
    await main.getByTestId('with-group').click();
    await main.getByTestId('group-advanced').locator(':scope > summary').click();
    await main.getByTestId('group-server-input').fill(`ws://127.0.0.1:${port}`);
    await main.getByTestId('group-server-save').click();
    await main.getByTestId('with-alone').click();

    // A circle: link with the secret in the fragment, and a QR code.
    await expect(main.getByTestId('circle-setup')).toBeVisible();
    await main.getByTestId('circle-name-input').fill('Tuesday crew');
    await main.getByTestId('circle-create').click();
    await expect(main.getByTestId('circle-name')).toHaveText('Tuesday crew');
    await expect(main.getByTestId('meeting-off')).toBeVisible();
    await main.getByTestId('circle-show-invite').click();
    const link = (await main.getByTestId('circle-link').textContent())!;
    expect(link).toMatch(
      /^https:\/\/graemer-org\.github\.io\/freilauf\/companion\/#c=[A-Z2-9]{24}&n=Tuesday%20crew&s=ws%3A%2F%2F127\.0\.0\.1%3A\d+$/,
    );
    await expect(main.getByTestId('circle-qr')).toBeVisible();
    await main.getByTestId('pref-presence').check();
    await main.getByTestId('pref-allow-watch').check();
    await expect(main.getByTestId('meeting-point')).toHaveAttribute('data-status', 'ready', {
      timeout: 15_000,
    });

    // Anna rides alone.
    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('sim-effort').fill('240');
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('ride-pause')).toBeVisible({ timeout: 15_000 });

    // Sam's phone: the same fragment on the companion page (here served locally).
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
    await expect(page.getByTestId('screen-name')).toBeVisible();
    // Once stored, the secret leaves the address bar.
    expect(new URL(page.url()).hash).toBe('');
    await page.getByTestId('name-input').fill('Sam');
    await page.getByTestId('name-save').click();
    await expect(page.getByTestId('screen-home')).toBeVisible();
    const annaRow = page.locator('[data-testid="member"][data-name="Anna"]');
    await expect(annaRow).toHaveAttribute('data-state', 'riding', { timeout: 30_000 });
    await expect(annaRow).toContainText('Riding for');
    await expect(annaRow).toContainText('Free ride');
    // Watch: Anna's app opens a room on request; Sam sees her live numbers.
    await annaRow.getByTestId('watch').click();
    await expect(page.getByTestId('screen-live')).toHaveAttribute('data-status', 'watching', {
      timeout: 40_000,
    });
    await expect(page.getByTestId('live-name')).toHaveText('Anna', { timeout: 15_000 });
    await expect(page.getByTestId('live-power')).toHaveText(/^[1-9]\d+$/, { timeout: 15_000 });
    await expect(page.getByTestId('live-distance')).toHaveText(/^\d+\.\d\d$/);
    await expect(main.getByTestId('ride-watching')).toHaveText(/Sam is watching/, {
      timeout: 15_000,
    });
    await expect(overlay.getByTestId('overlay-watching')).toHaveText('1 watching', {
      timeout: 10_000,
    });

    // A cheer: bubble in the ride view, pill on the overlay.
    await page.getByTestId('cheer-clap').click();
    await expect(page.getByTestId('cheer-feedback')).toContainText('Sent to Anna');
    const bubble = main.getByTestId('cheer-bubble');
    await expect(bubble).toBeVisible({ timeout: 10_000 });
    await expect(bubble).toContainText('Sam');
    await expect(overlay.getByTestId('overlay-cheer')).toContainText('Sam', { timeout: 5_000 });
    // The sender's limit: bursts of 3, then the phone says when the next one may go.
    await page.getByTestId('cheer-allez').click();
    await page.getByTestId('cheer-flame').click();
    await page.getByTestId('cheer-bell').click();
    await expect(page.getByTestId('cheer-feedback')).toContainText('Cheer again in');

    // Finish: the summary counts the cheers by name.
    await main.waitForTimeout(1_000);
    await main.getByTestId('ride-finish').click();
    await main.getByTestId('ride-finish-confirm').click();
    await expect(main.getByTestId('summary-screen')).toBeVisible();
    await expect(main.getByTestId('summary-cheers')).toHaveText(/3 cheers from Sam/);
    // The ride is over: the watch room closes and the phone says so.
    await expect(page.getByTestId('screen-live')).toHaveAttribute('data-status', 'ended', {
      timeout: 20_000,
    });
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
