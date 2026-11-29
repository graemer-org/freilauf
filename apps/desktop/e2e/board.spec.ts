import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from '@playwright/test';
import { chromium, devices, expect, test } from '@playwright/test';
import { appDir, atStart, launch, windows } from './helpers';

const relayScript = path.resolve(appDir, '../../packages/p2p/src/testing/fakeNostrRelay.ts');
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

/** The fake Nostr relay as a process; `events` collects what it accepted (`--log`). */
async function startRelay(): Promise<{
  url: string;
  events: { kind: number; content: string }[];
  child: ChildProcess;
}> {
  const child = spawn(process.execPath, [relayScript, '--log'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const events: { kind: number; content: string }[] = [];
  let buffer = '';
  const url = await new Promise<string>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`fake relay exited with ${code}`)));
    child.stdout?.on('data', (d: Buffer) => {
      buffer += String(d);
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const m = /listening (ws:\/\/\S+)/.exec(line);
        if (m) resolve(m[1]!);
        if (line.startsWith('event ')) events.push(JSON.parse(line.slice(6)));
      }
    });
  });
  return { url, events, child };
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

/**
 * The public "Riding now" board end to end over a local fake Nostr relay (the sandbox cannot
 * reach the public ones; the relay checks every signature with its own BIP-340 code). Anna's app
 * (simulation) points its relays at it, switches the board on with a pseudonym, and rides. A
 * phone opens the companion page's "Riding now" tab — no circle — sees "1 riding now", cheers;
 * Anna sees "Someone cheers you on", and the summary counts it apart from friends' cheers.
 */
test('public board: a phone sees the ride, cheers anonymously, the rider sees it', async () => {
  test.setTimeout(240_000);
  const relay = await startRelay();
  const companion = await serveCompanion();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-board-'));
  const app = await launch(dir);
  let browser: Browser | null = null;
  try {
    const { main, overlay } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    await expect(main.getByTestId('first-run')).toBeVisible({ timeout: 20_000 });
    await main.getByTestId('first-run-name').fill('Anna Example');
    await main.getByTestId('first-run-save').click();
    await atStart(main);

    // Off by default: the start screen only offers to look; nothing has been sent.
    await expect(main.getByTestId('board-view-on')).toBeVisible();
    await main.getByTestId('nav-settings').click();
    await expect(main.getByTestId('board-share')).not.toBeChecked();
    await expect(main.getByTestId('board-location')).not.toBeChecked();
    await expect(main.getByTestId('board-preview')).toContainText('nothing while this is off');
    // The relays: the advanced group setting (here: the local fake relay).
    await main.getByTestId('settings-group-advanced').locator(':scope > summary').click();
    const relays = main.getByTestId('settings-relays');
    await relays.fill(relay.url);
    await relays.press('Enter');
    // On, with a pseudonym; the preview shows exactly what goes out — never the rider's name.
    await main.getByTestId('board-share').check();
    const pseudonym = main.getByTestId('board-pseudonym');
    await pseudonym.fill('Kai');
    await pseudonym.press('Enter');
    const preview = main.getByTestId('board-preview-json');
    await expect(preview).toContainText('"name":"Kai"');
    await expect(preview).toContainText('"cheers":1');
    await expect(preview).not.toContainText('Anna');
    await main.getByTestId('screen-back').click();
    await atStart(main);
    expect(relay.events).toEqual([]);

    // The start screen's line: look at the board (same data as the phone's list).
    await main.getByTestId('board-view-on').click();
    await expect(main.getByTestId('board-count')).toHaveText('0 riding now', { timeout: 15_000 });
    await expect(main.getByTestId('board-empty')).toContainText(
      'only lists riders who switched on',
    );

    // Anna rides (recording).
    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('sim-effort').fill('240');
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('ride-pause')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(() => relay.events.filter((e) => e.kind === 30078).length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    const beat = JSON.parse(relay.events.find((e) => e.kind === 30078)!.content) as Record<
      string,
      unknown
    >;
    expect(beat).toMatchObject({ v: 1, mode: 'free', name: 'Kai', cheers: 1 });
    expect(Object.keys(beat).sort()).toEqual(['cheers', 'el', 'km', 'mode', 'name', 'up', 'v']);

    // A phone, no circle: "Riding now".
    browser = await phoneBrowser();
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    await phone.addInitScript(
      (u) => localStorage.setItem('freilauf.companion.board.relays', JSON.stringify([u])),
      relay.url,
    );
    const page = await phone.newPage();
    const phoneErrors: string[] = [];
    page.on('pageerror', (e) => phoneErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || /Content Security Policy/i.test(m.text()))
        phoneErrors.push(m.text());
    });
    await page.goto(companion.url);
    await expect(page.getByTestId('screen-welcome')).toBeVisible();
    await page.getByTestId('tab-board').click();
    await expect(page.getByTestId('board-count')).toHaveText('1 riding now', { timeout: 20_000 });
    const entry = page.getByTestId('board-entry');
    await expect(entry).toContainText('Kai');
    await expect(entry).toContainText('Free ride');
    await expect(page.getByTestId('board-dot')).toHaveCount(0); // no area shown (switch off)
    await entry.click();
    await expect(page.getByTestId('screen-board-entry')).toHaveAttribute('data-status', 'live');
    await page.getByTestId('cheer-clap').click();
    await expect(page.getByTestId('cheer-feedback')).toContainText('Sent — anonymously');

    // Anna: "Someone cheers you on" in the ride view and on the overlay.
    const bubble = main.getByTestId('cheer-bubble');
    await expect(bubble).toBeVisible({ timeout: 15_000 });
    await expect(bubble).toContainText('Someone cheers you on');
    await expect(bubble).toHaveAttribute('data-anonymous', 'true');
    await expect(overlay.getByTestId('overlay-cheer')).toContainText('Someone', { timeout: 5_000 });

    // Finish: "ended" goes out, the phone's list empties, the summary counts the cheer apart.
    await main.waitForTimeout(1_000);
    await main.getByTestId('ride-finish').click();
    await main.getByTestId('ride-finish-confirm').click();
    await expect(main.getByTestId('summary-screen')).toBeVisible();
    await expect(main.getByTestId('summary-public-cheers')).toHaveText(
      /1 anonymous cheer from the public board/,
    );
    await expect(main.getByTestId('summary-cheers')).toHaveCount(0);
    await expect(page.getByTestId('screen-board-entry')).toHaveAttribute('data-status', 'gone', {
      timeout: 15_000,
    });
    expect(relay.events.some((e) => e.kind === 30078 && e.content === '{"v":1,"end":1}')).toBe(
      true,
    );
    // Never anything with the rider's name, power or heart rate.
    for (const e of relay.events) expect(e.content).not.toMatch(/Anna|power|heart/i);
    expect(errors).toEqual([]);
    expect(phoneErrors).toEqual([]);
  } finally {
    await browser?.close();
    await app.close();
    relay.child.kill();
    companion.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
