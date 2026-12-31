/** Drafting and the simulated groups (docs/drafting.md): what the ride view and Settings show. */
import type { DraftLive, PassingGroupLive } from '../../../shared/drafting';
import {
  DRAFT_SHOWN,
  GROUPS_SWITCH_KEY,
  TURN_KEY,
  draftText,
  groupCard,
  stay,
} from '../../../shared/drafting';
import type { PromptChoice } from '../../../shared/prompt';
import type { EventFrequency } from '../../../shared/rideEvents';
import { EVENT_FREQUENCIES } from '../../../shared/rideEvents';
import { groupsOnIn, groupsPossible } from '../appStore';
import type { RideDraftSummary } from '../rideSummary';
import { SelectField, Toggle } from './fields';
import { formatDistance } from './format';
import { useApp, useAppState } from './hooks';
import type { CardHints } from './PromptUi';
import { NO_CONTROLLER, PadArrow, PromptHint, useCardHints } from './PromptUi';

/** Wheel to wheel: one rider, two or three, by the size of the group. */
function GroupGlyph({ size, side = false }: { size: number; side?: boolean }) {
  const n = Math.min(3, Math.max(1, size));
  const at = n === 1 ? [24] : n === 2 ? [15, 33] : [10, 24, 38];
  return (
    <svg viewBox="0 0 48 48" className="ev-icon" aria-hidden="true">
      {at.map((x, i) => (
        <g key={x} opacity={side && i === 0 ? 0.45 : 1}>
          <circle cx={x} cy="13" r="4.4" fill="currentColor" />
          <path d={`M${x - 5.6} 32c-.8-8.6 1.4-13 5.6-13s6.4 4.4 5.6 13z`} className="grp-jersey" />
          <path d={`M${x} 32v9`} stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  );
}

/** The card over the scene, in the look (and the place) of the quick events' one. */
export function GroupCard({
  group: g,
  drafted,
  onTurn,
  hints = NO_CONTROLLER,
  choice = null,
}: {
  group: PassingGroupLive;
  drafted: boolean;
  onTurn: (yes: boolean) => void;
  hints?: CardHints;
  /** The highlighted answer, while this card is the active prompt. */
  choice?: PromptChoice | null;
}) {
  const card = groupCard(g, drafted);
  if (!card) return null;
  const asked = g.turn?.phase === 'asked';
  return (
    <div
      className={`ev-card grp-card is-${card.tone}`}
      data-testid="group-card"
      data-kind={g.kind}
      data-phase={g.phase}
      data-turn={g.turn?.phase ?? ''}
      role="status"
    >
      <span className="ev-badge">
        <GroupGlyph size={g.riders.length} />
      </span>
      <span className="ev-text">
        <strong className="ev-title">
          {asked ? (
            <>
              Your turn<span className="grp-long"> at the front</span>?
            </>
          ) : (
            card.title
          )}
        </strong>
        <span className="ev-line">{card.line}</span>
        {asked && (
          <span className="grp-answers" data-choice={choice ?? undefined}>
            <PadArrow to="left" />
            <button
              type="button"
              className={`ev-dodge grp-yes${choice === 'yes' ? ' is-picked' : ''}`}
              data-testid="group-turn-yes"
              aria-keyshortcuts={TURN_KEY}
              title={`Take a turn at the front (${TURN_KEY})`}
              onClick={() => onTurn(true)}
            >
              Take it
              <PromptHint hints={hints} pad="A" keyName={TURN_KEY} applies={choice !== 'no'} />
            </button>
            <button
              type="button"
              className={`ev-dodge grp-no${choice === 'no' ? ' is-picked' : ''}`}
              data-testid="group-turn-no"
              aria-keyshortcuts="Escape"
              onClick={() => onTurn(false)}
            >
              Not now
              <PromptHint hints={hints} pad={choice === 'no' ? 'A' : 'B'} keyName="Esc" />
            </button>
            <PadArrow to="right" />
          </span>
        )}
      </span>
    </div>
  );
}

/** "Draft −24 % · 31 W": who sits on a wheel sees what it is worth. */
export function DraftChip({ draft }: { draft: DraftLive }) {
  if (draft.outOfLine && draft.saving < DRAFT_SHOWN)
    return (
      <div className="draft-chip is-beside" data-testid="draft-chip" data-state="beside">
        Steer into line for the draft
      </div>
    );
  if (draft.saving < DRAFT_SHOWN) return null;
  return (
    <div
      className="draft-chip"
      data-testid="draft-chip"
      data-state="in"
      data-saving={draft.saving}
      title="Air drag and power saved behind the rider ahead"
    >
      <svg viewBox="0 0 20 12" width="18" height="11" aria-hidden="true" fill="none">
        <path
          d="M1 2h9M1 6h13M1 10h9"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
      {draftText(draft)}
      {draft.savedW > 0 && <span className="draft-watts">{`${draft.savedW} W saved`}</span>}
    </div>
  );
}

export function DraftingHud() {
  const app = useApp();
  const group = useAppState((s) => s.live?.passing?.active ?? null);
  const draft = useAppState((s) => s.live?.draft ?? null);
  const hints = useCardHints('turn');
  const choice = useAppState((s) => (s.live?.prompt?.id === 'turn' ? s.live.prompt.choice : null));
  return (
    <>
      {draft && <DraftChip draft={draft} />}
      {group && (
        <GroupCard
          group={group}
          drafted={(draft?.saving ?? 0) >= DRAFT_SHOWN}
          onTurn={(yes) => void app.answerTurn(yes)}
          hints={hints}
          choice={choice}
        />
      )}
    </>
  );
}

/** In the ride view's toolbar: simulated groups on or off for this ride. */
export function GroupsTool() {
  const app = useApp();
  const possible = useAppState(groupsPossible);
  const on = useAppState(groupsOnIn);
  if (!possible) return null;
  return (
    <button
      type="button"
      className="tool"
      data-testid="groups-tool"
      aria-pressed={on}
      aria-keyshortcuts={GROUPS_SWITCH_KEY}
      title={`Simulated groups ${on ? 'off' : 'on'} for this ride (${GROUPS_SWITCH_KEY})`}
      onClick={() => app.toggleGroups()}
    >
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none">
        <circle cx="6.5" cy="6" r="2.3" fill="currentColor" />
        <circle cx="13.5" cy="6" r="2.3" fill="currentColor" />
        <path
          d="M3 16c0-4 1-6.5 3.5-6.500S10 12 10 16zm7 0c0-4 1-6.5 3.5-6.500S17 12 17 16z"
          fill="currentColor"
        />
        {!on && <path d="m3 3 14 14" stroke="currentColor" strokeWidth="1.8" />}
      </svg>
      <span className="tool-label">{on ? 'Groups' : 'Groups off'}</span>
    </button>
  );
}

/** On the start screen: simulated groups in this ride. */
export function GroupsToggle({ disabled, ftpTest }: { disabled: boolean; ftpTest: boolean }) {
  const app = useApp();
  const drafting = useAppState((s) => s.settings?.drafting ?? null);
  const on = useAppState(groupsOnIn);
  const workout = useAppState((s) => s.selectedWorkoutId !== null);
  const inGroup = useAppState((s) => !!s.live?.group);
  if (!drafting || ftpTest) return null;
  const off = !drafting.enabled || drafting.groups === 'off';
  return (
    <div className="start-wind" data-testid="start-groups">
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="start-groups-toggle"
          checked={on && !inGroup}
          disabled={disabled || off || inGroup}
          onChange={(e) => app.setGroupsForRide(e.currentTarget.checked)}
        />{' '}
        Simulated groups come by
      </label>
      <p className="hint" data-testid="start-groups-hint">
        {off
          ? 'Switched off in Settings.'
          : inGroup
            ? 'Not in a ride with others.'
            : workout
              ? on
                ? 'Only where the workout sets no target. For this ride only.'
                : 'None in a workout unless you want them.'
              : on
                ? `Hang on and ride in their draft, or let them go. ${GROUPS_SWITCH_KEY} switches them off.`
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

/** Settings → Drafting. */
export function DraftingSettingsSection() {
  const app = useApp();
  const d = useAppState((s) => s.settings?.drafting ?? null);
  if (!d) return null;
  const set = (drafting: Partial<typeof d>): void => void app.updateSettings({ drafting });
  return (
    <section
      className="settings-section"
      aria-labelledby="set-drafting"
      data-testid="settings-drafting"
    >
      <h2 id="set-drafting" className="section-title section-head">
        Drafting
      </h2>
      <div className="card rows">
        <Toggle
          label="Drafting"
          testId="settings-drafting-enabled"
          checked={d.enabled}
          hint="Close behind another rider there is less air drag: you ride faster and the trainer gets lighter."
          onChange={(enabled) => set({ enabled })}
        />
        <SelectField
          label="Simulated groups"
          testId="settings-drafting-groups"
          value={d.groups}
          disabled={!d.enabled}
          options={EVENT_FREQUENCIES.map((f) => ({ id: f, label: FREQUENCY_LABEL[f] }))}
          hint="Rare: every 15 to 25 minutes. Normal: every 7 to 13. Often: every 3 to 6."
          onChange={(groups) => set({ groups })}
        />
        <Toggle
          label="Groups may ask for a turn at the front"
          testId="settings-drafting-turns"
          checked={d.turns}
          disabled={!d.enabled || d.groups === 'off'}
          onChange={(turns) => set({ turns })}
        />
        <Toggle
          label="Draft behind your ghost"
          testId="settings-drafting-ghost"
          checked={d.ghost}
          disabled={!d.enabled}
          hint="Off: the ghost is only raced."
          onChange={(ghost) => set({ ghost })}
        />
      </div>
      <p className="hint section-foot">
        A ride in which a draft helped is marked “with drafting”, and its route times are only
        compared with others like it. The groups are simulated on this computer: nobody else sees
        them, and they stay away from rides with others, FTP tests and workout steps with a target.
      </p>
    </section>
  );
}

/** In the summary: the mark and what the draft was. */
export function SummaryDrafting({ drafting: d }: { drafting: RideDraftSummary }) {
  return (
    <p className="hint summary-events" data-testid="summary-drafting">
      <strong>With drafting</strong>
      {` · ${stay(d.timeS)} and ${formatDistance(d.distanceM)} in the draft`}
      {(d.joined ?? 0) > 0 && ` · ${d.joined === 1 ? 'one group' : `${d.joined} groups`} joined`}
      {(d.pulls ?? 0) > 0 && ` · ${d.pulls === 1 ? 'one turn' : `${d.pulls} turns`} at the front`}
    </p>
  );
}
