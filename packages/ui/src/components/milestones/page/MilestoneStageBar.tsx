// spec-590 t-16 — the stage bar: Plan, In progress, Sign off, Done (spec-591 t-10: the
// four stages, and the guide beside the bar, in the shell). It shows where the milestone
// is; it is not navigation — a stage changes only by its own act (Start milestone, Move to
// Sign off, Mark milestone done, Back to In progress, Reopen milestone). The current stage
// carries aria-current="step".

// The stages come from MILESTONE_STAGES, the list the Milestones list's pips read too (t-28).
//
// t-30 item 16: the prototype's slanted (parallelogram) segments, clipped with clip-path.
// The current stage is filled in the accent colour and carries the small line "current
// stage" (Will, 2026-10-22); the others are muted. The line is aria-hidden: aria-current
// already tells a screen reader which step this is.

import { MILESTONE_STAGES, type MilestoneStage } from '../../../api/milestones';

const SEGMENT =
  'min-h-[34px] px-4 py-1.5 text-[11px] font-semibold uppercase leading-none tracking-wider [clip-path:polygon(8px_0,100%_0,calc(100%_-_8px)_100%,0_100%)]';

export function MilestoneStageBar({ stage }: { stage: MilestoneStage }) {
  return (
    <ol aria-label="Stage" data-testid="milestone-stage-bar" className="flex flex-wrap items-stretch gap-1">
      {MILESTONE_STAGES.map(({ key, label }) => {
        const current = key === stage;
        return (
          <li
            key={key}
            aria-current={current ? 'step' : undefined}
            className={`flex flex-col justify-center ${SEGMENT} ${
              current ? 'bg-accent text-on-accent' : 'bg-overlay text-muted'
            }`}
          >
            <span data-testid="milestone-stage-name">{label}</span>
            {current && (
              <span aria-hidden="true" className="mt-0.5 text-[9px] font-normal normal-case tracking-normal opacity-85">
                current stage
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
