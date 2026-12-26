/** Drink and eat reminders (docs/reminders.md): the chip in the ride view, and Settings. */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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
import type { Rect, SceneShape } from './reminderPlace';
import { SCENE_MIN, drawnZones, isFree, placeIn, reminderSpots } from './reminderPlace';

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

/** The reminder itself, a card or a chip by where it is: a click anywhere puts it away. */
function ReminderChip({
  reminder: r,
  place,
  leaving = false,
}: {
  reminder: ReminderLive;
  place: 'scene' | 'row';
  leaving?: boolean;
}) {
  const app = useApp();
  const title = reminderTitle(r.kinds);
  return (
    <button
      type="button"
      className={`rem-chip is-${r.kinds.length > 1 ? 'both' : r.kinds[0]} in-${place}${
        leaving ? ' is-leaving' : ''
      }`}
      data-testid={leaving ? undefined : 'reminder'}
      data-place={place}
      tabIndex={leaving ? -1 : undefined}
      data-kinds={r.kinds.join('+')}
      aria-keyshortcuts={REMINDER_KEY}
      title={`Put away (${REMINDER_KEY})`}
      onClick={() => void app.dismissReminder('ui')}
    >
      <span className="rem-icons">
        {r.kinds.map((k) => (
          <ReminderIcon key={k} kind={k} />
        ))}
      </span>
      <span className="rem-words">
        <strong className="rem-title">{title}</strong>
        {r.text && <span className="rem-text">{r.text}</span>}
      </span>
      <kbd className="rem-key" aria-hidden="true">
        {REMINDER_KEY}
      </kbd>
    </button>
  );
}

/**
 * Whether the reminder of this number has found its place in the scene. The scene decides, the row
 * above it follows before anything is painted.
 */
let inScene: number | null = null;
const listeners = new Set<() => void>();
function setInScene(seq: number | null): void {
  if (inScene === seq) return;
  inScene = seq;
  for (const l of listeners) l();
}
const useInScene = (): number | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => inScene,
    () => null,
  );

/** How long a reminder takes to fade out (ms), as in main.css. */
const LEAVE_MS = 300;

/** A scene narrower than this (px) has the compact card from the start, as the others there. */
const SMALL_SCENE = 640;
const SIZES = ['full', 'compact', 'short'] as const;

/** Boxes in the scene that only hold cards. */
const HOLDERS = '.pu-dock, .rb-layer, .rb-slots, .rb-middle, .rb-effects';

function cardsIn(scene: HTMLElement, own: HTMLElement): Rect[] {
  const o = scene.getBoundingClientRect();
  const out: Rect[] = [];
  const collect = (parent: Element): void => {
    for (const e of parent.children) {
      if (e === own || e.matches('canvas, .scene-rain')) continue;
      if (e.matches(HOLDERS)) {
        collect(e);
        continue;
      }
      const r = e.getBoundingClientRect();
      if (r.width > 1 && r.height > 1)
        out.push({
          x0: r.left - o.left,
          x1: r.right - o.left,
          y0: r.top - o.top,
          y1: r.bottom - o.top,
        });
    }
  };
  collect(scene);
  return out;
}

/** Puts the card in the first free spot, or leaves it where it is while that is free. */
function putInScene(slot: HTMLElement, grade: number, stay: boolean): boolean {
  const scene = slot.parentElement;
  const root = scene?.closest<HTMLElement>('.scene');
  if (!scene || !root) return false;
  const width = scene.clientWidth;
  const height = scene.clientHeight;
  if (width < SCENE_MIN.width || height < SCENE_MIN.height) return false;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const gap = 0.5 * rem;
  const cards = cardsIn(scene, slot);
  const top = scene.getBoundingClientRect().top;
  const ghost = scene.querySelector('.ghost-chip')?.getBoundingClientRect();
  const shape: SceneShape = {
    view: root.dataset.view === 'side' ? 'side' : 'road',
    width,
    height,
    rem,
    grade,
    topRight: ghost ? ghost.bottom - top + 6 : 0,
  };
  const zones = drawnZones(shape);
  const own = (): Rect => ({
    x0: slot.offsetLeft,
    x1: slot.offsetLeft + slot.offsetWidth,
    y0: slot.offsetTop,
    y1: slot.offsetTop + slot.offsetHeight,
  });
  if (stay) {
    const now = own();
    if (now.x1 <= width && now.y1 <= height && isFree(now, cards, zones, 0)) return true;
  }
  slot.style.left = slot.style.top = '0';
  // Rather a little smaller, or with the words cut short, than out of sight above the scene.
  for (const size of width < SMALL_SCENE ? SIZES.slice(1) : SIZES) {
    slot.dataset.size = size;
    for (const spot of reminderSpots(shape)) {
      slot.style.maxWidth = `${Math.floor(spot.area.x1 - spot.area.x0) - 1}px`;
      const chip = slot.firstElementChild!;
      // Its title does not fit this spot.
      if (chip.scrollWidth > chip.clientWidth + 1) continue;
      // Whole pixels, so that the measured size is never short of the real one.
      const box = { width: slot.offsetWidth + 1, height: slot.offsetHeight + 1 };
      const place = placeIn(spot, box, cards, zones, gap);
      if (!place) continue;
      slot.style.left = `${Math.round(place.x0)}px`;
      slot.style.top = `${Math.round(place.y0)}px`;
      slot.dataset.spot = spot.name;
      return true;
    }
  }
  return false;
}

/**
 * The reminder in the ride scene. It takes the first free spot (reminderPlace.ts) and moves only
 * if something else comes to where it is. In a small scene, or a full one, it goes to the row above
 * (ReminderSlot).
 */
export function ReminderHud() {
  const app = useApp();
  const reminder = useAppState((s) => s.live?.reminders?.active ?? null);
  const placed = useInScene();
  const ref = useRef<HTMLDivElement>(null);
  /** The last one shown here, for as long as it fades out. */
  const [last, setLast] = useState<ReminderLive | null>(null);
  const seq = reminder?.seq ?? null;
  const here = seq !== null && placed === seq;
  if (here && reminder && last?.seq !== seq) setLast(reminder);

  useLayoutEffect(() => {
    const slot = ref.current;
    const scene = slot?.parentElement;
    if (!slot || !scene || seq === null) return;
    const root = scene.closest<HTMLElement>('.scene');
    const put = (stay: boolean): void => {
      const grade = app.store.getState().live?.ride.gradePercent ?? 0;
      setInScene(putInScene(slot, grade, stay) ? seq : null);
    };
    put(false);
    // Cards come, go and grow; the slope decides where the group's card is.
    // One that went to the row above stays there.
    const again = (): void => {
      if (inScene === seq) put(true);
    };
    const observer = new MutationObserver((changes) => {
      if (changes.some((c) => !slot.contains(c.target))) again();
    });
    observer.observe(scene, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'data-turn', 'data-phase'],
    });
    if (root) observer.observe(root, { attributes: true, attributeFilter: ['data-climbs'] });
    const size = typeof ResizeObserver === 'function' ? new ResizeObserver(() => put(false)) : null;
    size?.observe(scene);
    scene.addEventListener('animationend', again);
    return () => {
      observer.disconnect();
      size?.disconnect();
      scene.removeEventListener('animationend', again);
      setInScene(null);
    };
  }, [app, seq]);

  useEffect(() => {
    if (seq !== null || !last) return;
    const timer = setTimeout(() => setLast(null), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [seq, last]);

  const shown = reminder ?? last;
  if (!shown) return null;
  return (
    <div
      ref={ref}
      className="rem-hud"
      data-elsewhere={reminder && !here ? '' : undefined}
      role="status"
      aria-hidden={!here || undefined}
    >
      <ReminderChip key={shown.seq} reminder={shown} place="scene" leaving={!here} />
    </div>
  );
}

/** What the chip needs to show its words (rem); with less room the toolbar's labels give way. */
const ROOM_REM = 19;

/**
 * The reminder where the scene has no room for it: in the ride view's top row, between the way back
 * and the tools. Nothing else is ever there, and nothing moves when it comes. If the row has
 * two lines already, the first one has the room; if it is tight, the tools keep only their icons
 * for the moment. Measured without the chip, before anything is painted.
 */
export function ReminderSlot() {
  const active = useAppState((s) => s.live?.reminders?.active ?? null);
  const placed = useInScene();
  const reminder = active && active.seq !== placed ? active : null;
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
      {reminder && <ReminderChip key={reminder.seq} reminder={reminder} place="row" />}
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
