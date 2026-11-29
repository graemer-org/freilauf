import { useState } from 'react';
import type { CheerKind } from '@freilauf/p2p';
import { BOARD_PSEUDONYM_MAX } from '@freilauf/p2p/board';
import { cleanPseudonymInput, pseudonymProblem, ridingNowText } from '../../core/board';
import type { BoardView } from '../appStore';
import { CheerButtons } from './CheerUi';
import { TextField, Toggle } from './fields';
import { useApp, useAppState } from './hooks';

function cooldownLabel(ms: number): string {
  return `Cheer again in ${Math.max(1, Math.ceil(ms / 1000))} s`;
}

/** Shown while the store has no board view yet (tests that build the state by hand). */
const EMPTY: BoardView = {
  prefs: { share: false, location: false, pseudonym: '', publicCheers: true, view: false },
  status: 'off',
  count: null,
  rows: [],
  sharing: { state: 'off', heartbeats: 0 },
  preview: '',
  locationAvailable: false,
};

export function useBoard<T>(select: (b: BoardView) => T): T {
  return useAppState((s) => select(s.board ?? EMPTY));
}

/** The guide's section on the board. */
const BOARD_GUIDE_URL =
  'https://github.com/graemer-org/freilauf/blob/main/docs/companion.md#riding-now-the-public-board';

/** Settings → "Public board": the switches and exactly what is sent. */
export function BoardSettings() {
  const app = useApp();
  const prefs = useBoard((b) => b.prefs);
  const preview = useBoard((b) => b.preview);
  const sharing = useBoard((b) => b.sharing);
  const locationAvailable = useBoard((b) => b.locationAvailable);
  return (
    <section className="settings-section" aria-labelledby="set-board" data-testid="settings-board">
      <h2 id="set-board" className="section-title section-head">
        Public board
      </h2>
      <div className="card rows">
        <p className="hint settings-note">
          “Riding now” is a public list of who rides Freilauf right now, anywhere — in the app and
          on the companion page. It shows only riders who switch this on, without names unless they
          choose a pseudonym.{' '}
          <a href={BOARD_GUIDE_URL} target="_blank" rel="noreferrer">
            How it works
          </a>
        </p>
        <Toggle
          label="Show my rides anonymously on the public board"
          testId="board-share"
          checked={prefs.share}
          hint="While you ride, Freilauf announces the ride to the public relay servers once a minute, with a new random key every ride. Anyone can read it. Off by default."
          onChange={(share) => app.setBoardPrefs({ share })}
        />
        <TextField
          label="Pseudonym (optional)"
          testId="board-pseudonym"
          value={prefs.pseudonym}
          maxLength={BOARD_PSEUDONYM_MAX}
          placeholder="A rider"
          validate={(text) => {
            const clean = cleanPseudonymInput(text).trim();
            return pseudonymProblem(clean) ? undefined : clean;
          }}
          errorText="No web or e-mail addresses (nothing that looks like one)."
          hint={`Up to ${BOARD_PSEUDONYM_MAX} characters, shown instead of “A rider”. Not your name from the Rider settings — that is never sent.`}
          onCommit={(pseudonym) => app.setBoardPrefs({ pseudonym })}
        />
        <Toggle
          label="Show my area"
          testId="board-location"
          checked={prefs.location}
          hint="Only for routes imported from a GPX file: the route’s start, rounded to a 0.5° grid (about 50 km), puts a dot on the board’s map. Never for built-in routes, never your real position. Off by default."
          onChange={(location) => app.setBoardPrefs({ location })}
        />
        <Toggle
          label="Accept anonymous cheers"
          testId="board-cheers"
          checked={prefs.publicCheers}
          hint="Viewers of the board can send you 👏 and the other cheers — no text, no names. Shown as “Someone cheers you on”, at most one every 5 seconds."
          onChange={(publicCheers) => app.setBoardPrefs({ publicCheers })}
        />
        <div className="board-preview" data-testid="board-preview">
          <p className="board-preview-title">
            Exactly what is sent{' '}
            <span className="hint">
              {prefs.share
                ? sharing.state === 'live'
                  ? `· now, on the board (${sharing.heartbeats} sent this ride)`
                  : '· once a minute while you ride'
                : '· nothing while this is off'}
            </span>
          </p>
          <pre className="board-preview-code" data-testid="board-preview-json">
            {preview}
          </pre>
          <p className="hint">
            <code>el</code> riding time (s) · <code>mode</code> kind of ride · <code>km</code>{' '}
            distance · <code>up</code> metres climbed (rounded to 10 m)
            {prefs.pseudonym && ' · name your pseudonym'}
            {prefs.location && ' · loc the 0.5° grid square of the route’s start'}
            {prefs.publicCheers && ' · cheers: you accept cheers'}. Signed with a new random key
            each ride and valid for 150 s. No name, no route name, no power, heart rate or circle.
            {prefs.location &&
              !locationAvailable &&
              ' The selected route has no imported start, so no location is sent.'}
          </p>
          <p className="hint">
            The relay servers are run by others: they see the events (public) and this computer’s IP
            address. Freilauf stores nothing anywhere.
          </p>
        </div>
      </div>
    </section>
  );
}

/** Start screen: "12 riding now" (or how to look), with the list underneath on demand. */
export function BoardSection() {
  const app = useApp();
  const view = useBoard((b) => b.prefs.view);
  const status = useBoard((b) => b.status);
  const count = useBoard((b) => b.count);
  const share = useBoard((b) => b.prefs.share);
  const [open, setOpen] = useState(false);
  return (
    <section
      className="start-section board"
      aria-labelledby="start-board"
      data-testid="start-board"
    >
      <div className="start-section-head">
        <h2 id="start-board" className="section-title">
          Riding now
        </h2>
        {view && (
          <div className="button-row">
            <button
              type="button"
              className="btn btn-small"
              data-testid="board-toggle-list"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Hide list' : 'Show list'}
            </button>
            <button
              type="button"
              className="btn btn-small btn-quiet"
              data-testid="board-view-off"
              onClick={() => {
                setOpen(false);
                app.setBoardPrefs({ view: false });
              }}
            >
              Stop looking
            </button>
          </div>
        )}
      </div>
      {!view && (
        <p className="hint board-line" data-testid="board-line">
          Who is riding Freilauf right now, anywhere?{' '}
          <button
            type="button"
            className="link"
            data-testid="board-view-on"
            onClick={() => {
              app.setBoardPrefs({ view: true });
              setOpen(true);
            }}
          >
            Look at the public board
          </button>
          {share ? ' Your rides are on it (Settings → Public board).' : ''}
        </p>
      )}
      {view && (
        <p className="board-line" data-testid="board-line" data-status={status}>
          <span className="meeting-dot is-riding" aria-hidden="true" />
          {status === 'ready' && count !== null ? (
            <button
              type="button"
              className="link board-count"
              data-testid="board-count"
              onClick={() => setOpen(true)}
            >
              {ridingNowText(count)}
            </button>
          ) : (
            <span className="hint" data-testid="board-count">
              Connecting to the public relays…
            </span>
          )}
          <span className="hint">
            {' '}
            · only riders who chose to be listed
            {share ? ' · you are on it while you ride' : ''}
          </span>
        </p>
      )}
      {view && open && <BoardList />}
    </section>
  );
}

function BoardList() {
  const app = useApp();
  const rows = useBoard((b) => b.rows);
  const status = useBoard((b) => b.status);
  const [feedback, setFeedback] = useState<{ id: string; text: string } | null>(null);
  const cheer = (id: string, kind: CheerKind) => {
    const r = app.cheerOnBoard(id, kind);
    setFeedback({
      id,
      text: r.ok
        ? 'Sent.'
        : r.reason === 'rate-limited'
          ? cooldownLabel(r.retryInMs ?? 5000)
          : 'Not connected right now.',
    });
  };
  if (rows.length === 0) {
    return (
      <p className="hint board-empty" data-testid="board-empty">
        {status === 'ready'
          ? 'Nobody on the board right now. It only lists riders who switched on “Show my rides anonymously on the public board” — most rides are not shown.'
          : 'Waiting for the relays…'}
      </p>
    );
  }
  return (
    <ul className="list meeting-list board-list" data-testid="board-list">
      {rows.map((r) => (
        <li key={r.id} className="meeting-row" data-testid="board-entry" data-name={r.name}>
          <span className="meeting-dot is-riding" aria-hidden="true" />
          <span className="meeting-text">
            <strong>{r.name}</strong>
            <span className="hint">
              {r.mode} · {r.elapsed} · {r.detail}
            </span>
            {feedback?.id === r.id && (
              <span className="hint" data-testid="board-feedback" role="status">
                {feedback.text}
              </span>
            )}
          </span>
          {r.cheers && <CheerButtons name={r.name} onCheer={(k) => cheer(r.id, k)} />}
          <button
            type="button"
            className="btn btn-small btn-quiet"
            data-testid="board-mute"
            title="Hide this ride on this computer"
            onClick={() => app.muteOnBoard(r.id)}
          >
            Hide
          </button>
        </li>
      ))}
    </ul>
  );
}
