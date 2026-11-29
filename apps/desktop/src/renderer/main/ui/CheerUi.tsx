import { CHEER_KINDS, CHEER_LABELS, type CheerKind } from '@freilauf/p2p';
import { watchingLabel } from '../../core/companion';
import type { CompanionView } from '../appStore';
import { useAppState } from './hooks';

/** Shown while the store has no companion view yet (tests that build the state by hand). */
const EMPTY: CompanionView = {
  circles: [],
  activeId: null,
  prefs: { presence: false, allowWatch: false, muteCheers: false, showChalk: true },
  meetingPoint: { status: 'no-circle', note: null, members: [] },
  watching: [],
  bubble: null,
  tally: { count: 0, names: [] },
  publicCheers: 0,
  spectate: null,
  chalk: {
    shown: true,
    revision: 0,
    route: null,
    pill: null,
    tally: { count: 0, names: [] },
    canWrite: false,
  },
  push: {
    available: false,
    unavailable: null,
    notify: false,
    phones: [],
    lastSent: null,
    note: null,
  },
};

/** Selects from the companion view (docs/companion.md). Same rules as `useAppState`. */
export function useCompanion<T>(select: (c: CompanionView) => T): T {
  return useAppState((s) => select(s.companion ?? EMPTY));
}

/** Cheer buttons for one rider: all kinds, or just a clap (`compact`, the group table). */
export function CheerButtons({
  onCheer,
  name,
  compact = false,
}: {
  onCheer: (kind: CheerKind) => void;
  name: string;
  compact?: boolean;
}) {
  return (
    <span
      className={`cheer-buttons${compact ? ' is-compact' : ''}`}
      role="group"
      aria-label={`Cheer ${name}`}
    >
      {(compact ? (['clap'] as const) : CHEER_KINDS).map((kind) => (
        <button
          key={kind}
          type="button"
          className="btn btn-small cheer-btn"
          data-testid={`cheer-${kind}`}
          title={`${CHEER_LABELS[kind].text} — cheer ${name}`}
          aria-label={`${CHEER_LABELS[kind].text} — cheer ${name}`}
          onClick={() => onCheer(kind)}
        >
          <span aria-hidden="true">{CHEER_LABELS[kind].emoji}</span>
        </button>
      ))}
    </span>
  );
}

/** Ride view toolbar: "2 watching" while friends watch this ride. */
export function WatchingBadge() {
  const names = useCompanion((c) => c.watching);
  const label = watchingLabel(names);
  if (!label) return null;
  return (
    <span
      className="tool watching-badge"
      data-testid="ride-watching"
      data-count={names.length}
      title={names.join(', ')}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" className="watching-icon">
        <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z" />
        <circle cx="10" cy="10" r="2.4" />
      </svg>
      {label}
    </span>
  );
}

/** Ride view: the cheer of the moment, a small bubble that floats up and fades. */
export function CheerBubbleView() {
  const bubble = useCompanion((c) => c.bubble);
  if (!bubble) return null;
  return (
    <div
      key={bubble.id}
      className="cheer-bubble"
      data-testid="cheer-bubble"
      data-kind={bubble.kind}
      data-anonymous={bubble.anonymous ? 'true' : undefined}
      role="status"
      aria-live="polite"
    >
      <span className="cheer-bubble-emoji" aria-hidden="true">
        {bubble.emoji}
      </span>
      <span className="cheer-bubble-text">
        <strong>{bubble.from}</strong>
        {` ${bubble.text}`}
        {bubble.count > 1 && <span className="cheer-bubble-count">{` ×${bubble.count}`}</span>}
      </span>
    </div>
  );
}
