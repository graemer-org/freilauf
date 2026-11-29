import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from '@playwright/test';
import { chromium, devices, expect, test } from '@playwright/test';
import { makeTestSubscription, startFakePushService } from './fakePushService';
import { appDir, atStart, finishRide, launch, windows } from './helpers';

/**
 * "Tell friends' phones when I start riding" end to end (ADR 0015), without any real push
 * service (the sandbox reaches none):
 *
 * - a local **fake push service** stands in for FCM/Mozilla/Apple; the app is told it may send
 *   there by the test-only FREILAUF_PUSH_TEST_ORIGIN (an unpackaged app only);
 * - Sam's phone (mobile-emulated Chromium, which cannot get a real push subscription) has
 *   `PushManager.subscribe` replaced by one that returns a **synthetic subscription** whose key
 *   pair the test generated — the page's real flow (permission, subscribe with the circle's key,
 *   announce over the meeting point, "Known to Anna's app") runs unchanged;
 * - Anna's app (simulation) rides; a minute later the fake service must receive one push whose
 *   VAPID JWT verifies with the circle key (recomputed here with Node's HKDF + ECDH) and whose
 *   body decrypts with the subscription's private key to the expected "riding" payload.
 */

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

/** The circle's VAPID public key and tag, from the definition (independent of the app's code). */
function circleKeys(secret: string): { publicKey: string; tag: string } {
  const d = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(secret),
      Buffer.from('freilauf/push-vapid/v1'),
      Buffer.from('p256 0'),
      32,
    ),
  );
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    tag: crypto
      .createHash('sha256')
      .update(`freilauf/push-circle/v1:${secret}`)
      .digest('hex')
      .slice(0, 16),
  };
}

test('push: a friend’s phone subscribes through the meeting point and gets “Anna is riding”', async () => {
  test.setTimeout(300_000);
  const push = await startFakePushService();
  const sub = await makeTestSubscription(push.endpoint('sam'), 'sam');
  push.add(sub);
  const port = await freePort();
  const signalling = await startSignalling(port);
  const companion = await serveCompanion();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-push-'));
  const app = await launch(dir, [], { FREILAUF_PUSH_TEST_ORIGIN: push.origin });
  let browser: Browser | null = null;
  try {
    const { main } = await windows(app);
    const errors: string[] = [];
    main.on('pageerror', (e) => errors.push(e.message));
    await expect(main.getByTestId('first-run')).toBeVisible({ timeout: 20_000 });
    await main.getByTestId('first-run-name').fill('Anna');
    await main.getByTestId('first-run-save').click();
    await atStart(main);
    await main.getByTestId('with-group').click();
    await main.getByTestId('group-advanced').locator(':scope > summary').click();
    await main.getByTestId('group-server-input').fill(`ws://127.0.0.1:${port}`);
    await main.getByTestId('group-server-save').click();
    await main.getByTestId('with-alone').click();
    await main.getByTestId('circle-name-input').fill('Tuesday crew');
    await main.getByTestId('circle-create').click();
    await main.getByTestId('circle-show-invite').click();
    const link = (await main.getByTestId('circle-link').textContent())!;
    const secret = /#c=([A-Z2-9]{24})/.exec(link)![1]!;
    const expected = circleKeys(secret);
    push.expectKey(expected.publicKey);
    await main.getByTestId('pref-presence').check();
    await main.getByTestId('pref-allow-watch').check();
    // The switch is off by default; on, the list of phones is empty for now.
    await expect(main.getByTestId('pref-notify-phones')).not.toBeChecked();
    await main.getByTestId('pref-notify-phones').check();
    await expect(main.getByTestId('notify-no-phones')).toBeVisible();
    await expect(main.getByTestId('meeting-point')).toHaveAttribute('data-status', 'ready', {
      timeout: 15_000,
    });

    // Sam's phone: a synthetic subscription instead of the browser's push service.
    browser = await phoneBrowser();
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    await phone.addInitScript(
      (cfg: { endpoint: string; p256dh: string; auth: string }) => {
        let current: unknown = null;
        const w = window as unknown as Record<string, unknown>;
        Object.defineProperty(Notification, 'permission', {
          get: () => 'granted',
          configurable: true,
        });
        Notification.requestPermission = async () => 'granted';
        PushManager.prototype.subscribe = async function (opts?: PushSubscriptionOptionsInit) {
          const key = new Uint8Array(opts?.applicationServerKey as Uint8Array);
          w['__applicationServerKey'] = Array.from(key);
          const s = {
            endpoint: cfg.endpoint,
            options: { applicationServerKey: key.buffer, userVisibleOnly: true },
            toJSON: () => ({
              endpoint: cfg.endpoint,
              keys: { p256dh: cfg.p256dh, auth: cfg.auth },
            }),
            unsubscribe: async () => {
              current = null;
              return true;
            },
          };
          current = s;
          return s as unknown as PushSubscription;
        };
        PushManager.prototype.getSubscription = async function () {
          return current as PushSubscription | null;
        };
      },
      { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
    );
    const page = await phone.newPage();
    const phoneErrors: string[] = [];
    page.on('pageerror', (e) => phoneErrors.push(e.message));
    await page.goto(`${companion.url}#${link.split('#')[1]}`);
    await page.getByTestId('name-input').fill('Sam');
    await page.getByTestId('name-save').click();
    await expect(page.getByTestId('screen-home')).toBeVisible();
    const card = page.getByTestId('push-card');
    await expect(card).toHaveAttribute('data-state', 'off', { timeout: 15_000 });
    await page.getByTestId('push-toggle').check();
    await expect(card).toHaveAttribute('data-state', 'on', { timeout: 15_000 });
    // Subscribed with the circle's VAPID key, which every member derives from the secret.
    const appKey = await page.evaluate(
      () => (window as unknown as Record<string, number[]>)['__applicationServerKey'],
    );
    expect(Buffer.from(appKey ?? []).toString('base64url')).toBe(expected.publicKey);
    await expect(page.getByTestId('push-status')).toContainText('Known to Anna’s app', {
      timeout: 30_000,
    });
    // Anna's app lists the phone that will be told.
    const row = main.locator('[data-testid="notify-phone"][data-name="Sam"]');
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row).toHaveAttribute('data-own', 'false');

    // Anna rides: one minute later the fake push service gets a push it can verify and decrypt.
    await main.getByTestId('start-open-ride').click();
    await main.getByTestId('sim-effort').fill('220');
    const started = Date.now();
    await main.getByTestId('ride-start').click();
    await expect(main.getByTestId('ride-pause')).toBeVisible({ timeout: 15_000 });
    const got = await push.next('sam', 120_000);
    expect(Date.now() - started).toBeGreaterThan(55_000);
    expect(got.error).toBeUndefined();
    expect(got.ok).toBe(true);
    expect(got.vapid?.claims).toMatchObject({
      aud: push.origin,
      sub: 'https://github.com/graemer-org/freilauf',
    });
    expect(got.headers['ttl']).toBe('1200');
    expect(got.headers['urgency']).toBe('normal');
    expect(got.payload).toMatchObject({
      v: 1,
      type: 'riding',
      name: 'Anna',
      mode: 'free',
      c: expected.tag,
      watch: true,
    });
    expect((got.payload as { r: string }).r).toMatch(/^[a-z0-9]{8,24}$/);
    expect(got.bodyBytes).toBeLessThan(400);
    // Once per ride (and per 30 min): nothing more arrives.
    await main.waitForTimeout(5_000);
    expect(push.received.filter((r) => r.id === 'sam')).toHaveLength(1);
    // Back on the start screen, the circle card says what happened.
    await finishRide(main);
    await main.getByTestId('summary-done').click();
    await atStart(main);
    await expect(main.getByTestId('notify-last')).toContainText('Sent to 1 phone', {
      timeout: 10_000,
    });
    await expect(main.getByTestId('notify-last')).toContainText('Last told');
    expect(errors).toEqual([]);
    expect(phoneErrors).toEqual([]);
  } finally {
    await browser?.close();
    await app.close();
    signalling.kill();
    companion.close();
    await push.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
