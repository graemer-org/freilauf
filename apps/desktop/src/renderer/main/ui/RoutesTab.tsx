import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  CATALOGUE_ATTRIBUTION,
  CATALOGUE_KINDS,
  type CatalogueKind,
  normalizeRouteStart,
  type RouteTrack,
  type SceneryFeatures,
} from '@freilauf/routes';
import { chalkRouteId } from '@freilauf/p2p';
import { ChalkComposer, ChalkList } from './ChalkUi';
import { useCompanion } from './CheerUi';
import { downloadText } from './download';
import { useApp, useAppState } from './hooks';
import { RouteOutline, RouteProfile } from './RouteGraphics';
import { ProfilePicker } from './RoutePick';
import { SceneryBadge, SceneryDetails, SceneryImportOption } from './SceneryUi';
import {
  EMPTY_WEATHER_DAY,
  WeatherBadge,
  WeatherDetails,
  WeatherImportOption,
  type WeatherDay,
} from './WeatherUi';
import {
  hasRouteState,
  routeActions,
  routeJumps,
  type RouteActions,
  type RouteEntry,
  type RouteImportOptions,
  routeSharing,
  type RouteSharing,
  routesOf,
  selectedRouteIdOf,
  sharedRoutesOf,
  sharingRouteIdOf,
  type SharedRoute,
} from './routesApi';
import {
  formatClimb,
  formatGradient,
  formatKm,
  formatRouteKm,
  profilePointInfo,
  routeImageLabel,
  routeSummary,
  steepestGradient,
  trackPointInfo,
  trackPosition,
} from './routeView';

/** GPX files above this are rejected before they are read. */
export const MAX_ROUTE_IMPORT_BYTES = 20 * 1024 * 1024;

interface ImportOutcome {
  key: number;
  fileName: string;
  ok: boolean;
  name?: string;
  messages: string[];
}

// ───────────── rows ─────────────

function RouteThumbs({ entry }: { entry: RouteEntry }) {
  const label = routeImageLabel(entry);
  return (
    <div className="rt-thumbs">
      <RouteOutline outline={entry.outline} loop={entry.loop} label={`Shape of ${label}`} />
      <RouteProfile profile={entry.profile} label={`Elevation profile of ${label}`} />
    </div>
  );
}

function DeleteRoute({ id, actions }: { id: string; actions: RouteActions }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button
        type="button"
        className="btn btn-small btn-danger"
        data-testid="route-delete"
        onClick={() => setConfirming(true)}
      >
        Delete
      </button>
    );
  }
  return (
    <span className="button-row" role="group" aria-label="Delete route?">
      <span className="confirm-label">Delete this route?</span>
      <button
        type="button"
        className="btn btn-small btn-danger-solid"
        data-testid="route-delete-confirm"
        onClick={() => {
          setConfirming(false);
          actions.remove(id);
        }}
      >
        Delete
      </button>
      <button type="button" className="btn btn-small" onClick={() => setConfirming(false)}>
        Keep
      </button>
    </span>
  );
}

/** A route's details (exported for the server-render tests). */
export function RouteDetails({
  entry,
  id,
  actions,
  sharing,
}: {
  entry: RouteEntry;
  id: string;
  actions: RouteActions;
  sharing: RouteSharing | null;
}) {
  const app = useApp();
  const sharingId = useAppState(sharingRouteIdOf);
  const riding = useAppState((s) => (s.live?.ride.state ?? 'idle') !== 'idle');
  const jumps = useMemo(() => routeJumps(app), [app]);
  const [loaded, setLoaded] = useState<RouteTrack | null>(null);
  const known = useMemo(() => jumps?.trackFor(entry.id) ?? null, [jumps, entry.id]);
  const track = known ?? loaded;
  useEffect(() => {
    if (known) return;
    let gone = false;
    void jumps?.loadTrack(entry.id).then((t) => !gone && setLoaded(t));
    return () => {
      gone = true;
    };
  }, [known, jumps, entry.id]);
  const total = entry.totalDistanceM;
  const startM = entry.startM ?? 0;
  // Exact from the track when there is one; from the thumbnail profile otherwise.
  const info = useCallback(
    (m: number) => {
      const at = normalizeRouteStart(entry, m);
      return track ? trackPointInfo(track, at) : profilePointInfo(entry.profile, total, at);
    },
    [entry, track, total],
  );
  const steepest = useMemo(
    () => steepestGradient(track?.elevationM ?? entry.profile, entry.totalDistanceM, 200),
    [track, entry.profile, entry.totalDistanceM],
  );
  const label = routeImageLabel(entry);
  // Chalk messages (ADR 0014): only routes with a shareable identity can carry them.
  const chalkId = chalkRouteId(entry.id);
  const [writeAt, setWriteAt] = useState<number | null>(null);
  const chalkRevision = useCompanion((c) => c.chalk?.revision ?? 0);
  const chalkShown = useCompanion((c) => c.chalk?.shown ?? true);
  const chalkMarks = useMemo(
    () =>
      chalkId && chalkShown && total > 0
        ? (app.chalkRows?.(chalkId) ?? [])
            .filter((r) => !r.hidden)
            .map((r) => ({ id: r.id, at: Math.min(1, r.atM / total), style: r.style }))
        : [],
    [app, chalkId, chalkShown, total, chalkRevision],
  );
  const save = async (): Promise<void> => {
    const file = await actions.exportRoute(entry.id).catch(() => null);
    if (!file) {
      app.notify('error', 'This route could not be exported.');
      return;
    }
    downloadText(file.fileName, file.text, 'application/gpx+xml');
  };
  return (
    <div className="wo-details rt-details" id={id} data-testid="route-details">
      <div className="rt-details-graphs">
        <RouteOutline
          outline={entry.outline}
          loop={entry.loop}
          size="lg"
          label={`Map of ${label}`}
          startPoint={track && startM > 0 ? trackPosition(track, startM) : undefined}
        />
        {jumps ? (
          <ProfilePicker
            mode="start"
            testId="route-details-profile-pick"
            label={`Elevation profile of ${label} Choose where the next ride starts.`}
            distanceAt={(f) => f * total}
            fractionOf={(m) => (total > 0 ? Math.max(0, Math.min(1, m / total)) : null)}
            spanM={total}
            info={info}
            currentM={startM}
            onPick={(m) => jumps.setStart(entry.id, m)}
            disabled={riding}
            {...(chalkId
              ? {
                  extraAction: {
                    label: 'Write on the road here',
                    testId: 'chalk-write-here',
                    onPick: (m: number) => setWriteAt(m),
                  },
                }
              : {})}
          >
            <RouteProfile
              profile={entry.profile}
              size="lg"
              startAt={startM > 0 && total > 0 ? startM / total : undefined}
              chalk={chalkMarks}
              label={`Elevation profile of ${label}`}
            />
          </ProfilePicker>
        ) : (
          <RouteProfile profile={entry.profile} size="lg" label={`Elevation profile of ${label}`} />
        )}
      </div>
      {jumps && (
        <p className="rt-start-row" data-testid="route-start-row">
          <span data-testid="route-start-info">
            {startM > 0
              ? `The next ride starts at ${formatRouteKm(startM)}.`
              : riding
                ? 'Rides start at the beginning.'
                : 'Rides start at the beginning. Click the profile to start somewhere else.'}
          </span>
          {startM > 0 && (
            <button
              type="button"
              className="btn btn-small"
              data-testid="route-start-reset"
              disabled={riding}
              onClick={() => jumps.setStart(entry.id, 0)}
            >
              Start from the beginning
            </button>
          )}
        </p>
      )}
      {entry.description && <p className="wo-description">{entry.description}</p>}
      {entry.challenge && (
        <p className="wo-description" data-testid="route-challenge">
          <strong>Challenge:</strong> {entry.challenge}
        </p>
      )}
      {chalkId && <ChalkList routeId={chalkId} />}
      {chalkId && writeAt !== null && (
        <ChalkComposer
          routeId={chalkId}
          routeName={entry.name}
          atM={writeAt}
          onClose={() => setWriteAt(null)}
        />
      )}
      <SceneryDetails entry={entry} riding={riding} />
      <WeatherDetails entry={entry} riding={riding} />
      <dl className="rt-facts">
        <div>
          <dt>Distance</dt>
          <dd>{formatKm(entry.totalDistanceM)}</dd>
        </div>
        <div>
          <dt>Climbing</dt>
          <dd>{formatClimb(entry.ascentM)}</dd>
        </div>
        <div>
          <dt>Descending</dt>
          <dd>{formatClimb(entry.descentM)}</dd>
        </div>
        {steepest !== null && (
          <div title="Steepest 200 m, from the route's profile">
            <dt>Steepest 200 m</dt>
            <dd data-testid="route-steepest">≈ {formatGradient(steepest)}</dd>
          </div>
        )}
        <div>
          <dt>Kind</dt>
          <dd>{entry.loop ? 'Loop — ride as many laps as you like' : 'Point to point'}</dd>
        </div>
      </dl>
      <div className="button-row wo-file-actions">
        <button
          type="button"
          className="btn btn-small"
          data-testid="route-export"
          onClick={() => void save()}
        >
          Save as GPX file
        </button>
        {sharing &&
          (sharingId === entry.id ? (
            <button
              type="button"
              className="btn btn-small"
              data-testid="route-share-stop"
              onClick={() => sharing.stop()}
            >
              Stop sharing
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-small"
              data-testid="route-share"
              onClick={() => sharing.share(entry.id)}
            >
              Share with group
            </button>
          ))}
        {entry.source === 'imported' && <DeleteRoute id={entry.id} actions={actions} />}
      </div>
    </div>
  );
}

function SelectRoute({
  entry,
  selected,
  locked,
  lockNoteId,
  actions,
  onGoToRide,
  onSelect,
}: {
  entry: RouteEntry;
  selected: boolean;
  locked: boolean;
  lockNoteId: string;
  actions: RouteActions;
  onGoToRide: () => void;
  onSelect?: () => void;
}) {
  if (selected) {
    return (
      <div className="button-row wo-selected-actions">
        <span className="wo-selected-tag" data-testid="route-selected">
          <span aria-hidden="true">✓</span> Selected for next ride
        </span>
        <button
          type="button"
          className="btn btn-small btn-primary"
          data-testid="route-go-ride"
          onClick={onGoToRide}
        >
          Done
        </button>
        <button
          type="button"
          className="btn btn-small"
          data-testid="route-clear"
          disabled={locked}
          aria-describedby={locked ? lockNoteId : undefined}
          onClick={() => actions.select(null)}
        >
          Clear
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="btn btn-small"
      data-testid="route-select"
      aria-label={`Select ${entry.name} for the next ride`}
      disabled={locked}
      aria-describedby={locked ? lockNoteId : undefined}
      onClick={() => (onSelect ? onSelect() : actions.select(entry.id))}
    >
      Select
    </button>
  );
}

function RouteRow({
  entry,
  locked,
  lockNoteId,
  actions,
  sharing,
  onGoToRide,
}: {
  entry: RouteEntry;
  locked: boolean;
  lockNoteId: string;
  actions: RouteActions;
  sharing: RouteSharing | null;
  onGoToRide: () => void;
}) {
  const selected = useAppState((s) => selectedRouteIdOf(s) === entry.id);
  const shared = useAppState((s) => sharingRouteIdOf(s) === entry.id);
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <li
      className={`wo-row route-row${selected ? ' is-selected' : ''}`}
      data-testid="route-row"
      data-route-id={entry.id}
      data-selected={selected || undefined}
    >
      <div className="wo-info">
        <h3 className="wo-name">
          {entry.name}
          {shared && <span className="tag tag-accent">Sharing</span>}
        </h3>
        {entry.source === 'builtin' && (
          <p className="wo-meta" data-testid="route-where">
            {[
              entry.region ?? 'Made-up road',
              ...(entry.kinds ?? []).map((k) => KIND_LABEL[k]),
            ].join(' · ')}
          </p>
        )}
        {entry.description && <p className="wo-desc">{entry.description}</p>}
        <p className="wo-meta" data-testid="route-summary">
          {routeSummary(entry)}
        </p>
        <SceneryBadge entry={entry} />
        {entry.source === 'imported' && <WeatherBadge entry={entry} />}
      </div>
      <div className="wo-preview">
        <RouteThumbs entry={entry} />
      </div>
      <div className="wo-actions">
        <SelectRoute
          entry={entry}
          selected={selected}
          locked={locked}
          lockNoteId={lockNoteId}
          actions={actions}
          onGoToRide={onGoToRide}
        />
        <button
          type="button"
          className="btn btn-small btn-quiet wo-toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          data-testid="route-details-toggle"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Hide details' : 'Details'}
        </button>
      </div>
      {open && <RouteDetails entry={entry} id={detailsId} actions={actions} sharing={sharing} />}
    </li>
  );
}

function SharedRouteRow({
  shared,
  locked,
  lockNoteId,
  actions,
  adopt,
  onGoToRide,
}: {
  shared: SharedRoute;
  locked: boolean;
  lockNoteId: string;
  actions: RouteActions;
  adopt: (peerId: string) => void;
  onGoToRide: () => void;
}) {
  const { entry } = shared;
  const selected = useAppState((s) => selectedRouteIdOf(s) === entry.id);
  return (
    <li
      className={`wo-row route-row${selected ? ' is-selected' : ''}`}
      data-testid="shared-route-row"
      data-route-id={entry.id}
    >
      <div className="wo-info">
        <h3 className="wo-name">{entry.name}</h3>
        <p className="wo-desc">{`Shared by ${shared.peerName}`}</p>
        <p className="wo-meta">{routeSummary(entry)}</p>
      </div>
      <div className="wo-preview">
        <RouteThumbs entry={entry} />
      </div>
      <div className="wo-actions">
        {selected ? (
          <SelectRoute
            entry={entry}
            selected
            locked={locked}
            lockNoteId={lockNoteId}
            actions={actions}
            onGoToRide={onGoToRide}
          />
        ) : (
          <button
            type="button"
            className="btn btn-small"
            data-testid="shared-route-use"
            disabled={locked}
            aria-describedby={locked ? lockNoteId : undefined}
            onClick={() => adopt(shared.peerId)}
          >
            Use this route
          </button>
        )}
      </div>
    </li>
  );
}

// ───────────── import ─────────────

function ImportResults({ results, onClear }: { results: ImportOutcome[]; onClear: () => void }) {
  return (
    <div
      className="card wo-import-results"
      role="status"
      aria-live="polite"
      data-testid="route-import-results"
    >
      <ul className="list">
        {results.map((r) => (
          <li
            key={r.key}
            className={`wo-import-result ${r.ok ? 'is-ok' : 'is-error'}`}
            data-testid="route-import-result"
            data-ok={r.ok}
          >
            <span className="wo-import-mark" aria-hidden="true">
              {r.ok ? '✓' : '!'}
            </span>
            <div className="wo-import-text">
              <p>
                <strong>{r.fileName}</strong>
                {r.ok ? ` — imported as “${r.name ?? ''}”.` : ' — could not be imported.'}
              </p>
              {r.messages.length > 0 && (
                <ul className="wo-import-messages">
                  {r.messages.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="button-row end wo-import-foot">
        <button type="button" className="btn btn-small btn-quiet" onClick={onClear}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** Reads and imports files one by one; one outcome per file. */
export async function importRouteFiles(
  actions: RouteActions,
  files: readonly File[],
  nextKey: () => number,
  options: RouteImportOptions = {},
): Promise<ImportOutcome[]> {
  const out: ImportOutcome[] = [];
  for (const file of files) {
    const base = { key: nextKey(), fileName: file.name || 'Unnamed file' };
    if (file.size > MAX_ROUTE_IMPORT_BYTES) {
      out.push({
        ...base,
        ok: false,
        messages: [
          'The file is larger than 20 MB; even long routes are much smaller. It was not read.',
        ],
      });
      continue;
    }
    try {
      const text = await file.text();
      const result = await actions.importRoute(text, file.name, options);
      if (result.ok) {
        out.push({
          ...base,
          ok: true,
          name: result.entry.name,
          messages: [
            ...result.warnings.map((w) => `Note: ${w}`),
            ...(result.weather ? [result.weather] : []),
          ],
        });
      } else {
        out.push({
          ...base,
          ok: false,
          messages: result.errors.length > 0 ? result.errors : ['This is not a GPX route.'],
        });
      }
    } catch (err) {
      out.push({
        ...base,
        ok: false,
        messages: [
          `The file could not be read (${err instanceof Error ? err.message : String(err)}).`,
        ],
      });
    }
  }
  return out;
}

// ───────────── built-in routes ─────────────

const KIND_LABEL: Readonly<Record<CatalogueKind, string>> = {
  climb: 'Climb',
  rolling: 'Rolling',
  flat: 'Flat',
  long: 'Long',
};

const SORTS = {
  suggested: 'Suggested',
  shortest: 'Shortest first',
  longest: 'Longest first',
  'most-climbing': 'Most climbing first',
  'least-climbing': 'Least climbing first',
} as const;
export type RouteSort = keyof typeof SORTS;

/** For searching: "Haleakala" finds "Haleakalā". */
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The built-in routes of one kind in the chosen order; "suggested" = real roads first, as the
 * catalogue lists them. `search`: words that must all be in the name or the region.
 */
export function arrangeRoutes(
  routes: readonly RouteEntry[],
  kind: CatalogueKind | 'all',
  sort: RouteSort,
  search = '',
): RouteEntry[] {
  const order: Record<RouteSort, (a: RouteEntry, b: RouteEntry) => number> = {
    suggested: (a, b) => Number(!a.region) - Number(!b.region),
    shortest: (a, b) => a.totalDistanceM - b.totalDistanceM,
    longest: (a, b) => b.totalDistanceM - a.totalDistanceM,
    'most-climbing': (a, b) => b.ascentM - a.ascentM,
    'least-climbing': (a, b) => a.ascentM - b.ascentM,
  };
  const words = plain(search).split(/\s+/).filter(Boolean);
  return routes
    .filter((r) => kind === 'all' || r.kinds?.includes(kind))
    .filter((r) => {
      const text = plain(`${r.name} ${r.region ?? ''}`);
      return words.every((w) => text.includes(w));
    })
    .sort(order[sort]);
}

function BuiltinRoutes({
  routes,
  ...rowProps
}: { routes: readonly RouteEntry[] } & Omit<Parameters<typeof RouteRow>[0], 'entry'>) {
  const [kind, setKind] = useState<CatalogueKind | 'all'>('all');
  const [sort, setSort] = useState<RouteSort>('suggested');
  const [search, setSearch] = useState('');
  const shown = useMemo(
    () => arrangeRoutes(routes, kind, sort, search),
    [routes, kind, sort, search],
  );
  const sortId = useId();
  return (
    <section aria-labelledby="rt-builtin-title" className="wo-section" data-testid="routes-builtin">
      <div className="section-head">
        <h2 id="rt-builtin-title" className="section-title">
          Built-in routes
        </h2>
        <span className="hint">Real roads, and a few made-up ones to try things out.</span>
      </div>
      {routes.length === 0 ? (
        <p className="card wo-empty-line">No built-in routes in this build.</p>
      ) : (
        <>
          <div className="rt-filter">
            <div className="seg" role="group" aria-label="Kind of route">
              {(['all', ...CATALOGUE_KINDS] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="seg-item"
                  aria-pressed={kind === k}
                  data-testid={`route-kind-${k}`}
                  onClick={() => setKind(k)}
                >
                  {k === 'all' ? 'All' : KIND_LABEL[k]}
                </button>
              ))}
            </div>
            <input
              type="text"
              className="rt-search"
              placeholder="Name or region"
              aria-label="Search the built-in routes by name or region"
              data-testid="route-search"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
            <label htmlFor={sortId} className="rt-sort">
              Sort by
              <select
                id={sortId}
                value={sort}
                data-testid="route-sort"
                onChange={(e) => setSort(e.currentTarget.value as RouteSort)}
              >
                {Object.entries(SORTS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {shown.length === 0 ? (
            <p className="card wo-empty-line" role="status" data-testid="routes-no-match">
              No built-in route matches.
            </p>
          ) : (
            <ul className="list card wo-list">
              {shown.map((e) => (
                <RouteRow key={e.id} entry={e} {...rowProps} />
              ))}
            </ul>
          )}
          <p className="hint rt-credit" data-testid="routes-attribution">
            {CATALOGUE_ATTRIBUTION}. Heights from public terrain tiles: EU-DEM (Copernicus, European
            Union), Digitales Geländemodell Österreich, U.S. Geological Survey (3DEP, SRTM,
            GMTED2010), NOAA (ETOPO1), © Kartverket (Norway).
          </p>
        </>
      )}
    </section>
  );
}

// ───────────── tab ─────────────

export interface RoutesTabProps {
  onGoToRide: () => void;
}

export function RoutesTab({ onGoToRide }: RoutesTabProps) {
  const app = useApp();
  const available = useAppState(hasRouteState);
  const routes = useAppState(routesOf);
  const sharedRoutes = useAppState(sharedRoutesOf);
  const locked = useAppState((s) => (s.live?.ride.state ?? 'idle') !== 'idle');
  const inGroup = useAppState((s) => s.group.phase === 'joined');
  const actions = useMemo(() => routeActions(app), [app]);
  const sharingApi = useMemo(() => routeSharing(app), [app]);
  const sharing = inGroup ? sharingApi : null;
  const lockNoteId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [results, setResults] = useState<ImportOutcome[]>([]);
  const key = useRef(0);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  // Off by default every time the library opens: loading surroundings is a choice per import.
  const [withScenery, setWithScenery] = useState<SceneryFeatures | null>(null);
  // The same for the weather of that day (and the day for files without times).
  const [withWeather, setWithWeather] = useState(false);
  const [weatherDay, setWeatherDay] = useState<WeatherDay>(EMPTY_WEATHER_DAY);

  if (!available || !actions) {
    return (
      <div className="page routes">
        <h2 className="page-title">Routes</h2>
        <div className="card empty" data-testid="routes-unavailable">
          <p className="empty-title">Routes are not available in this build</p>
          <p className="empty-text">Free rides and workouts work as usual.</p>
        </div>
      </div>
    );
  }

  const importFiles = async (files: readonly File[]): Promise<void> => {
    const out = await importRouteFiles(actions, files, () => ++key.current, {
      scenery: withScenery ?? false,
      weather: withWeather,
      ...(withWeather && weatherDay.date ? { weatherDay } : {}),
    });
    if (out.length > 0) setResults(out);
  };

  const hasFiles = (e: DragEvent): boolean => [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragEnter: (e: DragEvent<HTMLDivElement>) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void importFiles([...e.dataTransfer.files]);
    },
  };

  const builtin = routes.filter((r) => r.source === 'builtin');
  const mine = routes.filter((r) => r.source === 'imported');
  const rowProps = { locked, lockNoteId, actions, sharing, onGoToRide };

  return (
    <div className={`page routes workouts${dragging ? ' is-dragging' : ''}`} {...dropProps}>
      <div className="wo-head">
        <h2 className="page-title">Routes</h2>
        <div className="wo-import">
          <input
            ref={fileInput}
            type="file"
            accept=".gpx,application/gpx+xml"
            multiple
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="route-import"
            onChange={(e) => {
              const files = [...(e.currentTarget.files ?? [])];
              e.currentTarget.value = '';
              void importFiles(files);
            }}
          />
          <button
            type="button"
            className="btn"
            data-testid="route-import-button"
            title="GPX files; you can also drop them on this page"
            onClick={() => fileInput.current?.click()}
          >
            Import GPX…
          </button>
        </div>
        <SceneryImportOption value={withScenery} onChange={setWithScenery} />
        <WeatherImportOption
          checked={withWeather}
          onChange={setWithWeather}
          day={weatherDay}
          onDay={setWeatherDay}
        />
        <p className="wo-ftp" data-testid="routes-intro">
          Ride a real road: the gradient follows the route and the scene shows the bends and hills
          ahead. GPX files come from your own recorded rides (most bike computers and ride-logging
          apps can export them) or from route planners.
        </p>
      </div>

      {results.length > 0 && <ImportResults results={results} onClear={() => setResults([])} />}

      {locked && (
        <p className="banner banner-info" id={lockNoteId} data-testid="routes-locked">
          A ride is in progress. Finish it to choose a different route.
        </p>
      )}

      {sharing && (
        <section
          aria-labelledby="rt-shared-title"
          className="wo-section"
          data-testid="routes-shared"
        >
          <div className="section-head">
            <h2 id="rt-shared-title" className="section-title">
              Shared by the group
            </h2>
            <span className="hint">Ride the same road together.</span>
          </div>
          {sharedRoutes.length === 0 ? (
            <p className="card wo-empty-line">
              Nobody in the group is sharing a route. Open a route's details to share one.
            </p>
          ) : (
            <ul className="list card wo-list">
              {sharedRoutes.map((s) => (
                <SharedRouteRow
                  key={s.peerId}
                  shared={s}
                  locked={locked}
                  lockNoteId={lockNoteId}
                  actions={actions}
                  adopt={sharing.adopt}
                  onGoToRide={onGoToRide}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby="rt-mine-title" className="wo-section" data-testid="routes-mine">
        <div className="section-head">
          <h2 id="rt-mine-title" className="section-title">
            My routes
          </h2>
          <span className="hint">
            {mine.length > 0 ? `${mine.length} imported · ` : ''}Drop .gpx files anywhere on this
            page to import
          </span>
        </div>
        {mine.length === 0 ? (
          <div className="card empty wo-empty">
            <p className="empty-title">No imported routes yet</p>
            <p className="empty-text">
              Import a GPX file with a track or a route. Without elevation in the file the route is
              ridden flat; the bends still show.
            </p>
          </div>
        ) : (
          <ul className="list card wo-list">
            {mine.map((e) => (
              <RouteRow key={e.id} entry={e} {...rowProps} />
            ))}
          </ul>
        )}
      </section>

      <BuiltinRoutes routes={builtin} {...rowProps} />

      {dragging && (
        <div className="wo-drop" aria-hidden="true">
          <span>Drop GPX files to import</span>
        </div>
      )}
    </div>
  );
}
