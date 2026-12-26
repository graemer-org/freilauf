/**
 * A stage for the ride scenes: the built app with the made-up tour route
 * (packages/routes/test/townFixture.ts) imported with its surroundings, where a test can put the
 * rider anywhere, freeze the clock and hand the scene and its overlays any live state. Used by
 * rendering.spec.ts and by the screenshot tour (sceneTour.spec.ts, docs/rendering.md).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { _electron as electron, expect } from '@playwright/test';
import { makeTown, type TownPlace } from '../../../packages/routes/test/townFixture';
import type { ProbeBox } from '../src/renderer/main/ui/scene/sceneProbe';
import { appDir, atStart, electronArgs, mainEntry, windows } from './helpers';
import { fakeOverpass } from './osmScenery';

export interface Shot {
  /** Route distance (m). */
  at: number;
  lateral?: number;
  timeMs?: number;
  speedMps?: number;
  lean?: number;
  crank?: number;
  /** Merged over the app's live state, one level deep. */
  live?: Record<string, unknown>;
  chalk?: { atM: number; text: string; author?: string; style?: string; more?: number }[];
}

export interface Stage {
  app: ElectronApplication;
  main: Page;
  places: Record<string, TownPlace>;
  errors: string[];
  show(shot: Shot): Promise<void>;
  boxes(): Promise<ProbeBox[]>;
  /** Heading of the camera in the picture shown (radians, as laid out). */
  yaw(): Promise<number>;
  size(width: number, height: number): Promise<void>;
  close(): Promise<void>;
}

export interface StageOptions {
  /** Built main script to run instead of this checkout's (to compare two builds). */
  entry?: string;
  scale?: number;
  scenery?: boolean;
  /** Another route than the tour, with what the map holds around it. */
  route?: StageRoute;
}

export interface StageRoute {
  /** As in its GPX. */
  name: string;
  gpx: string;
  overpass: unknown;
}

/** Imports the tour route with its surroundings into a user-data folder. */
async function importTour(main: Page, scenery: boolean, route?: StageRoute): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-tour-'));
  const file = path.join(dir, 'tour.gpx');
  const town = route ?? { name: 'Rendering tour', ...makeTown() };
  fs.writeFileSync(file, town.gpx);
  const server = await fakeOverpass(() => 200, JSON.stringify(town.overpass));
  try {
    await main.evaluate(
      (url) => window.freilauf.settings.update({ scenery: { overpassUrl: url } }),
      server.url,
    );
    await main.getByTestId('ride-kind-route').click();
    if (scenery) await main.getByTestId('route-import-scenery').check();
    await main.getByTestId('route-import').setInputFiles(file);
    const row = main.getByTestId('route-row').filter({ hasText: town.name });
    await expect(row).toBeVisible();
    if (scenery)
      await expect(row.getByTestId('route-scenery-badge')).toBeVisible({ timeout: 60_000 });
    await row.getByTestId('route-select').click();
    await row.getByTestId('route-go-ride').click();
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function openStage(options: StageOptions = {}): Promise<Stage> {
  const { entry = mainEntry, scale = 1, scenery = true } = options;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'freilauf-e2e-st-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.ELECTRON_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: [entry, ...electronArgs().slice(1), `--force-device-scale-factor=${scale}`],
    cwd: appDir,
    env: { ...env, FREILAUF_USER_DATA: userData, FREILAUF_SIM: '1' },
  });
  const { main } = await windows(app);
  const errors: string[] = [];
  main.on('pageerror', (e) => errors.push(e.message));
  await atStart(main);
  await importTour(main, scenery, options.route);
  await main.evaluate(() => {
    globalThis.__freilaufScene = { pose: { distanceM: 5, timeMs: 1_000_000 }, boxes: [] };
  });
  await main.getByTestId('start-open-ride').click();
  const scene = main.getByTestId('ride-scene');
  await expect(scene).toHaveAttribute('data-view', 'road');
  if (scenery) await expect(scene).toHaveAttribute('data-scenery', 'on', { timeout: 15_000 });
  // From here on the stage has the last word on what the scene and its overlays are told.
  await main.evaluate(() => {
    const store = globalThis.__freilaufScene!.store!;
    const w = globalThis as unknown as { __stage: Record<string, unknown> };
    w.__stage = {};
    const set = store.setState;
    type Any = Record<string, unknown>;
    const plain = (v: unknown): v is Any =>
      typeof v === 'object' && v !== null && !Array.isArray(v);
    const merged = (base: Any | null, over: Any): Any => {
      const out: Any = { ...base };
      for (const [k, v] of Object.entries(over))
        out[k] = plain(v) && plain(out[k]) ? { ...(out[k] as Any), ...v } : v;
      return out;
    };
    store.setState = ((p: unknown, replace?: unknown) => {
      const next = (
        typeof p === 'function' ? (p as (s: unknown) => Any)(store.getState()) : p
      ) as Any;
      const live = w.__stage.live as Any | undefined;
      const companion = w.__stage.companion as Any | undefined;
      // The untouched values, so that nothing of one picture is left in the next.
      if ('live' in next) w.__stage.baseLive = next.live;
      if ('companion' in next) w.__stage.baseCompanion = next.companion;
      const patched = {
        ...next,
        ...(live && 'live' in next ? { live: merged(next.live as Any, live) } : {}),
        ...(companion && 'companion' in next
          ? { companion: { ...(next.companion as Any), ...companion } }
          : {}),
      };
      (set as (a: unknown, b?: unknown) => void)(patched, replace);
    }) as typeof store.setState;
  });
  const places = makeTown().places;
  const stage: Stage = {
    app,
    main,
    places,
    errors,
    async show(shot) {
      await main.evaluate((s) => {
        const probe = globalThis.__freilaufScene!;
        const w = globalThis as unknown as { __stage: Record<string, unknown> };
        const st = probe.store!.getState();
        const base = {
          live: w.__stage.baseLive ?? st.live,
          companion: 'baseCompanion' in w.__stage ? w.__stage.baseCompanion : st.companion,
        } as { live: typeof st.live; companion: typeof st.companion };
        const track = st.routeTrack!;
        const speedMps = s.speedMps ?? 8.3;
        w.__stage.live = {
          ...s.live,
          ride: {
            state: 'riding',
            speedMps,
            cadenceRpm: 85,
            powerW: 214,
            heartRateBpm: 141,
            ...(s.live?.ride as object),
          },
          route: { routeId: track.id, distanceM: s.at, lap: 1, finished: false },
        };
        w.__stage.companion = {
          chalk: {
            ...((base.companion as { chalk?: object } | null)?.chalk ?? {}),
            route: {
              routeId: track.id.replace(/-\d+m$/, ''),
              items: (s.chalk ?? []).map((c, i) => ({
                key: `c${i}`,
                atM: c.atM,
                text: c.text,
                author: c.author ?? 'Anna',
                style: c.style ?? 'white',
                more: c.more ?? 0,
                ids: [`c${i}`],
                authors: [c.author ?? 'Anna'],
              })),
            },
          },
        };
        probe.pose = {
          distanceM: s.at,
          lateral: s.lateral ?? 0,
          timeMs: s.timeMs ?? 1_000_000,
          speedMps,
          crank: s.crank ?? 2.2,
          ...(s.lean === undefined ? {} : { lean: s.lean }),
        };
        probe.store!.setState(base);
        probe.frames = 0;
      }, shot);
      await main.waitForFunction(() => (globalThis.__freilaufScene?.frames ?? 0) >= 3);
    },
    boxes: () => main.evaluate(() => globalThis.__freilaufScene!.boxes ?? []),
    yaw: () => main.evaluate(() => globalThis.__freilaufScene!.yaw ?? Number.NaN),
    async size(width, height) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          for (const win of BrowserWindow.getAllWindows())
            if (!win.webContents.getURL().includes('overlay')) win.setContentSize(w!, h!);
        },
        [width, height],
      );
      await main.waitForFunction(([w]) => Math.abs(innerWidth - w!) < 40, [width]);
      await main.waitForTimeout(150);
    },
    async close() {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    },
  };
  return stage;
}
