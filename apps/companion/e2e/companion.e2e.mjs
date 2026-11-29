// End-to-end check of the companion page in mobile-emulated Chromium, without the desktop app:
// the production build served as static files (as GitHub Pages serves docs/companion), a local
// signalling server standing in for the relays (the sandbox cannot reach public relays).
//
// - the page, its CSP <meta>, the manifest and the offline shell (service worker);
// - a damaged link and a non-link are refused with a plain message;
// - two phones open the same circle link: the secret leaves the address bar, each asks for a
//   name, and each sees the other in the meeting point ("On a phone"); a phone never offers
//   Watch for a phone;
// - offline, the page still opens from the service worker's cache;
// - "Notify me when friends ride": offered (off) on an Android phone; on an iPhone in the browser
//   the switch is disabled and the page explains installing first; the service worker carries
//   the push handlers. (Subscribing and delivery: apps/desktop/e2e/push.spec.ts.)
// - "Riding now" (ADR 0016) without a circle, against local fake Nostr relays: the honest empty
//   state, then a synthetic rider — "1 riding now", a dot on the map, the entry, an anonymous
//   cheer that reaches the relay; nothing loads the board's code before the tab opens.
//
//   node apps/companion/e2e/companion.e2e.mjs
// The watch-and-cheer flow with the desktop app is apps/desktop/e2e/companion.spec.ts.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = import.meta.dirname;
const app = path.resolve(here, '..');
const repo = path.resolve(app, '..', '..');
const results = [];
let failed = false;

function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = true;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

async function serveStatic(dir) {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(
      /^\/companion/,
      '',
    );
    const file = path.join(dir, p.endsWith('/') || p === '' ? `${p}/index.html` : p);
    if (!file.startsWith(dir) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${port}/companion/`, close: () => server.close() };
}

/** A fake Nostr relay (packages/p2p/src/testing/fakeNostrRelay.ts); `seed`: one synthetic rider. */
async function startNostrRelay(seed) {
  const args = [path.join(repo, 'packages/p2p/src/testing/fakeNostrRelay.ts')];
  if (seed) args.push('--seed', JSON.stringify(seed));
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = [];
  const url = await new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`fake relay exited with ${code}`)));
    child.stdout.on('data', (d) => {
      for (const line of String(d).split('\n')) {
        if (!line) continue;
        lines.push(line);
        const m = /listening (ws:\/\/\S+)/.exec(line);
        if (m) resolve(m[1]);
      }
    });
  });
  return { url, lines, stop: () => child.kill('SIGTERM') };
}

async function startSignalling() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(repo, 'apps/signalling/src/main.ts')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`signalling exited with ${code}`)));
    child.stdout.on('data', (d) => {
      if (String(d).includes('listening')) resolve();
    });
  });
  return { url: `ws://127.0.0.1:${port}`, stop: () => child.kill('SIGTERM') };
}

function watchProblems(page, label) {
  const problems = [];
  page.on('pageerror', (e) => problems.push(`${label} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) {
      problems.push(`${label} console.${m.type()}: ${m.text()}`);
    }
  });
  return problems;
}

const out = mkdtempSync(path.join(os.tmpdir(), 'freilauf-companion-e2e-'));
execFileSync(process.execPath, [path.join(app, 'scripts', 'publish.mjs'), '--out', out], {
  stdio: 'ignore',
});
const site = await serveStatic(out);
const signalling = await startSignalling();
const browser = await chromium.launch();
try {
  // A circle link as the app makes it, for the local signalling server.
  // (The same secret format as packages/p2p/src/circle.ts: 23 random symbols + a check symbol.)
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let body = '';
  for (let i = 0; i < 23; i++) body += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += (i + 1) * ALPHABET.indexOf(body[i]);
  const secret = body + ALPHABET[sum % ALPHABET.length];
  const fragment = `c=${secret}&n=Tuesday%20crew&s=${encodeURIComponent(signalling.url)}`;

  const phone = async (label, notifications = false) => {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    // Headless Chromium answers "denied" for notifications; a phone that was never asked says
    // "default" (the page then offers the switch).
    if (notifications) {
      await context.addInitScript(() =>
        Object.defineProperty(Notification, 'permission', {
          get: () => 'default',
          configurable: true,
        }),
      );
    }
    const page = await context.newPage();
    return { context, page, problems: watchProblems(page, label) };
  };

  // ── the page itself ──
  const a = await phone('phone A', true);
  const res = await a.page.goto(site.base);
  check('page served', res?.status() === 200);
  const csp = await a.page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  check(
    'CSP meta: own scripts, WebSocket connections only',
    /script-src 'self'/.test(csp ?? '') && /connect-src 'self' wss: ws:/.test(csp ?? ''),
    csp ?? 'none',
  );
  const manifestHref = await a.page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await a.page.request.get(new URL(manifestHref, site.base).href)).json();
  check(
    'manifest: standalone, relative start URL, 192 and 512 px icons',
    manifest.display === 'standalone' &&
      manifest.start_url === './' &&
      ['192x192', '512x512'].every((s) => manifest.icons.some((i) => i.sizes === s)),
  );
  await a.page.getByTestId('screen-welcome').waitFor();
  check('no circle yet: the welcome screen', true);

  // Refused input.
  await a.page.getByTestId('paste-input').fill('freilauf://join/ABCDEF#GHJKMNPQRSTU');
  await a.page.getByTestId('paste-go').click();
  check(
    'a ride invite is not a circle link',
    /not a circle link/.test(await a.page.getByTestId('paste-error').innerText()),
  );
  const damaged = fragment.replace(/c=(\w)/, (_m, ch) => `c=${ch === 'A' ? 'B' : 'A'}`);
  await a.page.getByTestId('paste-input').fill(`${site.base}#${damaged}`);
  await a.page.getByTestId('paste-go').click();
  check(
    'a damaged link is caught',
    /damaged/.test(await a.page.getByTestId('paste-error').innerText()),
  );

  // Offline shell: the service worker is in control after the first load.
  const sw = await a.page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return Boolean(reg.active);
  });
  check('service worker active', sw);

  // ── two phones in the circle ──
  await a.page.goto(`${site.base}#${fragment}`);
  await a.page.getByTestId('screen-name').waitFor();
  check('the secret leaves the address bar once stored', new URL(a.page.url()).hash === '');
  await a.page.getByTestId('name-input').fill('Sam');
  await a.page.getByTestId('name-save').click();
  await a.page.getByTestId('screen-home').waitFor();
  check('circle name shown', (await a.page.locator('h1').innerText()) === 'Tuesday crew');

  const b = await phone('phone B');
  await b.page.goto(`${site.base}#${fragment}`);
  await b.page.getByTestId('name-input').fill('Kim <b>&');
  await b.page.getByTestId('name-save').click();
  const kim = a.page.locator('[data-testid="member"][data-name="Kim <b>&"]');
  const seen = await kim
    .waitFor({ timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  check('phone A sees phone B in the meeting point', seen);
  if (seen) {
    check(
      '…as a phone, without a Watch button',
      /On a phone/.test(await kim.innerText()) && !(await kim.getByTestId('watch').isVisible()),
    );
    check(
      '…its name as text, never as markup',
      (await kim.locator('strong').innerHTML()) === 'Kim &lt;b&gt;&amp;',
    );
  }
  check(
    'status: connected',
    (await a.page.getByTestId('status').getAttribute('data-state')) === 'ready',
  );

  // Notifications: offered on Android, off until switched on.
  const pushCard = a.page.getByTestId('push-card');
  await pushCard.waitFor();
  await a.page.waitForFunction(
    () => document.querySelector('[data-testid="push-card"]')?.getAttribute('data-state') === 'off',
  );
  check(
    'notifications: offered, off by default',
    !(await a.page.getByTestId('push-toggle').isDisabled()) &&
      !(await a.page.getByTestId('push-toggle').isChecked()),
  );
  const swCode = await (await a.page.request.get(new URL('sw.js', site.base).href)).text();
  check(
    'service worker handles push and notification taps',
    /addEventListener\("push"/.test(swCode) &&
      /addEventListener\("notificationclick"/.test(swCode) &&
      /installPushHandlers\(self\)/.test(swCode),
  );
  // Phone B never allowed notifications (headless Chromium blocks them): it says so.
  await b.page.getByTestId('push-card').waitFor();
  await b.page.waitForFunction(
    () =>
      document.querySelector('[data-testid="push-card"]')?.getAttribute('data-state') === 'denied',
  );
  check(
    'notifications blocked: switch disabled, how to allow explained',
    (await b.page.getByTestId('push-toggle').isDisabled()) &&
      /blocked/.test(await b.page.getByTestId('push-hint').innerText()),
  );
  // An iPhone in the browser: no switch, but how to install.
  const iphone = await browser.newContext({ ...devices['iPhone 13'] });
  const ip = await iphone.newPage();
  const ipProblems = watchProblems(ip, 'iPhone');
  await ip.goto(`${site.base}#${fragment}`);
  await ip.getByTestId('name-input').fill('Ivy');
  await ip.getByTestId('name-save').click();
  await ip.getByTestId('push-card').waitFor();
  await ip.waitForFunction(
    () =>
      document.querySelector('[data-testid="push-card"]')?.getAttribute('data-state') ===
      'ios-install',
  );
  check(
    'iPhone in the browser: switch disabled, “Add to Home Screen” explained',
    (await ip.getByTestId('push-toggle').isDisabled()) &&
      /Add to Home Screen/.test(await ip.getByTestId('push-hint').innerText()),
  );
  await iphone.close();
  check('iPhone page without errors', ipProblems.length === 0, ipProblems.join(' | '));

  // Reload: circle and name are remembered (no fragment needed).
  await a.page.reload();
  await a.page.getByTestId('screen-home').waitFor({ timeout: 10_000 });
  check('remembered after a reload', true);

  // Offline: the page still opens from the cache.
  await a.context.setOffline(true);
  const offline = await a.page
    .reload()
    .then(() => a.page.getByTestId('screen-home').waitFor({ timeout: 10_000 }))
    .then(() => true)
    .catch(() => false);
  check('opens offline (service worker shell)', offline);
  await a.context.setOffline(false);

  // ── "Riding now": the public board, no circle needed (fake relays) ──
  const emptyRelay = await startNostrRelay(null);
  const riderRelay = await startNostrRelay({ name: 'Kai', loc: [47.5, 11.5], el: 1800 });
  try {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const relaysFor = (url) =>
      ctx.addInitScript(
        (u) => localStorage.setItem('freilauf.companion.board.relays', JSON.stringify([u])),
        url,
      );
    await relaysFor(emptyRelay.url);
    const page = await ctx.newPage();
    const pageProblems = watchProblems(page, 'board');
    const sockets = [];
    page.on('websocket', (ws) => sockets.push(ws.url()));
    const scripts = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'script') scripts.push(r.url());
    });
    await page.goto(site.base);
    await page.getByTestId('screen-welcome').waitFor();
    check(
      'welcome screen: no relay contacted and the board code not loaded',
      sockets.length === 0 && !scripts.some((u) => /boardSession|board-/.test(u)),
      `${sockets.join(',')} ${scripts.join(',')}`,
    );
    await page.getByTestId('tab-board').click();
    await page.getByTestId('screen-board').waitFor();
    await page.getByTestId('board-empty').waitFor({ state: 'visible', timeout: 15_000 });
    check(
      'empty board: says so honestly (only riders who opted in)',
      /only shows riders who switched on/.test(await page.getByTestId('board-empty').innerText()) &&
        (await page.getByTestId('board-count').innerText()) === '0 riding now',
    );
    check(
      'the board connects to the configured relay only',
      sockets.every((u) => u.startsWith(emptyRelay.url)),
      sockets.join(','),
    );
    // Another relay with one rider on it (the override is read when the tab opens).
    await page.evaluate(
      (u) => localStorage.setItem('freilauf.companion.board.relays', JSON.stringify([u])),
      riderRelay.url,
    );
    await page.getByTestId('tab-circle').click();
    await page.getByTestId('screen-welcome').waitFor();
    await page.evaluate(
      (u) => localStorage.setItem('freilauf.companion.board.relays', JSON.stringify([u])),
      riderRelay.url,
    );
    await page.getByTestId('tab-board').click();
    await page
      .getByTestId('board-count')
      .filter({ hasText: '1 riding now' })
      .waitFor({ timeout: 15_000 });
    check('a rider on the relay: "1 riding now"', true);
    const entry = page.getByTestId('board-entry');
    check(
      'the entry: pseudonym, kind of ride, time, distance, climbing',
      /Kai/.test(await entry.innerText()) &&
        /Route · 3\d min/.test(await entry.innerText()) &&
        /8\.4 km · 120 m up/.test(await entry.innerText()),
      await entry.innerText(),
    );
    check('a dot on the map', (await page.getByTestId('board-dot').count()) === 1);
    await page.getByTestId('board-hide-names').check();
    check('"Hide pseudonyms" shows "A rider"', /A rider/.test(await entry.innerText()));
    await page.getByTestId('board-hide-names').uncheck();
    await entry.click();
    await page.getByTestId('screen-board-entry').waitFor();
    await page.getByTestId('cheer-clap').click();
    check(
      'cheering: "Sent — anonymously"',
      /Sent — anonymously/.test(await page.getByTestId('cheer-feedback').innerText()),
    );
    const deadline = Date.now() + 10_000;
    while (!riderRelay.lines.some((l) => l.startsWith('cheer clap ')) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 100));
    check(
      'the cheer reached the relay, addressed to the ride',
      riderRelay.lines.some((l) => l.startsWith('cheer clap ')),
      riderRelay.lines.join(' | '),
    );
    // Hiding the ride on this phone.
    await page.getByTestId('board-mute').click();
    await page
      .getByTestId('board-count')
      .filter({ hasText: '0 riding now' })
      .waitFor({ timeout: 5_000 });
    check('"Hide this ride" removes it on this phone', true);
    // Leaving the tab closes the relay connection.
    await page.getByTestId('tab-circle').click();
    check('no errors on the board', pageProblems.length === 0, pageProblems.join(' | '));
    await ctx.close();
  } finally {
    emptyRelay.stop();
    riderRelay.stop();
  }

  const problems = [...a.problems, ...b.problems].filter(
    // Going offline on purpose makes the signalling socket fail once.
    (p) => !/ERR_INTERNET_DISCONNECTED|WebSocket connection/.test(p),
  );
  check('no console errors or CSP violations', problems.length === 0, problems.join(' | '));
  await a.context.close();
  await b.context.close();
} catch (err) {
  check('run completed', false, err instanceof Error ? (err.stack ?? err.message) : String(err));
} finally {
  await browser.close();
  site.close();
  signalling.stop();
  rmSync(out, { recursive: true, force: true });
}
console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
