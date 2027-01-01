// Server-side render tests of the scenery controls in the Routes tab (docs/routes.md).
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { ScenerySummary } from '@freilauf/routes';
import type { App, AppState, SceneryJobStatus, SceneryStatus } from '../appStore';
import { DEFAULT_SETTINGS } from '../../../shared/contract';
import { CommunityService } from '../../core/communityService';
import { AppContext } from './hooks';
import type { RouteEntry } from './routesApi';
import { importRouteFiles, RouteDetails, RoutesTab } from './RoutesTab';
import { SceneryImportOption, sceneryJobText, scenerySummaryText } from './SceneryUi';

const entry = (over: Partial<RouteEntry> = {}): RouteEntry => ({
  id: 'route-mine',
  name: 'Evening loop',
  source: 'imported',
  totalDistanceM: 12_000,
  ascentM: 80,
  descentM: 80,
  loop: true,
  profile: [100, 120, 110],
  outline: [
    [0, 0],
    [100, 100],
  ],
  ...over,
});

function state(scenery: Record<string, SceneryStatus> = {}): AppState {
  return {
    ready: true,
    simMode: false,
    settings: structuredClone(DEFAULT_SETTINGS),
    live: null,
    picker: null,
    busy: {},
    rides: [],
    group: { phase: 'idle' },
    notices: [],
    overlayEditMode: false,
    simEffortW: 180,
    workouts: [],
    selectedWorkoutId: null,
    ftpOutcome: null,
    sharedWorkouts: [],
    sharingWorkoutId: null,
    groupCountdownS: null,
    community: new CommunityService({ storage: null }).view,
    lastButton: null,
    levers: null,
    routes: [entry(), entry({ id: 'builtin-a', name: 'Rolling loop', source: 'builtin' })],
    selectedRouteId: null,
    routeTrack: null,
    sharedRoutes: [],
    sharingRouteId: null,
    lastRide: null,
    scenery,
    routeScenery: null,
  } as unknown as AppState;
}

function stubApp(s: AppState): App {
  const noop = (): void => undefined;
  return {
    store: createStore<AppState>(() => s),
    notify: noop,
    updateSettings: async () => undefined,
    importRoute: () => ({ ok: false, errors: [] }),
    selectRoute: () => true,
    deleteRoute: noop,
    exportRoute: async () => null,
    loadScenery: () => true,
    cancelScenery: noop,
    pauseScenery: noop,
    resumeScenery: noop,
    removeScenery: async () => undefined,
    scenerySummary: async () => undefined,
  } as unknown as App;
}

const actions = {
  importRoute: () => ({ ok: false as const, errors: [] }),
  select: () => undefined,
  remove: () => undefined,
  exportRoute: async () => null,
};

const details = (e: RouteEntry, s: AppState): string =>
  renderToString(
    createElement(
      AppContext.Provider,
      { value: stubApp(s) },
      createElement(RouteDetails, { entry: e, id: 'd', actions, sharing: null }),
    ),
  );

describe('scenery controls (SSR)', () => {
  it('offers "Load surroundings" on import, unticked, with the privacy note', () => {
    const html = renderToString(
      createElement(
        AppContext.Provider,
        { value: stubApp(state()) },
        createElement(RoutesTab, { onGoToRide: () => undefined }),
      ),
    );
    expect(html).toContain('data-testid="route-import-scenery"');
    expect(html).toContain('Load surroundings from OpenStreetMap');
    const box = /<input[^>]*data-testid="route-import-scenery"[^>]*>/.exec(html)![0];
    expect(box).toContain('type="checkbox"');
    expect(box).not.toContain('checked');
    expect(html).toContain('The map server learns roughly where the route runs');
  });

  it('passes the option to every file of an import', async () => {
    const seen: unknown[] = [];
    const file = { name: 'a.gpx', size: 3, text: async () => 'gpx' } as unknown as File;
    await importRouteFiles(
      {
        ...actions,
        importRoute: (_t, _n, o) => {
          seen.push(o);
          return { ok: false, errors: ['x'] };
        },
      },
      [file, file],
      () => 1,
    );
    await importRouteFiles(
      {
        ...actions,
        importRoute: (_t, _n, o) => {
          seen.push(o);
          return { ok: false, errors: ['x'] };
        },
      },
      [file],
      () => 2,
      { scenery: true },
    );
    expect(seen).toEqual([{}, {}, { scenery: true }]);
  });

  it('offers loading later in an imported route’s details, and for built-in real roads only', () => {
    const html = details(entry(), state());
    expect(html).toContain('data-testid="route-scenery-load"');
    expect(html).toContain('Load surroundings');
    expect(details(entry({ id: 'builtin-a', source: 'builtin' }), state())).not.toContain(
      'route-scenery',
    );
    expect(
      details(entry({ id: 'builtin-a', source: 'builtin', region: 'Dolomites, Italy' }), state()),
    ).toContain('data-testid="route-scenery-load"');
  });

  const job = (over: Partial<SceneryJobStatus> = {}): SceneryJobStatus => ({
    phase: 'loading',
    done: 7,
    total: 12,
    retryAt: null,
    server: null,
    reason: null,
    ...over,
  });
  const summary: ScenerySummary = {
    buildings: 132,
    forestM: 2500,
    waterM: 6400,
    places: ['Kleinmoos', 'Auhof'],
    junctions: 14,
    signals: 1,
    oldLights: false,
    noWays: false,
    trees: 210,
    sights: ['Castle'],
    detailsMissing: [],
    missingM: 0,
    totalM: 12_000,
    bytes: 61_000,
    fetchedAt: 1,
    truncated: false,
  };
  const withStatus = (s: Partial<SceneryStatus>): string =>
    details(entry(), state({ 'route-mine': { stored: null, job: null, ...s } }));

  it('shows the summary with the attribution once stored', () => {
    const ready = withStatus({ stored: { bytes: 61_000, summary, rev: 1 } });
    expect(ready).toContain('data-state="ready"');
    expect(ready).toContain(
      '132 buildings · 14 junctions · 1 traffic light · woods 2.5 km · water 6.4 km · 210 trees · 1 sight · Kleinmoos, Auhof · 60 KB',
    );
    expect(ready).toContain('© OpenStreetMap contributors');
    expect(ready).toContain('data-testid="route-scenery-remove"');
    expect(ready).toContain('Load again');
    expect(ready).not.toContain('route-scenery-upgrade');
    expect(scenerySummaryText({ bytes: 2048, summary: null })).toBe('Stored (2 KB).');
    const old = { ...summary, junctions: null, signals: 0 };
    expect(withStatus({ stored: { bytes: 1, summary: old, rev: 1 } })).toContain(
      'route-scenery-upgrade',
    );
  });

  it('offers to add only the details to surroundings loaded without', () => {
    const html = withStatus({
      stored: {
        bytes: 61_000,
        summary: { ...summary, trees: 0, sights: [], detailsMissing: ['nature'] },
        rev: 1,
      },
    });
    expect(html).toContain('route-scenery-add-details');
    const full = withStatus({ stored: { bytes: 61_000, summary, rev: 1 } });
    expect(full).not.toContain('route-scenery-add-details');
    expect(full).toContain('210 trees · 1 sight');
  });

  it('offers to update junctions stored by an older version', () => {
    const old = { bytes: 61_000, summary: { ...summary, oldLights: true }, rev: 1 };
    expect(withStatus({ stored: old })).toContain('data-testid="route-scenery-update"');
    expect(withStatus({ stored: old, job: job() })).not.toContain('route-scenery-update');
    const bare = { bytes: 61_000, summary: { ...summary, noWays: true }, rev: 1 };
    expect(withStatus({ stored: bare })).toContain('data-testid="route-scenery-update"');
    expect(withStatus({ stored: bare })).toContain('route-scenery-ways-upgrade');
    const now = withStatus({ stored: { bytes: 61_000, summary, rev: 1 } });
    expect(now).not.toContain('route-scenery-update');
    expect(now).not.toContain('route-scenery-lights-upgrade');
  });

  it('shows a background import with pause and cancel, next to what is there already', () => {
    const html = withStatus({
      stored: { bytes: 61_000, summary: { ...summary, missingM: 5000 }, rev: 1 },
      job: job({ server: 'maps.example' }),
    });
    expect(html).toContain('Surroundings: 7 of 12 sections');
    expect(html).toContain('asking maps.example');
    expect(html).toContain('data-testid="route-scenery-details-pause"');
    expect(html).toContain('data-testid="route-scenery-details-cancel"');
    expect(html.replace(/<!-- -->/g, '')).toContain('There for 7.0 km of 12.0 km');
    expect(html).not.toContain('Load the rest'); // already on its way
    const stopped = withStatus({
      stored: { bytes: 61_000, summary: { ...summary, missingM: 5000 }, rev: 1 },
    });
    expect(stopped).toContain('data-state="partial"');
    expect(stopped).toContain('Load the rest');
  });

  it('words every phase', () => {
    expect(sceneryJobText(job())).toBe('Surroundings: 7 of 12 sections');
    expect(sceneryJobText(job({ total: 0, done: 0 }))).toBe('Surroundings: starting…');
    expect(sceneryJobText(job({ phase: 'waiting' }))).toBe(
      'Surroundings: 7 of 12 sections · waiting for the map server',
    );
    expect(sceneryJobText(job({ phase: 'held' }))).toMatch(/resting during the ride$/);
    expect(sceneryJobText(job({ phase: 'queued', total: 0 }))).toBe(
      'Surroundings: waiting for the import before it',
    );
    const waiting = withStatus({ job: job({ phase: 'waiting', reason: 'HTTP 504', retryAt: 0 }) });
    expect(waiting).toContain('busy or out of reach (HTTP 504). Freilauf asks again around');
    const failed = withStatus({ job: job({ phase: 'failed', reason: 'It said no.' }) });
    expect(failed).toContain('It said no. What was loaded is kept.');
    expect(failed).toContain('Try again');
    expect(withStatus({ job: job({ phase: 'paused' }) })).toContain('Resume');
  });

  it('offers what to load once the import option is ticked', () => {
    const html = renderToString(
      createElement(SceneryImportOption, {
        value: { junctions: true, townSigns: false },
        onChange: () => undefined,
      }),
    );
    const box = (id: string) => new RegExp(`<input[^>]*data-testid="${id}"[^>]*>`).exec(html)![0];
    expect(box('route-import-scenery-junctions')).toContain('checked');
    expect(box('route-import-scenery-townSigns')).not.toContain('checked');
    expect(html).toContain('in the background');
  });
});
