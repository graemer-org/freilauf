import { useMemo, useState } from 'react';
import type { WrapPeriod } from '../../../core/wrap/period';
import { parsePeriodKey } from '../../../core/wrap/period';
import type { App } from '../../appStore';
import { WrapService } from '../../wrapService';
import { useApp, useAppState } from '../hooks';
import './wrap.css';

/** What opens a Wrap: a period, from real rides or the demo history. */
export interface WrapRequest {
  period: WrapPeriod;
  demo: boolean;
}

/** The app's Wrap service; null for stand-ins without one (renderings in tests). */
function wrapOf(app: App): WrapService | null {
  const w = (app as { wrap?: unknown }).wrap;
  return w instanceof WrapService ? w : null;
}

/** Activity → "Freilauf Wrap": pick a period and open the story. */
export function WrapLauncher({ onOpen }: { onOpen: (req: WrapRequest) => void }) {
  const wrap = wrapOf(useApp());
  const rides = useAppState((s) => s.rides);
  const simMode = useAppState((s) => s.simMode);
  const [demo, setDemo] = useState(false);
  const options = useMemo(
    () => (!wrap ? { years: [], months: [] } : demo ? wrap.demoPeriods() : wrap.periods(rides)),
    [wrap, rides, demo],
  );
  const first = options.years.find((o) => o.rides > 0) ?? options.years[0];
  const [key, setKey] = useState<string | null>(null);
  const chosen = [...options.years, ...options.months].find((o) => o.key === key) ?? first;
  const hasRides = demo || rides.some((r) => r.finished);
  if (!wrap) return null;
  return (
    <section
      className="card wrap-launch"
      aria-labelledby="wrap-launch-title"
      data-testid="wrap-launch"
    >
      <div className="wrap-launch-text">
        <h2 id="wrap-launch-title" className="wrap-launch-title">
          Freilauf Wrap
        </h2>
        <p className="hint">
          Your rides as a story: totals, records, streaks and your rider type. Made on this computer
          from your saved rides — nothing is uploaded.
        </p>
      </div>
      <div className="wrap-launch-controls">
        <label className="wrap-launch-field">
          <span className="visually-hidden">Period</span>
          <select
            className="select"
            data-testid="wrap-period"
            value={chosen?.key ?? ''}
            onChange={(e) => setKey(e.currentTarget.value)}
          >
            <optgroup label="Years">
              {options.years.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                  {o.rides > 0 ? ` · ${o.rides} ride${o.rides === 1 ? '' : 's'}` : ' · no rides'}
                </option>
              ))}
            </optgroup>
            {options.months.length > 0 && (
              <optgroup label="Months">
                {options.months.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label} · {o.rides} ride{o.rides === 1 ? '' : 's'}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="wrap-open"
          disabled={!chosen || !hasRides}
          onClick={() => {
            const period = chosen ? parsePeriodKey(chosen.key) : null;
            if (period) onOpen({ period, demo });
          }}
        >
          Open Wrap
        </button>
        {simMode && (
          <label
            className="check-row wrap-launch-demo"
            title="Simulation mode: a generated history, never saved"
          >
            <input
              type="checkbox"
              data-testid="wrap-demo"
              checked={demo}
              onChange={(e) => {
                setDemo(e.currentTarget.checked);
                setKey(null);
              }}
            />
            Demo history
          </label>
        )}
      </div>
      {!hasRides && (
        <p className="hint" data-testid="wrap-no-rides">
          Finish a ride and your Wrap starts to fill.
        </p>
      )}
    </section>
  );
}

/**
 * Start screen, 1 December – 31 January: "Your 2026 Wrap is ready", until dismissed for the
 * season. In simulation mode without rides that year it offers the demo history (marked so).
 */
export function WrapSeasonCard({ onOpen }: { onOpen: (req: WrapRequest) => void }) {
  const wrap = wrapOf(useApp());
  const rides = useAppState((s) => s.rides);
  const simMode = useAppState((s) => s.simMode);
  const [hidden, setHidden] = useState(false);
  const real = useMemo(() => wrap?.seasonCard(rides) ?? null, [wrap, rides]);
  const demo = useMemo(
    () => (real || !simMode ? null : (wrap?.seasonCard(rides, true) ?? null)),
    [wrap, real, rides, simMode],
  );
  const card = real ?? demo;
  if (!wrap || !card || hidden) return null;
  return (
    <section
      className="card wrap-season"
      aria-labelledby="wrap-season-title"
      data-testid="wrap-season"
    >
      <svg className="wrap-season-art" viewBox="0 0 120 80" aria-hidden="true">
        <path d="M-4 70 C 30 66, 34 36, 62 34 S 104 14, 126 6" />
        <path className="wrap-road-mark" d="M-4 70 C 30 66, 34 36, 62 34 S 104 14, 126 6" />
      </svg>
      <div className="wrap-season-text">
        <p className="wrap-season-kicker">Freilauf Wrap{demo ? ' · Demo' : ''}</p>
        <h2 id="wrap-season-title" className="wrap-season-title">
          {card.title}
        </h2>
        <p className="hint">Your year on the bike, as a story — made right here from your rides.</p>
      </div>
      <div className="button-row">
        <button
          type="button"
          className="btn btn-primary"
          data-testid="wrap-season-open"
          onClick={() => onOpen({ period: { kind: 'year', year: card.year }, demo: demo !== null })}
        >
          Open my Wrap
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          data-testid="wrap-season-dismiss"
          onClick={() => {
            wrap.dismissSeason(card.year);
            setHidden(true);
          }}
        >
          Not now
        </button>
      </div>
    </section>
  );
}
