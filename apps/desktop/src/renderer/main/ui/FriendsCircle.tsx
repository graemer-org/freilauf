import { useMemo, useState } from 'react';
import { encodeQr, qrSvgPath } from '../../core/qrCode';
import type { CompanionView } from '../appStore';
import { CheerButtons, useCompanion } from './CheerUi';
import { Toggle } from './fields';
import { formatSpeed } from './format';
import { CopyButton } from './GroupTab';
import { useApp, useAppState } from './hooks';

/** The companion guide, linked from the circle card. */
export const COMPANION_GUIDE_URL =
  'https://github.com/graemer-org/freilauf/blob/main/docs/companion.md';

/** The circle link as a QR code (encoded locally, drawn as one SVG path). */
export function QrCode({ text, label }: { text: string; label: string }) {
  const svg = useMemo(() => {
    try {
      const qr = encodeQr(text, 'M');
      return { path: qrSvgPath(qr), size: qr.size + 8 };
    } catch {
      return null;
    }
  }, [text]);
  if (!svg) return null;
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${svg.size} ${svg.size}`}
      role="img"
      aria-label={label}
      data-testid="circle-qr"
      shapeRendering="crispEdges"
    >
      <rect width={svg.size} height={svg.size} fill="#fff" />
      <path d={svg.path} fill="#000" />
    </svg>
  );
}

function NoCircle() {
  const app = useApp();
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="circle-setup" data-testid="circle-setup">
      <p className="hint">
        A circle is a private link for a group of friends. Everyone with it sees who of you is
        online or riding — in the app, or on a phone — can ride along or watch, and cheer. No
        account, no server to run.
      </p>
      <form
        className="control-row"
        onSubmit={(e) => {
          e.preventDefault();
          const r = app.createCircle(name);
          setError(r.ok ? null : r.message);
        }}
      >
        <input
          type="text"
          data-testid="circle-name-input"
          aria-label="Name of the circle"
          placeholder="Name, e.g. Tuesday crew"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <button type="submit" className="btn btn-primary" data-testid="circle-create">
          Create a circle
        </button>
      </form>
      <form
        className="control-row"
        onSubmit={(e) => {
          e.preventDefault();
          const r = app.joinCircle(link);
          setError(r.ok ? null : r.message);
          if (r.ok) setLink('');
        }}
      >
        <input
          type="text"
          data-testid="circle-join-input"
          aria-label="Circle link from a friend"
          placeholder="Or paste a circle link from a friend"
          spellCheck={false}
          autoComplete="off"
          value={link}
          onChange={(e) => setLink(e.currentTarget.value)}
        />
        <button type="submit" className="btn" data-testid="circle-join" disabled={!link.trim()}>
          Join circle
        </button>
      </form>
      {error && (
        <p className="error-text" role="alert" data-testid="circle-error">
          {error}
        </p>
      )}
    </div>
  );
}

function InvitePanel({ circle }: { circle: CompanionView['circles'][number] }) {
  return (
    <div className="circle-invite" data-testid="circle-invite">
      <QrCode text={circle.link} label={`QR code of the circle link for ${circle.name}`} />
      <div className="circle-invite-text">
        <span className="room-label">Circle link</span>
        <p className="invite-link circle-link" data-testid="circle-link">
          {circle.link}
        </p>
        <p className="hint">
          Friends open it on a phone (Android or iPhone, nothing to install) or paste it into
          Freilauf. <strong>Anyone with the link is in the circle</strong> — send it only to
          friends. The secret after <code>#</code> is never sent to a web server.
        </p>
        <div className="button-row">
          <CopyButton
            text={circle.link}
            label="Copy circle link"
            testId="circle-copy-link"
            primary
          />
          <CopyButton text={circle.appLink} label="Copy app link" testId="circle-copy-app-link" />
        </div>
      </div>
    </div>
  );
}

function MemberList() {
  const app = useApp();
  const rows = useCompanion((c) => c.meetingPoint.members);
  const status = useCompanion((c) => c.meetingPoint.status);
  const note = useCompanion((c) => c.meetingPoint.note);
  const inGroup = useAppState((s) => s.group.phase !== 'idle' && s.group.phase !== 'error');
  if (status === 'off') {
    return (
      <p className="hint" data-testid="meeting-off">
        Switch on “Show friends when I’m riding” to meet your circle here.
      </p>
    );
  }
  return (
    <div className="meeting" data-testid="meeting-point" data-status={status}>
      {status === 'connecting' && (
        <p className="hint" data-testid="meeting-status">
          Looking for your circle…
        </p>
      )}
      {status === 'failed' && (
        <p className="callout-warn" data-testid="meeting-status">
          {note}
        </p>
      )}
      {status === 'ready' && rows.length === 0 && (
        <p className="hint" data-testid="meeting-empty">
          Nobody else from your circle is online right now.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="list meeting-list">
          {rows.map((r) => (
            <li
              key={r.id}
              className="meeting-row"
              data-testid="meeting-member"
              data-name={r.name}
              data-state={r.riding ? 'riding' : 'idle'}
            >
              <span className={`meeting-dot${r.riding ? ' is-riding' : ''}`} aria-hidden="true" />
              <span className="meeting-text">
                <strong>{r.name}</strong>
                <span className="hint">
                  {r.status}
                  {r.detail && ` · ${r.detail}`}
                </span>
              </span>
              <span className="button-row">
                {r.canJoin && (
                  <button
                    type="button"
                    className="btn btn-small btn-primary"
                    data-testid="meeting-join"
                    disabled={inGroup}
                    onClick={() => void app.joinFriend(r.id)}
                  >
                    Ride along
                  </button>
                )}
                {r.canWatch && (
                  <button
                    type="button"
                    className="btn btn-small"
                    data-testid="meeting-watch"
                    onClick={() => app.watchFriend(r.id)}
                  >
                    Watch
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SpectatePanel() {
  const app = useApp();
  const s = useCompanion((c) => c.spectate);
  const [sent, setSent] = useState<string | null>(null);
  if (!s) return null;
  return (
    <div className="spectate card" data-testid="spectate" data-status={s.status}>
      <div className="section-head">
        <h3 className="section-title">{`Watching ${s.name}`}</h3>
        <button
          type="button"
          className="btn btn-small"
          data-testid="spectate-stop"
          onClick={() => app.stopWatchingFriend()}
        >
          Stop watching
        </button>
      </div>
      {s.status === 'asking' && (
        <p className="hint">{`Asking ${s.name}’s app to open the ride…`}</p>
      )}
      {s.status === 'connecting' && <p className="hint">Connecting…</p>}
      {s.note && <p className="callout-warn">{s.note}</p>}
      {s.riders.length > 0 && (
        <ul className="list spectate-riders">
          {s.riders.map((r) => (
            <li
              key={r.peerId}
              className="spectate-row"
              data-testid="spectate-rider"
              data-name={r.name}
            >
              <span className="meeting-text">
                <strong>{r.name}</strong>
                <span className="hint">
                  {`${r.powerW} W · ${formatSpeed(r.speedMps)} · ${(r.distanceM / 1000).toFixed(2)} km`}
                  {r.gapM !== 0 && ` · ${r.gapM > 0 ? '+' : '−'}${Math.abs(r.gapM)} m`}
                </span>
              </span>
              <CheerButtons
                name={r.name}
                onCheer={(kind) => {
                  const res = app.cheerWatched(r.peerId, kind);
                  setSent(res.ok ? `Cheered ${r.name}` : 'One cheer every few seconds');
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {sent && (
        <p className="hint" aria-live="polite" data-testid="spectate-sent">
          {sent}
        </p>
      )}
    </div>
  );
}

/** "Tell friends' phones when I start riding" and the phones that will be told (ADR 0015). */
function NotifyPhones() {
  const app = useApp();
  const push = useCompanion((c) => c.push);
  return (
    <div className="notify-phones" data-testid="notify-phones">
      <Toggle
        label="Tell friends’ phones when I start riding"
        hint="A minute into a new ride, your app sends “Anna is riding” to the phones in this circle that asked for it — at most once every 30 minutes. It goes encrypted through each phone’s push service, which sees when, not what."
        checked={push.notify && push.available}
        disabled={!push.available}
        testId="pref-notify-phones"
        onChange={(on) => app.setNotifyPhones(on)}
      />
      {!push.available && push.unavailable && (
        <p className="hint" data-testid="notify-unavailable">
          {push.unavailable}
        </p>
      )}
      {push.available && push.notify && (
        <div className="notify-list" data-testid="notify-list">
          <span className="room-label">Phones that will be told</span>
          {push.phones.length === 0 ? (
            <p className="hint" data-testid="notify-no-phones">
              No phone yet. Friends switch on “Notify me when friends ride” on the circle’s page on
              their phone; it reaches your app through the meeting point.
            </p>
          ) : (
            <ul className="list meeting-list">
              {push.phones.map((p) => (
                <li
                  key={p.id}
                  className="meeting-row"
                  data-testid="notify-phone"
                  data-name={p.name}
                  data-own={p.own ? 'true' : 'false'}
                >
                  <span className="meeting-dot" aria-hidden="true" />
                  <span className="meeting-text">
                    <strong>{p.name}</strong>
                    <span className="hint">
                      {p.own ? 'Your name — not told (your own phone)' : `Phone · ${p.refreshed}`}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(push.lastSent || push.note) && (
            <p className="hint" data-testid="notify-last">
              {push.lastSent && `Last told ${push.lastSent}.`} {push.note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Start screen: the friends' circle, its meeting point and the switches. */
export function FriendsSection() {
  const app = useApp();
  const circles = useCompanion((c) => c.circles);
  const activeId = useCompanion((c) => c.activeId);
  const prefs = useCompanion((c) => c.prefs);
  const [showInvite, setShowInvite] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const active = circles.find((c) => c.id === activeId) ?? null;
  return (
    <section className="start-section" aria-labelledby="start-friends" data-testid="start-friends">
      <div className="start-section-head">
        <h2 id="start-friends" className="section-title">
          Meeting point
        </h2>
        {active && (
          <div className="button-row">
            {circles.length > 1 && (
              <select
                aria-label="Circle"
                data-testid="circle-select"
                value={active.id}
                onChange={(e) => app.setActiveCircle(e.currentTarget.value)}
              >
                {circles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn btn-small"
              data-testid="circle-show-invite"
              aria-expanded={showInvite}
              onClick={() => setShowInvite((v) => !v)}
            >
              {showInvite ? 'Hide circle link' : 'Invite friends'}
            </button>
          </div>
        )}
      </div>
      <div className="card circle-card" data-testid="circle-card">
        {!active && <NoCircle />}
        {active && (
          <>
            <p className="circle-title">
              <span className="room-label">Circle</span>
              <strong data-testid="circle-name">{active.name}</strong>
              {active.ownServer && <span className="tag">own server</span>}
            </p>
            {showInvite && <InvitePanel circle={active} />}
            <MemberList />
            <SpectatePanel />
            <div className="circle-prefs">
              <Toggle
                label="Show friends when I’m riding"
                hint="While Freilauf is open, your circle sees that you are online or riding (name, for how long, what kind of ride), and you see them."
                checked={prefs.presence}
                testId="pref-presence"
                onChange={(on) => app.setCompanionPrefs({ presence: on })}
              />
              <Toggle
                label="Let friends join or watch my rides"
                hint="Your group ride’s invite goes to the circle; riding alone, your app opens a room to watch when a friend asks."
                checked={prefs.allowWatch}
                testId="pref-allow-watch"
                onChange={(on) => app.setCompanionPrefs({ allowWatch: on })}
              />
              <Toggle
                label="Mute cheers"
                hint="Cheers are not shown during the ride (the summary still counts them)."
                checked={prefs.muteCheers}
                testId="pref-mute-cheers"
                onChange={(on) => app.setCompanionPrefs({ muteCheers: on })}
              />
              <Toggle
                label="Show chalk messages on the road"
                hint="Short messages friends write on a route appear painted on the road when you ride past. Your app still passes them on within the circle when this is off."
                checked={prefs.showChalk}
                testId="pref-show-chalk"
                onChange={(on) => app.setCompanionPrefs({ showChalk: on })}
              />
              <NotifyPhones />
            </div>
            <div className="button-row circle-actions">
              <a className="link" href={COMPANION_GUIDE_URL} target="_blank" rel="noreferrer">
                How circles work
              </a>
              {!confirmLeave ? (
                <button
                  type="button"
                  className="btn btn-small"
                  data-testid="circle-leave"
                  onClick={() => setConfirmLeave(true)}
                >
                  Leave circle
                </button>
              ) : (
                <>
                  <span className="hint">
                    Leave “{active.name}”? You need the link to come back.
                  </span>
                  <button
                    type="button"
                    className="btn btn-small btn-danger"
                    data-testid="circle-leave-confirm"
                    onClick={() => {
                      app.leaveCircle(active.id);
                      setConfirmLeave(false);
                      setShowInvite(false);
                    }}
                  >
                    Leave
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setConfirmLeave(false)}
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
            <details className="circle-more">
              <summary>Add another circle</summary>
              <NoCircle />
            </details>
          </>
        )}
      </div>
    </section>
  );
}
