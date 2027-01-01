/**
 * Scenery along routes in the Routes tab (docs/routes.md, "Surroundings from OpenStreetMap"):
 * the import option (off by default), the background import's status with pause and cancel, and
 * loading or removing the surroundings later. Loading is always the rider's explicit choice.
 */
import { useEffect, useMemo } from 'react';
import {
  DEFAULT_SCENERY_FEATURES,
  OSM_ATTRIBUTION,
  type SceneryFeatures,
  type ScenerySummary,
} from '@freilauf/routes';
import { isRealRoad } from '../../core/routeLibrary';
import type { SceneryJobStatus, SceneryStatus } from '../appStore';
import { useApp, useAppState } from './hooks';
import { type RouteEntry, sceneryActions, sceneryStatusOf } from './routesApi';

/** The one-line privacy note next to every "load" control. */
export const SCENERY_PRIVACY_NOTE =
  'The map server learns roughly where the route runs; nothing about you is sent.';

/** `value`: what to load, or null when the option is not ticked. */
export function SceneryImportOption({
  value,
  onChange,
}: {
  value: SceneryFeatures | null;
  onChange: (v: SceneryFeatures | null) => void;
}) {
  const part = (key: keyof SceneryFeatures, label: string) =>
    value && (
      <label className="check-row">
        <input
          type="checkbox"
          data-testid={`route-import-scenery-${key}`}
          checked={value[key]}
          onChange={(e) => onChange({ ...value, [key]: e.currentTarget.checked })}
        />{' '}
        {label}
      </label>
    );
  return (
    <div className="rt-scenery-option" data-testid="route-import-scenery-option">
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="route-import-scenery"
          checked={value !== null}
          onChange={(e) => onChange(e.currentTarget.checked ? DEFAULT_SCENERY_FEATURES : null)}
        />{' '}
        Load surroundings from OpenStreetMap
      </label>
      {value && (
        <div className="rt-scenery-parts">
          {part('junctions', 'Junctions and traffic lights')}
          {part('townSigns', 'Town signs')}
        </div>
      )}
      <p className="hint rt-scenery-note" data-testid="route-import-scenery-note">
        {value && 'Loads in the background, a section at a time; you can ride meanwhile. '}
        {SCENERY_PRIVACY_NOTE}
      </p>
    </div>
  );
}

const kb = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const km = (m: number): string => `${(m / 1000).toFixed(1)} km`;

/** "132 buildings · 14 junctions · woods 2.5 km · Kleinmoos, Auhof · 60 KB" */
export function scenerySummaryText(stored: {
  bytes: number;
  summary: ScenerySummary | null;
}): string {
  const s = stored.summary;
  if (!s) return `Stored (${kb(stored.bytes)}).`;
  const count = (n: number, one: string): string => (n === 1 ? `1 ${one}` : `${n} ${one}s`);
  const parts = [count(s.buildings, 'building')];
  if (s.junctions) parts.push(count(s.junctions, 'junction'));
  if (s.signals > 0) parts.push(count(s.signals, 'traffic light'));
  if (s.forestM > 0) parts.push(`woods ${km(s.forestM)}`);
  if (s.waterM > 0) parts.push(`water ${km(s.waterM)}`);
  if (s.trees > 0) parts.push(count(s.trees, 'tree'));
  if (s.sights.length > 0) parts.push(count(s.sights.length, 'sight'));
  if (s.places.length > 0) parts.push(s.places.slice(0, 4).join(', '));
  parts.push(kb(stored.bytes));
  return parts.join(' · ');
}

/** "Surroundings: 7 of 12 sections · waiting for the map server" */
export function sceneryJobText(job: SceneryJobStatus): string {
  const at = job.total > 0 ? `${job.done} of ${job.total} sections` : null;
  const note = {
    queued: 'waiting for the import before it',
    loading: at ? null : 'starting…',
    waiting: 'waiting for the map server',
    held: 'resting during the ride',
    paused: 'paused',
    failed: 'stopped',
  }[job.phase];
  return `Surroundings: ${[at, note].filter(Boolean).join(' · ')}`;
}

/** More about it, for the route's details: why it waits, when it goes on, who is asked. */
function jobDetail(job: SceneryJobStatus): string {
  if (job.phase === 'failed') return `${job.reason ?? ''} What was loaded is kept.`.trim();
  if (job.phase === 'waiting') {
    const at =
      job.retryAt === null
        ? ''
        : ` around ${new Date(job.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    return (
      `The map server is busy or out of reach${job.reason ? ` (${job.reason.replace(/\.$/, '')})` : ''}. ` +
      `Freilauf asks again${at} and keeps trying; there is nothing you need to do.`
    );
  }
  if (job.phase === 'paused') return 'The sections loaded so far are kept.';
  return (
    'Loading in the background; the sections that are there can be ridden already.' +
    (job.server ? ` The first map server is busy: asking ${job.server}.` : '')
  );
}

function JobStatus({
  entry,
  job,
  detailed = false,
}: {
  entry: RouteEntry;
  job: SceneryJobStatus;
  detailed?: boolean;
}) {
  const app = useApp();
  const actions = useMemo(() => sceneryActions(app), [app]);
  const id = detailed ? 'route-scenery-details' : 'route-scenery';
  const stopped = job.phase === 'paused' || job.phase === 'failed';
  return (
    <div
      className={`wo-meta rt-scenery-badge${job.phase === 'failed' ? ' callout-warn' : ''}`}
      data-testid={`${id}-progress`}
      data-phase={job.phase}
    >
      <span role="status">{sceneryJobText(job)}</span>
      {job.total > 0 && (
        <progress
          className="rt-scenery-progress"
          max={job.total}
          value={job.done}
          aria-label="Sections of the surroundings loaded"
        />
      )}
      <button
        type="button"
        className="btn btn-small btn-quiet"
        data-testid={`${id}-${stopped ? 'resume' : 'pause'}`}
        onClick={() => (stopped ? actions.resume(entry.id) : actions.pause(entry.id))}
      >
        {stopped ? (job.phase === 'failed' ? 'Try again' : 'Resume') : 'Pause'}
      </button>
      <button
        type="button"
        className="btn btn-small btn-quiet"
        data-testid={`${id}-cancel`}
        onClick={() => actions.cancel(entry.id)}
      >
        Cancel
      </button>
    </div>
  );
}

const isPartial = (s: SceneryStatus): boolean => (s.stored?.summary?.missingM ?? 0) > 0;

/** A short line under the route's summary while loading or once stored. */
export function SceneryBadge({ entry }: { entry: RouteEntry }) {
  const status = useAppState((s) => sceneryStatusOf(s, entry.id));
  if (status.job) return <JobStatus entry={entry} job={status.job} />;
  if (!status.stored) return null;
  return (
    <p className="wo-meta rt-scenery-badge" data-testid="route-scenery-badge">
      <span className="tag tag-accent">
        {isPartial(status) ? 'With part of the surroundings' : 'With surroundings'}
      </span>
    </p>
  );
}

/** In a route's details: status, load / load the rest / remove. Not for made-up routes. */
export function SceneryDetails({ entry, riding }: { entry: RouteEntry; riding: boolean }) {
  const app = useApp();
  const status = useAppState((s) => sceneryStatusOf(s, entry.id));
  const actions = useMemo(() => sceneryActions(app), [app]);
  const { stored, job } = status;
  const needsSummary = stored !== null && stored.summary === null;
  useEffect(() => {
    if (needsSummary) actions.summarize(entry.id);
  }, [needsSummary, actions, entry.id]);
  if (!isRealRoad(entry)) return null;
  const summary = stored?.summary ?? null;
  const partial = isPartial(status);
  const addDetails = !job && !partial && (summary?.detailsMissing.length ?? 0) > 0;
  const oldLights = !job && !partial && summary?.oldLights === true;
  const noWays = !job && !partial && !oldLights && summary?.noWays === true;
  const state = job ? job.phase : !stored ? 'none' : partial ? 'partial' : 'ready';
  return (
    <div className="rt-scenery" data-testid="route-scenery" data-state={state}>
      <h4 className="rt-scenery-title">Surroundings</h4>
      {job && (
        <>
          <JobStatus entry={entry} job={job} detailed />
          <p className="hint" data-testid="route-scenery-detail">
            {jobDetail(job)}
          </p>
        </>
      )}
      {!stored && !job && (
        <>
          <p className="hint">
            Draw the buildings, woods, fields and water, junctions and town signs, trees and sights
            along this road in the ride scene. Loaded once in the background, then kept on this
            device. {SCENERY_PRIVACY_NOTE}
          </p>
          <div className="button-row">
            <button
              type="button"
              className="btn btn-small"
              data-testid="route-scenery-load"
              onClick={() => actions.load(entry.id)}
            >
              Load surroundings
            </button>
          </div>
        </>
      )}
      {stored && (
        <>
          <p data-testid="route-scenery-summary">{scenerySummaryText(stored)}</p>
          {summary && partial && (
            <p data-testid="route-scenery-coverage">
              There for {km(summary.totalM - summary.missingM)} of {km(summary.totalM)}; elsewhere
              the road has its usual trees.
            </p>
          )}
          {summary && summary.junctions === null && !job && (
            <p className="hint" data-testid="route-scenery-upgrade">
              Loaded without junctions and traffic lights: “Load again” adds them.
            </p>
          )}
          {oldLights && (
            <p className="hint" data-testid="route-scenery-lights-upgrade">
              Loaded by an older version, which kept too many traffic lights and drew side roads
              straight. Some of the lights are left out already; “Update junctions” loads the
              junctions and houses again and places them as they are now.
            </p>
          )}
          {noWays && (
            <p className="hint" data-testid="route-scenery-ways-upgrade">
              Loaded before the roads under the route were kept. They tell where it turns round on
              the same road: “Update junctions” loads the junctions and houses again, with them.
            </p>
          )}
          {addDetails && (
            <p className="hint" data-testid="route-scenery-details-upgrade">
              Loaded without single trees, sights, street furniture and the kind of road (which the
              traffic needs): “Add details” loads only those.
            </p>
          )}
          <p className="hint" data-testid="route-scenery-attribution">
            Map data {OSM_ATTRIBUTION}
            {summary?.truncated ? ' · very dense: the buildings nearest the road are kept' : ''}
          </p>
          <div className="button-row">
            {(oldLights || noWays) && (
              <button
                type="button"
                className="btn btn-small"
                data-testid="route-scenery-update"
                onClick={() => actions.update(entry.id)}
              >
                Update junctions
              </button>
            )}
            {addDetails && (
              <button
                type="button"
                className="btn btn-small"
                data-testid="route-scenery-add-details"
                onClick={() => actions.loadDetails(entry.id)}
              >
                Add details
              </button>
            )}
            {!job && (
              <button
                type="button"
                className={`btn btn-small${partial ? '' : ' btn-quiet'}`}
                data-testid="route-scenery-reload"
                onClick={() => actions.load(entry.id)}
              >
                {partial ? 'Load the rest' : 'Load again'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-small btn-danger"
              data-testid="route-scenery-remove"
              disabled={riding}
              onClick={() => actions.remove(entry.id)}
            >
              Remove surroundings
            </button>
          </div>
        </>
      )}
    </div>
  );
}
