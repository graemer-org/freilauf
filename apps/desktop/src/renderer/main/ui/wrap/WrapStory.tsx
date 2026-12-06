import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import type { WrapCard, WrapChart } from '../../../core/wrap/cards';
import { buildCards, posterFacts, shareText } from '../../../core/wrap/cards';
import { WrapCancelled } from '../../../core/wrap/loader';
import './wrap.css';
import type { WrapPeriod } from '../../../core/wrap/period';
import { periodKey } from '../../../core/wrap/period';
import type { WrapStats } from '../../../core/wrap/stats';
import { useApp, useAppState } from '../hooks';
import type { ImageFormat } from './wrapDraw';
import { cardPng, drawBadge, drawChart, imageFileName, readWrapPalette } from './wrapDraw';
import {
  COUNT_UP_MS,
  countUpValue,
  formatBig,
  initialNav,
  keyAction,
  navReducer,
  segmentFill,
  tapAction,
} from './wrapNav';

function useMedia(query: string): boolean {
  const get = (): boolean => {
    try {
      return globalThis.matchMedia?.(query).matches ?? false;
    } catch {
      return false;
    }
  };
  const [on, setOn] = useState(get);
  useEffect(() => {
    const mq = globalThis.matchMedia?.(query);
    if (!mq) return;
    const fn = (): void => setOn(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [query]);
  return on;
}

/** The big number, counting up when the card appears (at once with reduced motion). */
function CountUp({
  value,
  decimals,
  reduced,
}: {
  value: number;
  decimals: number;
  reduced: boolean;
}) {
  const [shown, setShown] = useState(() => (reduced ? value : 0));
  useEffect(() => {
    if (reduced) {
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (): void => {
      const t = performance.now() - t0;
      setShown(countUpValue(value, t, false));
      if (t < COUNT_UP_MS) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);
  return <>{formatBig(decimals === 0 ? Math.round(shown) : shown, decimals)}</>;
}

/** A card's chart, drawn on a canvas with the same code as the saved image. */
function ChartCanvas({
  chart,
  accent,
  label,
  dark,
  draw,
}: {
  chart: WrapChart | null;
  accent: WrapCard['accent'];
  label: string;
  dark: boolean;
  draw?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const paint = (): void => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w <= 0 || h <= 0) return;
      const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (draw) draw(ctx, w, h);
      else if (chart) {
        const p = readWrapPalette(accent, canvas);
        const square = chart.kind === 'badge' || chart.kind === 'clock' || chart.kind === 'laps';
        const s = Math.min(w, h);
        drawChart(
          ctx,
          chart,
          square ? { x: (w - s) / 2, y: 0, w: s, h: s } : { x: 0, y: 0, w, h },
          p,
        );
      }
    };
    paint();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(paint) : null;
    ro?.observe(canvas);
    return () => ro?.disconnect();
  }, [chart, accent, dark, draw]);
  return <canvas ref={ref} className="wrap-chart" role="img" aria-label={label} />;
}

function chartLabel(card: WrapCard): string {
  const c = card.chart;
  if (!c) return '';
  switch (c.kind) {
    case 'bars':
      return `Bar chart: ${c.labels.map((l, i) => `${l} ${c.values[i]}`).join(', ')}`;
    case 'clock':
      return 'Rides by the hour they started';
    case 'mountain':
      return `Your climbing against ${c.reference}`;
    case 'journey':
      return `Your distance against ${c.reference}`;
    case 'zones':
      return 'Time in power zones 1 to 7';
    case 'power':
      return `Best power: ${c.values.map((v) => `${v.label} ${v.w} W`).join(', ')}`;
    case 'versus':
      return `${c.left.label} ${c.left.value}, ${c.right.label} ${c.right.value}`;
    default:
      return card.title;
  }
}

function CardView({
  card,
  stats,
  reduced,
  dark,
}: {
  card: WrapCard;
  stats: WrapStats;
  reduced: boolean;
  dark: boolean;
}) {
  if (card.id === 'poster') {
    const facts = posterFacts(stats);
    return (
      <>
        <p className="wrap-kicker">{card.kicker}</p>
        <h2 className="wrap-title wrap-poster-title">{card.title}</h2>
        <dl className="wrap-facts" data-testid="wrap-poster-facts">
          {facts.map((f) => (
            <div key={f.label} className="wrap-fact">
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
        {stats.persona && (
          <div className="wrap-poster-type">
            <ChartCanvas
              chart={null}
              accent={card.accent}
              label={stats.persona.name}
              dark={dark}
              draw={(ctx, w, h) => {
                const p = readWrapPalette(card.accent);
                const s = Math.min(w, h);
                drawBadge(ctx, stats.persona!.id, { x: 0, y: 0, w: s, h: s }, p);
              }}
            />
            <div>
              <p className="wrap-fact-label">Rider type</p>
              <p className="wrap-poster-persona">{stats.persona.name}</p>
            </div>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <p className="wrap-kicker">{card.kicker}</p>
      <h2 className="wrap-title">{card.title}</h2>
      {card.big && (
        <p
          className="wrap-big"
          aria-label={`${formatBig(card.big.value, card.big.decimals)} ${card.big.unit}`}
        >
          <span className="wrap-big-num" aria-hidden="true">
            <CountUp value={card.big.value} decimals={card.big.decimals} reduced={reduced} />
          </span>{' '}
          <span className="wrap-big-unit" aria-hidden="true">
            {card.big.unit}
          </span>
        </p>
      )}
      {card.lines.length > 0 && (
        <ul className="wrap-lines">
          {card.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {card.chart && (
        <div className={`wrap-chart-box wrap-chart-${card.chart.kind}`}>
          <ChartCanvas
            chart={card.chart}
            accent={card.accent}
            label={chartLabel(card)}
            dark={dark}
          />
        </div>
      )}
    </>
  );
}

function Story({ stats, demo, onClose }: { stats: WrapStats; demo: boolean; onClose: () => void }) {
  const app = useApp();
  const riderName = useAppState((s) => s.settings?.rider.name ?? '');
  const [showName, setShowName] = useState(() => app.wrap.memory().showName);
  const cards = useMemo(
    () => buildCards(stats, { name: showName ? riderName : null }),
    [stats, showName, riderName],
  );
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const dark = useMedia('(prefers-color-scheme: dark)');
  const [nav, dispatch] = useReducer(navReducer, cards.length, (n) => initialNav(n, !reduced));
  const [format, setFormat] = useState<ImageFormat>('portrait');
  const [busy, setBusy] = useState<'save' | 'copy' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const card = cards[Math.min(nav.index, cards.length - 1)]!;

  // Autoplay: time runs while the window is visible and the story is not paused.
  useEffect(() => {
    if (nav.paused) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number): void => {
      const dt = now - last;
      last = now;
      if (document.visibilityState !== 'hidden') dispatch({ type: 'tick', ms: Math.min(dt, 250) });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [nav.paused]);

  // Keys go to the story first (capture), so nothing behind it reacts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'SELECT' || t.tagName === 'INPUT') && e.key !== 'Escape') return;
      if (t && t.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      const a = keyAction(e.key);
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      if (a === 'close') onClose();
      else dispatch(a);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const onTap = (e: MouseEvent<HTMLDivElement>): void => {
    const box = e.currentTarget.getBoundingClientRect();
    dispatch(tapAction(box.width > 0 ? (e.clientX - box.left) / box.width : 1));
  };

  const name = showName && riderName.trim() ? riderName.trim() : null;

  const saveImage = async (): Promise<void> => {
    dispatch({ type: 'pause' });
    setBusy('save');
    setNote(null);
    try {
      const bytes = await cardPng(card, stats, {
        format,
        palette: readWrapPalette(card.accent),
        label: stats.label,
        demo,
      });
      const where = await app.wrap.saveImage(
        imageFileName(periodKey(stats.period), card.id, format),
        bytes,
      );
      if (where) setNote(`Saved: ${where}`);
    } catch (err) {
      setNote(`Could not save the image: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const copyText = async (): Promise<void> => {
    dispatch({ type: 'pause' });
    setBusy('copy');
    const text = shareText(stats, name);
    try {
      await navigator.clipboard.writeText(text);
      setNote('Copied to the clipboard.');
    } catch {
      setNote(text);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="wrap-top">
        <ol className="wrap-progress" aria-label="Cards">
          {cards.map((c, i) => (
            <li key={`${c.id}-${i}`}>
              <button
                type="button"
                className="wrap-segment"
                data-testid="wrap-segment"
                aria-label={`Card ${i + 1} of ${cards.length}`}
                aria-current={i === nav.index ? 'step' : undefined}
                onClick={() => dispatch({ type: 'goto', index: i })}
              >
                <span style={{ transform: `scaleX(${segmentFill(nav, i)})` }} />
              </button>
            </li>
          ))}
        </ol>
        <div className="wrap-toolbar">
          <span className="wrap-brand">
            Freilauf Wrap · {stats.label}
            {demo && (
              <span className="tag wrap-demo-tag" data-testid="wrap-demo-badge">
                Demo
              </span>
            )}
          </span>
          <span className="button-row">
            <button
              type="button"
              className="btn btn-quiet btn-small"
              data-testid="wrap-pause"
              aria-pressed={nav.paused}
              onClick={() => dispatch({ type: 'togglePause' })}
            >
              {nav.paused ? 'Play' : 'Pause'}
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-small"
              data-testid="wrap-close"
              aria-label="Close Freilauf Wrap"
              onClick={onClose}
            >
              Close
            </button>
          </span>
        </div>
      </div>
      <div className="wrap-stage" onClick={onTap} data-testid="wrap-stage">
        <article
          key={`${card.id}-${nav.index}`}
          className={`wrap-card wrap-card-${card.id}`}
          data-testid="wrap-card"
          data-card={card.id}
          aria-live="polite"
          aria-roledescription="card"
          aria-label={`${nav.index + 1} of ${cards.length}: ${card.kicker}`}
          style={{ '--wrap-accent': `var(--${card.accent})` } as CSSProperties}
        >
          <svg
            className="wrap-road"
            viewBox="0 0 100 160"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M105 10 C 55 16, 95 66, 45 80 S 25 138, -5 154" />
            <path className="wrap-road-mark" d="M105 10 C 55 16, 95 66, 45 80 S 25 138, -5 154" />
          </svg>
          <div className="wrap-card-body">
            <CardView card={card} stats={stats} reduced={reduced} dark={dark} />
          </div>
          <span className="wrap-tap wrap-tap-prev" aria-hidden="true">
            ‹
          </span>
          <span className="wrap-tap wrap-tap-next" aria-hidden="true">
            ›
          </span>
        </article>
      </div>
      <div className="wrap-share" data-testid="wrap-share">
        <label className="wrap-share-field">
          <span>Image</span>
          <select
            className="select"
            data-testid="wrap-format"
            value={format}
            onChange={(e) => setFormat(e.currentTarget.value as ImageFormat)}
          >
            <option value="portrait">Portrait 1080 × 1920</option>
            <option value="square">Square 1080 × 1080</option>
          </select>
        </label>
        <button
          type="button"
          className="btn btn-small btn-primary"
          data-testid="wrap-save-image"
          disabled={busy !== null}
          onClick={() => void saveImage()}
        >
          {busy === 'save'
            ? 'Saving…'
            : card.id === 'poster'
              ? 'Save poster as image'
              : 'Save as image'}
        </button>
        <button
          type="button"
          className="btn btn-small"
          data-testid="wrap-copy-text"
          disabled={busy !== null}
          onClick={() => void copyText()}
        >
          Copy text
        </button>
        <label className="check-row wrap-share-name">
          <input
            type="checkbox"
            data-testid="wrap-show-name"
            checked={showName}
            disabled={!riderName.trim()}
            onChange={(e) => {
              setShowName(e.currentTarget.checked);
              app.wrap.setShowName(e.currentTarget.checked);
            }}
          />
          Show my name
        </label>
        {note && (
          <p className="wrap-note" role="status" data-testid="wrap-note">
            {note}
          </p>
        )}
      </div>
    </>
  );
}

/** The full-screen story of a period's Wrap; loads (with progress) and then plays. */
export function WrapStory({
  period,
  demo,
  onClose,
}: {
  period: WrapPeriod;
  demo: boolean;
  onClose: () => void;
}) {
  const app = useApp();
  const [state, setState] = useState<
    | { phase: 'loading'; done: number; total: number }
    | { phase: 'ready'; stats: WrapStats }
    | { phase: 'error'; message: string }
  >({ phase: 'loading', done: 0, total: 0 });
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ phase: 'loading', done: 0, total: 0 });
    app.wrap
      .compute(period, {
        demo,
        signal: ctrl.signal,
        onProgress: (done, total) => setState({ phase: 'loading', done, total }),
      })
      .then(
        (stats) => {
          if (!ctrl.signal.aborted) setState({ phase: 'ready', stats });
        },
        (err: unknown) => {
          if (err instanceof WrapCancelled || ctrl.signal.aborted) return;
          setState({ phase: 'error', message: err instanceof Error ? err.message : String(err) });
        },
      );
    return () => ctrl.abort();
  }, [app, period, demo]);

  // Focus moves into the story and back where it was when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    return () => before?.focus?.();
  }, []);

  // While loading, Escape still closes.
  useEffect(() => {
    if (state.phase === 'ready') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state.phase, onClose]);

  return (
    <div
      ref={rootRef}
      className="wrap-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Freilauf Wrap"
      tabIndex={-1}
      data-testid="wrap-story"
    >
      {state.phase === 'ready' ? (
        <Story stats={state.stats} demo={demo} onClose={onClose} />
      ) : (
        <div className="wrap-loading" role="status" data-testid="wrap-loading">
          {state.phase === 'loading' ? (
            <>
              <span className="spinner" aria-hidden="true" />
              <p>
                {state.total > 0
                  ? `Reading your rides… ${state.done} of ${state.total}`
                  : 'Putting your Wrap together…'}
              </p>
              {state.total > 0 && (
                <progress max={state.total} value={state.done} className="wrap-loading-bar" />
              )}
            </>
          ) : (
            <p>Your Wrap could not be made: {state.message}</p>
          )}
          <button type="button" className="btn btn-small" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
