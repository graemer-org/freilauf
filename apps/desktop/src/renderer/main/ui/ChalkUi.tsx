/**
 * Chalk messages on the road (docs/companion.md "Chalk messages on the road", ADR 0014): the
 * pill when riding over one, writing one at a point of a route, and "Messages on this route"
 * with pin, hide, delete and "hide everything from this person". Text from friends only ever goes
 * into text nodes.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CHALK_STYLES, CHALK_TEXT_MAX, sanitizeChalkText, type ChalkStyle } from '@freilauf/p2p';
import { useCompanion } from './CheerUi';
import { useApp } from './hooks';
import { formatRouteKm } from './routeView';

const STYLE_LABEL: Record<ChalkStyle, string> = {
  white: 'White',
  yellow: 'Yellow',
  pink: 'Pink',
  blue: 'Blue',
  green: 'Green',
};

/** Ride view: "✎ Anna: Auf geht’s!" for a few seconds after riding over a message. */
export function ChalkPassingPill() {
  const pill = useCompanion((c) => c.chalk?.pill ?? null);
  if (!pill) return null;
  return (
    <div
      key={pill.id}
      className="chalk-pill"
      data-testid="chalk-pill"
      role="status"
      aria-live="polite"
    >
      <span className="chalk-pill-mark" aria-hidden="true">
        ✎
      </span>
      <span className="chalk-pill-text">
        <strong>{pill.from}</strong>
        {`: ${pill.text}`}
        {pill.more > 0 && <span className="chalk-pill-more">{` +${pill.more} more`}</span>}
      </span>
    </div>
  );
}

/** "Write on the road here": a small dialog for the text and its colour. */
export function ChalkComposer({
  routeId,
  routeName,
  atM,
  onClose,
}: {
  routeId: string;
  routeName: string;
  atM: number;
  onClose: () => void;
}) {
  const app = useApp();
  const canWrite = useCompanion((c) => c.chalk?.canWrite ?? false);
  const [text, setText] = useState('');
  const [style, setStyle] = useState<ChalkStyle>('white');
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const clean = sanitizeChalkText(text);
  const left = CHALK_TEXT_MAX - [...clean].length;
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const submit = (): void => {
    const result = app.writeChalk({ routeId, atM, text, style });
    if (!result.ok) {
      setError(result.message);
      return;
    }
    app.notify('info', 'Written on the road — your circle sees it when they ride here.');
    onClose();
  };
  return createPortal(
    <div className="chalk-backdrop" onClick={onClose}>
      <form
        className="chalk-compose card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="chalk-compose"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="section-title" id={titleId}>
          Write on the road
        </h2>
        <p className="hint" data-testid="chalk-compose-where">
          {`${routeName} · ${formatRouteKm(atM)} — your friends in the circle see it on the road when they ride past.`}
        </p>
        {!canWrite && (
          <p className="callout-warn" data-testid="chalk-no-circle">
            Messages go to your friends’ circle. Create or join one on the start screen first.
          </p>
        )}
        <label className="chalk-field">
          <span className="chalk-label">Message</span>
          <input
            ref={inputRef}
            type="text"
            className="chalk-input"
            data-testid="chalk-text"
            value={text}
            maxLength={CHALK_TEXT_MAX * 2}
            placeholder="Auf geht’s!"
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
          <span className={`hint chalk-count${left < 0 ? ' is-over' : ''}`} aria-live="polite">
            {left >= 0 ? `${left} characters left` : `${-left} too many — it will be cut`}
          </span>
        </label>
        <fieldset className="chalk-styles">
          <legend className="chalk-label">Chalk</legend>
          {CHALK_STYLES.map((s) => (
            <label key={s} className={`chalk-swatch chalk-${s}`} title={STYLE_LABEL[s]}>
              <input
                type="radio"
                name="chalk-style"
                value={s}
                checked={style === s}
                data-testid={`chalk-style-${s}`}
                onChange={() => setStyle(s)}
              />
              <span className="visually-hidden">{STYLE_LABEL[s]}</span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p className="callout-warn" role="alert" data-testid="chalk-error">
            {error}
          </p>
        )}
        <div className="button-row">
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="chalk-write"
            disabled={!canWrite || clean === ''}
          >
            Write
          </button>
          <button type="button" className="btn" data-testid="chalk-cancel" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** "Messages on this route": what friends (and you) wrote, with pin, hide, delete and block. */
export function ChalkList({ routeId }: { routeId: string }) {
  const app = useApp();
  const revision = useCompanion((c) => c.chalk?.revision ?? 0);
  const shown = useCompanion((c) => c.chalk?.shown ?? true);
  const rows = useMemo(
    () => app.chalkRows?.(routeId) ?? [],
    // The rows change with the stored messages (revision).
    [app, routeId, revision],
  );
  const blocked = useMemo(() => app.blockedChalkAuthors?.() ?? [], [app, revision]);
  const [confirmBlock, setConfirmBlock] = useState<string | null>(null);
  if (rows.length === 0 && blocked.length === 0) {
    return (
      <p className="hint chalk-empty" data-testid="chalk-list-empty">
        No messages on this route yet. Click the profile and choose “Write on the road here”.
      </p>
    );
  }
  return (
    <section className="chalk-list" data-testid="chalk-list" aria-label="Messages on this route">
      <h3 className="section-title">Messages on this route</h3>
      {!shown && (
        <p className="hint" data-testid="chalk-list-off">
          Chalk messages are switched off on the road (start screen → Meeting point).
        </p>
      )}
      <ul className="list">
        {rows.map((r) => (
          <li
            key={r.id}
            className={`chalk-row${r.hidden ? ' is-hidden' : ''}`}
            data-testid="chalk-row"
            data-id={r.id}
            data-hidden={r.hidden || undefined}
            data-pinned={r.pinned || undefined}
          >
            <span className={`chalk-dot chalk-${r.style}`} aria-hidden="true" />
            <span className="chalk-row-main">
              <span className="chalk-row-text" data-testid="chalk-row-text">
                {r.text}
              </span>
              <span className="hint">
                {`${r.own ? 'You' : r.author} · ${r.where}${r.hidden ? ' · hidden' : ''}`}
              </span>
              <span className="hint" data-testid="chalk-row-state">
                {[r.delivery, r.expiry].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="button-row chalk-row-actions">
              <button
                type="button"
                className="btn btn-small btn-quiet"
                data-testid="chalk-pin"
                aria-pressed={r.pinned}
                onClick={() => app.pinChalk(r.id, !r.pinned)}
              >
                {r.pinned ? 'Unpin' : 'Pin'}
              </button>
              <button
                type="button"
                className="btn btn-small btn-quiet"
                data-testid="chalk-hide"
                onClick={() => app.hideChalk(r.id, !r.hidden)}
              >
                {r.hidden ? 'Show' : 'Hide'}
              </button>
              <button
                type="button"
                className="btn btn-small btn-quiet"
                data-testid="chalk-delete"
                onClick={() => app.deleteChalk(r.id)}
              >
                Delete
              </button>
              {!r.own &&
                (confirmBlock === r.id ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-small btn-danger-solid"
                      data-testid="chalk-block-confirm"
                      onClick={() => {
                        setConfirmBlock(null);
                        app.hideChalkAuthor(r.circle, r.authorId, r.author);
                      }}
                    >
                      {`Hide all from ${r.author}`}
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => setConfirmBlock(null)}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-small btn-quiet"
                    data-testid="chalk-block"
                    onClick={() => setConfirmBlock(r.id)}
                  >
                    {`Hide everything from ${r.author}`}
                  </button>
                ))}
            </span>
          </li>
        ))}
      </ul>
      {blocked.length > 0 && (
        <p className="hint chalk-blocked" data-testid="chalk-blocked">
          {'Hidden: '}
          {blocked.map((b, i) => (
            <span key={`${b.circle}:${b.authorId}`}>
              {i > 0 ? ', ' : ''}
              {b.name}{' '}
              <button
                type="button"
                className="link"
                data-testid="chalk-unblock"
                onClick={() => app.showChalkAuthor(b.circle, b.authorId)}
              >
                show again
              </button>
            </span>
          ))}
        </p>
      )}
      <p className="hint">
        Deleting removes a message on this computer only. Messages expire after 90 days unless you
        pin them.
      </p>
    </section>
  );
}
