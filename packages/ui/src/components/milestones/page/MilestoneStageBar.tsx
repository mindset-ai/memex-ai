// spec-590 t-16 — the stage bar: Plan, In progress, Sign off, Done (spec-591 t-10: the
// four stages, and the guide beside the bar, in the shell). The stages come from
// MILESTONE_STAGES, the list the Milestones list's pips read too (t-28).
//
// spec-608 t-6 (dec-3): the bar is also navigation. Every stage the milestone has reached
// (index ≤ current) is a tab that opens that stage's view; a later stage is shown but
// disabled. It follows the Spec page's PhaseTabBar MODEL, not its rules (std-51): two
// independent states, CURRENT (where the milestone is: the accent fill, "Current stage",
// aria-current="step") and VIEWED (what the shell shows: aria-selected, and, when it is not
// the current stage, an accent underline and "Viewing"). Clicking only changes the viewed
// stage; it never moves the milestone. A stage changes only by its own act (Start
// milestone, Move to Sign off, Mark milestone done, Back to In progress, Reopen
// milestone).
//
// t-30 item 16: the prototype's slanted (parallelogram) segments, clipped with clip-path.
// spec-608 dec-5: stage names at 13px; the second line at 11px with no opacity reduction,
// in the segment's own ink (on-accent on the fill; text-on-accent was checked against the
// accent in both themes, index.css). The second line is aria-hidden: aria-current and
// aria-selected already say which stage is current and which is shown.

import { useRef } from 'react';
import { MILESTONE_STAGES, type MilestoneStage } from '../../../api/milestones';

const STAGE_KEYS: readonly MilestoneStage[] = MILESTONE_STAGES.map((s) => s.key);

/** The reached-stage rule (dec-3): a milestone can open every stage up to its own. */
function isReached(stage: MilestoneStage, candidate: MilestoneStage): boolean {
  return STAGE_KEYS.indexOf(candidate) <= STAGE_KEYS.indexOf(stage);
}

const SEGMENT =
  'relative flex min-h-[38px] flex-col justify-center px-4 py-1.5 text-left text-[13px] font-semibold uppercase leading-none tracking-wider transition-colors [clip-path:polygon(8px_0,100%_0,calc(100%_-_8px)_100%,0_100%)]';

/** The underline a viewed, non-current stage wears: the accent token, inside the clipped
 *  segment (std-49: the shipped token layer, never the raw channel). */
const VIEWING_UNDERLINE = 'shadow-[inset_0_-2px_0_var(--color-accent)]';

/** The tabpanel the shell renders the viewed stage into. */
export const STAGE_PANEL_ID = 'milestone-stage-panel';

/** A stage's tab id, which labels the tabpanel while that stage is viewed. */
export function stageTabId(stage: MilestoneStage): string {
  return `milestone-stage-tab-${stage}`;
}

// bg-overlay is a baked token, so it takes no /alpha (index.css): a later stage is told
// apart by its muted ink and the not-allowed cursor, on the same fill.
function segmentLook(current: boolean, viewing: boolean, reached: boolean): string {
  if (current) return 'bg-accent text-on-accent';
  if (viewing) return `bg-overlay text-heading ${VIEWING_UNDERLINE}`;
  if (reached) return 'cursor-pointer bg-overlay text-secondary hover:text-heading';
  return 'cursor-not-allowed bg-overlay text-muted';
}

export interface MilestoneStageBarProps {
  /** The milestone's stage: the filled, aria-current one. */
  stage: MilestoneStage;
  /** The stage whose view the shell shows. */
  viewed: MilestoneStage;
  /** Open a reached stage's view. Never moves the milestone. */
  onView: (stage: MilestoneStage) => void;
}

export function MilestoneStageBar({ stage, viewed, onView }: MilestoneStageBarProps) {
  const refs = useRef<Partial<Record<MilestoneStage, HTMLButtonElement | null>>>({});
  const reached = STAGE_KEYS.filter((key) => isReached(stage, key));

  // Roving keys as in PhaseTabBar, over the reached stages only.
  function onKeyDown(e: React.KeyboardEvent, key: MilestoneStage) {
    const i = reached.indexOf(key);
    const last = reached.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? Math.min(i + 1, last)
        : e.key === 'ArrowLeft'
          ? Math.max(i - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    const target = reached[next];
    if (target === key) return;
    onView(target);
    refs.current[target]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Milestone stage"
      data-testid="milestone-stage-bar"
      className="flex flex-wrap items-stretch gap-1"
    >
      {MILESTONE_STAGES.map(({ key, label }) => {
        const current = key === stage;
        const viewing = key === viewed;
        const open = isReached(stage, key);
        return (
          <button
            key={key}
            ref={(el) => {
              refs.current[key] = el;
            }}
            type="button"
            role="tab"
            id={stageTabId(key)}
            aria-controls={STAGE_PANEL_ID}
            aria-selected={viewing}
            aria-current={current ? 'step' : undefined}
            data-stage={key}
            data-viewing={viewing && !current ? 'true' : undefined}
            disabled={!open}
            tabIndex={viewing ? 0 : -1}
            onClick={() => onView(key)}
            onKeyDown={(e) => onKeyDown(e, key)}
            className={`${SEGMENT} ${segmentLook(current, viewing, open)}`}
          >
            <span data-testid="milestone-stage-name">{label}</span>
            {current && (
              <span aria-hidden="true" className="mt-1 text-[11px] font-medium normal-case tracking-normal">
                Current stage
              </span>
            )}
            {viewing && !current && (
              <span aria-hidden="true" className="mt-1 text-[11px] font-medium normal-case tracking-normal">
                Viewing
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
