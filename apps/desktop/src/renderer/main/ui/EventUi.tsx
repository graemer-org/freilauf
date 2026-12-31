import {
  EVENT_DODGE_KEY,
  EVENT_FREQUENCIES,
  EVENT_SWITCH_KEY,
  eventAsk,
  type EventFrequency,
  eventResult,
  RIDE_EVENT_INFO,
  type RideEventLive,
} from '../../../shared/rideEvents';
import type { AppState } from '../appStore';
import { eventsOnFor } from '../appStore';
import { EventIcon } from './EventIcon';
import { SelectField } from './fields';
import { useApp, useAppState } from './hooks';
import type { CardHints } from './PromptUi';
import { NO_CONTROLLER, PromptHint, useCardHints } from './PromptUi';

/** Whether this ride could have quick events at all (off in Settings and FTP tests: no). */
export const canHaveEvents = (s: AppState): boolean =>
  (s.settings?.events?.frequency ?? 'off') !== 'off' && s.live?.events?.off !== 'test';

/** The card over the scene: what comes, what to do, how it went (docs/events.md). */
export function EventCard({
  event: e,
  streak,
  missCostM,
  onDodge,
  hints = NO_CONTROLLER,
}: {
  event: RideEventLive;
  streak: number;
  missCostM?: number | undefined;
  onDodge: () => void;
  hints?: CardHints;
}) {
  const info = RIDE_EVENT_INFO[e.kind];
  const open = e.phase === 'announce' || e.phase === 'act';
  const title = e.phase === 'made' ? info.made : e.phase === 'missed' ? info.missed : info.title;
  return (
    <div
      className={`ev-card is-${e.phase}`}
      data-testid="event-card"
      data-kind={e.kind}
      data-phase={e.phase}
      role="status"
    >
      <span className="ev-badge">
        <EventIcon kind={e.kind} />
      </span>
      <span className="ev-text">
        <strong className="ev-title">{title}</strong>
        <span className="ev-line">{open ? eventAsk(e) : eventResult(e, streak, missCostM)}</span>
        {open && e.reaction !== 'dodge' && (
          // Fills with what is done; the edge below runs out with the time.
          <span className="ev-done" aria-hidden="true">
            <span style={{ width: `${Math.round(e.progress * 100)}%` }} />
          </span>
        )}
      </span>
      {open && e.reaction === 'dodge' && (
        <button
          type="button"
          className="ev-dodge"
          data-testid="event-dodge"
          aria-keyshortcuts={EVENT_DODGE_KEY}
          title={`Any controller button, or ${EVENT_DODGE_KEY}`}
          onClick={onDodge}
        >
          Dodge
          <PromptHint hints={hints} pad="A" keyName={EVENT_DODGE_KEY} />
        </button>
      )}
      {open && (
        <span className="ev-time" aria-hidden="true">
          <span
            style={{
              width: `${e.phase === 'announce' ? 100 : Math.round((e.remainingS / e.windowS) * 100)}%`,
            }}
          />
        </span>
      )}
    </div>
  );
}

export function EventHud() {
  const app = useApp();
  const events = useAppState((s) => s.live?.events ?? null);
  const hints = useCardHints('event');
  if (!events?.active) return null;
  return (
    <EventCard
      event={events.active}
      streak={events.streak}
      missCostM={events.missCostM}
      onDodge={() => void app.dodgeEvent('ui')}
      hints={hints}
    />
  );
}

/** In the ride view's toolbar: quick events on or off for this ride. */
export function EventsTool() {
  const app = useApp();
  const possible = useAppState(canHaveEvents);
  const on = useAppState(eventsOnFor);
  const streak = useAppState((s) => s.live?.events?.streak ?? 0);
  if (!possible) return null;
  return (
    <button
      type="button"
      className="tool"
      data-testid="events-tool"
      aria-pressed={on}
      aria-keyshortcuts={EVENT_SWITCH_KEY}
      title={`Quick events ${on ? 'off' : 'on'} for this ride (${EVENT_SWITCH_KEY})`}
      onClick={() => app.toggleEvents()}
    >
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none">
        <path d="M11.5 2 4.5 11.5h4L7.5 18l7.5-9.5h-4.5z" fill="currentColor" />
        {!on && <path d="m3 3 14 14" stroke="currentColor" strokeWidth="1.8" />}
      </svg>
      <span className="tool-label">{on ? 'Events' : 'Events off'}</span>
      {on && streak >= 2 && <span className="tool-count">{streak}</span>}
    </button>
  );
}

/** On the start screen: for this ride, or remembered with the workout chosen. */
export function EventsToggle({
  disabled,
  ftpTest,
  freeSection,
}: {
  disabled: boolean;
  ftpTest: boolean;
  /** The workout has a section without a target. */
  freeSection: boolean;
}) {
  const app = useApp();
  const known = useAppState((s) => s.settings?.events !== undefined);
  const off = useAppState((s) => s.settings?.events?.frequency === 'off');
  const on = useAppState(eventsOnFor);
  const workout = useAppState((s) => s.selectedWorkoutId !== null);
  if (!known || ftpTest) return null;
  return (
    <div className="start-wind" data-testid="start-events">
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="start-events-toggle"
          checked={on}
          disabled={disabled || off}
          onChange={(e) => app.setEventsForNextRide(e.currentTarget.checked)}
        />{' '}
        {workout ? 'Quick events in this workout’s free sections' : 'Quick events in this ride'}
      </label>
      <p className="hint" data-testid="start-events-hint">
        {off
          ? 'Switched off in Settings.'
          : workout
            ? on
              ? freeSection
                ? 'Only where the workout sets no target. Remembered for this workout.'
                : 'This workout sets a target all the way: none come before its end.'
              : 'None in this workout. Remembered for this workout.'
            : on
              ? `A dog, a tractor, a town sign: react in time for points. ${EVENT_SWITCH_KEY} switches them off.`
              : 'None in this ride.'}
      </p>
    </div>
  );
}

const FREQUENCY_LABEL: Record<EventFrequency, string> = {
  off: 'Off',
  rare: 'Rare',
  normal: 'Normal',
  often: 'Often',
};

/** Settings → Quick events. */
export function EventSettings() {
  const app = useApp();
  const events = useAppState((s) => s.settings?.events ?? null);
  if (!events) return null;
  return (
    <section
      className="settings-section"
      aria-labelledby="set-events"
      data-testid="settings-events"
    >
      <h2 id="set-events" className="section-title section-head">
        Quick events
      </h2>
      <div className="card rows">
        <SelectField
          label="How often"
          testId="settings-events-frequency"
          value={events.frequency}
          options={EVENT_FREQUENCIES.map((f) => ({ id: f, label: FREQUENCY_LABEL[f] }))}
          hint="Rare: every 10 to 18 minutes. Normal: every 5 to 9. Often: every 2 to 4."
          onChange={(frequency) => void app.updateSettings({ events: { frequency } })}
        />
      </div>
      <p className="hint section-foot">
        A dog behind you, a barrier closing, a pothole: push, spin, ease off or press a button in
        time. It is only for points. Your speed, resistance and recorded ride never change; in
        Freilauf Rumble a missed event costs 8 m of race position. Never in the steps of a workout
        that set a target, and off for every workout until you switch it on at the start.
      </p>
    </section>
  );
}
