// spec-590 t-16 — the stage bar: Plan, In progress (spec-591 adds Sign off and Done, and
// the guide beside the bar). It shows where the milestone is; it is not navigation —
// a stage changes only by Start milestone. The current stage carries aria-current="step".

// The stages come from MILESTONE_STAGES, the list the Milestones list's pips read too (t-28).

import { MILESTONE_STAGES, type MilestoneStage } from '../../../api/milestones';

export function MilestoneStageBar({ stage }: { stage: MilestoneStage }) {
  return (
    <ol aria-label="Stage" data-testid="milestone-stage-bar" className="flex items-center gap-1 text-xs font-medium">
      {MILESTONE_STAGES.map(({ key, label }) => {
        const current = key === stage;
        return (
          <li
            key={key}
            aria-current={current ? 'step' : undefined}
            className={`rounded-full px-3 py-1 ${
              current ? 'bg-accent/15 text-accent' : 'bg-overlay text-muted'
            }`}
          >
            {label}
          </li>
        );
      })}
    </ol>
  );
}
