// spec-590 t-28 — a milestone's stage on a list row: one pip per stage, filled up to the
// current one, with the stage's label under it. Lifted out of MilestoneRow by spec-599 t-4
// so the Archived tab's rows draw the stage the same way (dec-4: the Priorities list's pips
// and label, never a pill).

import { milestoneStageLabel } from '@memex/shared';
import { MILESTONE_STAGES, type MilestoneStage } from '../../../api/milestones';

/**
 * One pip per stage in MILESTONE_STAGES (the stage bar's list), filled up to the current
 * stage (t-28 item 5). Decorative: the stage label beside it says the same in words.
 */
function StagePips({ stage }: { stage: MilestoneStage }) {
  const current = MILESTONE_STAGES.findIndex((s) => s.key === stage);
  return (
    <span aria-hidden="true" className="inline-flex gap-[3px]" data-testid="milestone-stage-pips">
      {MILESTONE_STAGES.map((s, i) => (
        <span
          key={s.key}
          data-testid="milestone-stage-pip"
          data-filled={i <= current ? 'true' : 'false'}
          className={`h-1 w-3.5 rounded-sm ${i <= current ? 'bg-accent' : 'bg-edge-strong'}`}
        />
      ))}
    </span>
  );
}

/** The pips over the stage's label. */
export function StageCell({ stage }: { stage: MilestoneStage }) {
  return (
    <span className="flex flex-col gap-1">
      <StagePips stage={stage} />
      <span className="text-xs text-secondary" data-testid="milestone-row-stage">
        {milestoneStageLabel(stage)}
      </span>
    </span>
  );
}
