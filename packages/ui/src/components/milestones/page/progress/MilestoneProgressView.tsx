// spec-590 t-17 — the milestone page's In progress view (Design & UX § In progress; S10,
// S11, S12, S15): the fact tiles, the original plan line, Order of work and Scope
// changes. The shell (MilestoneShell.tsx) renders it for any stage other than Plan. The
// days-to-target / Overdue pill beside the title is the shell header's
// (`milestone-header-status`), not repeated here. Not here: the burn-up (spec-592).
//
// Every fact and the original plan line are the server's text (t-7), shown as sent.
// The view reads nothing on its own except the history's further pages; it re-reads the
// milestone through `onChanged` after a write, and when Specs are reordered elsewhere
// (usePlacementRefresh). `hold` pauses the shell's live refetches while an Order of work
// move is in flight; it is optional until the shell passes it (t-16 follow-up).

import type { MilestoneDetail } from '../../../../api/milestones';
import { FactTiles } from './facts/FactTiles';
import { OriginalPlanLine } from './facts/OriginalPlanLine';
import { OrderOfWork } from './order/OrderOfWork';
import { ScopeChanges } from './scope/ScopeChanges';
import { usePlacementRefresh } from './usePlacementRefresh';

export interface MilestoneProgressViewProps {
  milestone: MilestoneDetail;
  /** The visitor may write to this Memex (std-4); false → no write affordances. */
  canWrite: boolean;
  /** Reload the milestone after a write. */
  onChanged: () => void;
  /** Hold the page's live refetches; returns the release. */
  hold?: () => () => void;
}

export function MilestoneProgressView({ milestone, canWrite, onChanged, hold }: MilestoneProgressViewProps) {
  const placement = usePlacementRefresh(onChanged, hold);
  return (
    <div data-testid="milestone-progress-view" className="space-y-6">
      <div className="space-y-2">
        <FactTiles facts={milestone.facts} />
        <OriginalPlanLine plan={milestone.originalPlan} />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <OrderOfWork milestone={milestone} canWrite={canWrite} onChanged={placement.reload} hold={placement.hold} />
        <ScopeChanges milestone={milestone} canWrite={canWrite} onChanged={onChanged} />
      </div>
    </div>
  );
}
