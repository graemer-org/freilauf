/** Drink and eat reminders (docs/reminders.md): the chip in the ride view, and Settings. */
import { useLayoutEffect, useRef } from 'react';
import type {
  EatMode,
  ReminderKind,
  ReminderLive,
  ReminderSettings,
} from '../../../shared/reminders';
import {
  DRINK_MINUTES,
  EAT_GRAMS,
  EAT_MINUTES,
  MAX_REMINDER_TEXT,
  REMINDER_KEY,
  cleanReminderText,
  reminderTitle,
} from '../../../shared/reminders';
import { NumberField, SelectField, TextField, Toggle } from './fields';
import { useApp, useAppState } from './hooks';

/** A drinking bottle with its nozzle and some left in it; a bar with a bite off, half unwrapped. */
export function ReminderIcon({ kind }: { kind: ReminderKind }) {
  return (
    <svg viewBox="0 0 24 24" className="rem-icon" data-kind={kind} aria-hidden="true">
      {kind === 'drink' ? (
        <>
          <path d="M10.2 1.6h3.6v3h-3.6z" fill="currentColor" />
          <path d="M7.4 5h9.2v3H7.4z" fill="currentColor" />
          <path
            d="M7.2 9.3h9.6v3.2l-1 1.5 1 1.5v5.2a1.7 1.7 0 0 1-1.7 1.7H8.9a1.7 1.7 0 0 1-1.7-1.7v-5.2l1-1.5-1-1.5z"
            className="rem-body"
          />
          <path d="M8.2 16h7.6v4.3a.9.9 0 0 1-.9.9H9.1a.9.9 0 0 1-.9-.9z" className="rem-fill" />
        </>
      ) : (
        <g transform="rotate(-35 12 12)">
          <path
            d="M9 8h11.3a1.4 1.4 0 0 1 1.4 1.4c-1.7.2-1.7 2.3 0 2.6-1.5.4-1.4 2.3.1 2.5A1.5 1.5 0 0 1 20.3 16H9z"
            className="rem-fill"
          />
          <path d="M14.6 10.3h.01M17.6 11.2h.01M15.7 13.8h.01M18.4 14h.01" className="rem-nuts" />
          <path
            d="M3.7 7.3h7.6l1.2 1.6-1.2 1.5 1.2 1.6-1.2 1.5 1.2 1.6-1.2 1.6H3.7z"
            className="rem-body"
          />
          <path d="M.9 6.6h2.8v10.8H.9l.9-1.8-.9-1.8.9-1.8-.9-1.8.9-1.8z" fill="currentColor" />
        </g>
      )}
    </svg>
  );
}

/** The chip itself: a click anywhere on it puts it away. */
export function ReminderChip({
  reminder: r,
  onDismiss,
}: {
  reminder: ReminderLive;
  onDismiss: () => void;
}) {
  const title = reminderTitle(r.kinds);
  return (
    <button
      type="button"
      className={`rem-chip is-${r.kinds.length > 1 ? 'both' : r.kinds[0]}`}
      data-testid="reminder"
      data-kinds={r.kinds.join('+')}
      aria-keyshortcuts={REMINDER_KEY}
      title={`Put away (${REMINDER_KEY})`}
      onClick={onDismiss}
    >
      <span className="rem-icons">
        {r.kinds.map((k) => (
          <ReminderIcon key={k} kind={k} />
        ))}
      </span>
      <strong className="rem-title">{title}</strong>
      {r.text && <span className="rem-text">{r.text}</span>}
      <kbd className="rem-key" aria-hidden="true">
        {REMINDER_KEY}
      </kbd>
    </button>
  );
}

/** What the chip needs to show its words (rem); with less room the toolbar's labels give way. */
const ROOM_REM = 19;

/**
 * The reminder's place is the ride view's top row, between the way back and the tools: nothing
 * else is ever there, whatever the scene shows, and nothing moves when it comes. If the row has
 * two lines already, the first one has the room; if it is tight, the tools keep only their icons
 * for the moment. Measured without the chip, before anything is painted.
 */
export function ReminderSlot() {
  const app = useApp();
  const reminder = useAppState((s) => s.live?.reminders?.active ?? null);
  const ref = useRef<HTMLDivElement>(null);
  const seq = reminder?.seq ?? null;
  useLayoutEffect(() => {
    const slot = ref.current;
    const row = slot?.parentElement;
    if (!slot || !row || seq === null) return;
    const left = slot.previousElementSibling as HTMLElement;
    const right = slot.nextElementSibling as HTMLElement;
    const fit = (): void => {
      delete row.dataset.reminder;
      slot.hidden = true;
      const a = left.getBoundingClientRect();
      const b = right.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const layout =
        b.top >= a.bottom ? 'below' : b.left - a.right < ROOM_REM * rem ? 'tight' : 'wide';
      slot.hidden = false;
      row.dataset.reminder = layout;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      delete row.dataset.reminder;
    };
  }, [seq]);
  return (
    <div ref={ref} className="rem-slot" role="status" hidden={!reminder}>
      {reminder && (
        <ReminderChip
          key={reminder.seq}
          reminder={reminder}
          onDismiss={() => void app.dismissReminder('ui')}
        />
      )}
    </div>
  );
}

const EAT_MODES: readonly { id: EatMode; label: string }[] = [
  { id: 'time', label: 'By time' },
  { id: 'energy', label: 'By energy (estimate)' },
];

const whole = (onCommit: (n: number) => void) => (v: number | null) => {
  if (v !== null) onCommit(Math.round(v));
};

function WordsAndSound({
  kind,
  text,
  sound,
  placeholder,
}: {
  kind: ReminderKind;
  text: string;
  sound: boolean;
  placeholder: string;
}) {
  const app = useApp();
  const audible = useAppState(
    (s) => s.settings?.sound?.enabled === true && s.settings.sound.categories.reminders,
  );
  return (
    <>
      <TextField
        label="Your words"
        testId={`settings-reminders-${kind}-text`}
        value={text}
        maxLength={MAX_REMINDER_TEXT}
        placeholder={placeholder}
        validate={cleanReminderText}
        errorText=""
        hint="Optional: what to reach for. Shown next to the reminder."
        onCommit={(t) => void app.updateSettings({ reminders: { [kind]: { text: t } } })}
      />
      <Toggle
        label="With a sound"
        testId={`settings-reminders-${kind}-sound`}
        checked={sound}
        disabled={!audible}
        {...(audible ? {} : { hint: 'Switched off under Sound.' })}
        onChange={(on) => void app.updateSettings({ reminders: { [kind]: { sound: on } } })}
      />
    </>
  );
}

/** Settings → Reminders. */
export function ReminderSettingsSection() {
  const app = useApp();
  const r = useAppState((s) => s.settings?.reminders ?? null);
  if (!r) return null;
  const drink = (patch: Partial<ReminderSettings['drink']>): void =>
    void app.updateSettings({ reminders: { drink: patch } });
  const eat = (patch: Partial<ReminderSettings['eat']>): void =>
    void app.updateSettings({ reminders: { eat: patch } });
  return (
    <section
      className="settings-section"
      aria-labelledby="set-reminders"
      data-testid="settings-reminders"
    >
      <h2 id="set-reminders" className="section-title section-head">
        Reminders
      </h2>
      <div className="card rows">
        <Toggle
          label="Remind me to drink"
          testId="settings-reminders-drink"
          checked={r.drink.enabled}
          onChange={(enabled) => drink({ enabled })}
        />
        {r.drink.enabled && (
          <>
            <NumberField
              label="Every"
              unit="minutes"
              testId="settings-reminders-drink-min"
              value={r.drink.intervalMin}
              {...DRINK_MINUTES}
              onCommit={whole((intervalMin) => drink({ intervalMin }))}
            />
            <WordsAndSound
              kind="drink"
              text={r.drink.text}
              sound={r.drink.sound}
              placeholder="Bottle"
            />
          </>
        )}
      </div>
      <div className="card rows">
        <Toggle
          label="Remind me to eat"
          testId="settings-reminders-eat"
          checked={r.eat.enabled}
          onChange={(enabled) => eat({ enabled })}
        />
        {r.eat.enabled && (
          <>
            <SelectField
              label="When"
              testId="settings-reminders-eat-mode"
              value={r.eat.mode}
              options={EAT_MODES}
              hint={
                r.eat.mode === 'energy'
                  ? 'Counts the carbohydrate you burn: a rough estimate from your power and FTP. Without power it goes by time.'
                  : 'By energy reminds you sooner the harder you ride.'
              }
              onChange={(mode) => eat({ mode })}
            />
            {r.eat.mode === 'energy' ? (
              <NumberField
                label="Every"
                unit="grams of carbohydrate, estimated"
                testId="settings-reminders-eat-g"
                value={r.eat.carbG}
                {...EAT_GRAMS}
                step={5}
                onCommit={whole((carbG) => eat({ carbG }))}
              />
            ) : (
              <NumberField
                label="Every"
                unit="minutes"
                testId="settings-reminders-eat-min"
                value={r.eat.intervalMin}
                {...EAT_MINUTES}
                step={5}
                onCommit={whole((intervalMin) => eat({ intervalMin }))}
              />
            )}
            <WordsAndSound kind="eat" text={r.eat.text} sound={r.eat.sound} placeholder="Gel" />
          </>
        )}
      </div>
      <p className="hint section-foot">
        Only the time you ride counts, not pauses. A reminder waits until a quick event, a group or
        a change of workout step has passed. In an FTP test you are only reminded to drink, and not
        in the hardest part. It goes by itself after a few seconds; <kbd>{REMINDER_KEY}</kbd> or a
        click puts it away sooner.
      </p>
    </section>
  );
}
