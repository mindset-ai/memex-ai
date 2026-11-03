// spec-590 t-17 — the milestone page's In progress view (Design & UX § In progress; S10,
// S11, S12, S15): the fact tiles, the original plan line, Order of work and Scope
// changes. The shell (MilestoneShell.tsx) renders it for In progress (spec-591 gives Sign
// off and Done views of their own). spec-591 t-10 puts the advance strip, with Move to
// Sign off, above the fact tiles (MoveToSignOffStrip). The
// days-to-target / Overdue pill beside the title is the shell header's
// (`milestone-header-status`), not repeated here.
//
// spec-592 t-7: the burn-up sits below the fact tiles and above Order of work (Design &
// UX § Burn-up). It is read here, for an In progress milestone only, and read again with
// every fresh milestone read the page makes on its bus events (MilestoneBurnupPanel), so
// no other stage and never the Milestones list reads it (ac-15).
//
// spec-591 t-12: Milestone acceptance shows here too, so covering Specs and evidence keep
// gathering while the work is built (s-2). t-24 (issue-6): it sits in the left column,
// directly under Order of work, the work it is evidence of; Scope changes stays alone in
// the right column. On narrow screens the grid is one column, so the DOM order is the
// reading order: Order of work, Milestone acceptance, Scope changes.
//
// Every fact and the original plan line are the server's text (t-7), shown as sent.
// The view reads nothing on its own except the history's further pages; it re-reads the
// milestone through `onChanged` after a write, and when Specs are reordered elsewhere
// (usePlacementRefresh). `hold` pauses the shell's live refetches while an Order of work
// move is in flight. Member Specs' document changes are the shell's to refetch.
//
// spec-593 t-5: the "N changes need a reason" banner sits at the very top; its "Show them"
// is handed to Scope changes (useShowPending).
//
// spec-599 t-4 (dec-4): for an ARCHIVED milestone in In progress or Sign off, the Target
// tile reads the burn-up's server words ("Archived n days before target"), so the view
// holds the one burn-up read and hands it to both the chart and the tile; a failed read
// leaves the tile a Try again. Nothing live-only shows while archived (std-34): no reasons
// banner and no advance strip, since neither can be acted on until a restore.

import type { MilestoneDetail } from '../../../../api/milestones';
import { useAuth } from '../../../AuthContext';
import { MilestoneAcs } from '../plan/acs/MilestoneAcs';
import { MilestoneBurnupPanel } from './burnup/MilestoneBurnupPanel';
import { useMilestoneBurnup, type MilestoneBurnupLoad } from './burnup/useMilestoneBurnup';
import { FactTiles } from './facts/FactTiles';
import { OriginalPlanLine } from './facts/OriginalPlanLine';
import { MoveToSignOffStrip } from './MoveToSignOffStrip';
import { OrderOfWork } from './order/OrderOfWork';
import { ReasonsBanner, useShowPending } from './scope/ReasonsBanner';
import { ScopeChanges } from './scope/ScopeChanges';
import { usePlacementRefresh } from './usePlacementRefresh';

export interface MilestoneProgressViewProps {
  milestone: MilestoneDetail;
  /** The visitor may write to this Memex (std-4); false → no write affordances. */
  canWrite: boolean;
  /** Reload the milestone after a write (coalesced with the stream's echo of it). */
  onChanged: () => void;
  /**
   * Pause the page's live refetches (e.g. while a drag in Order of work is in flight) —
   * returns the release; a release catches up once on anything missed.
   */
  hold: () => () => void;
}

/** The archived Target tile: its words once the burn-up is read, or a retry if the read failed. */
function archivedTarget(load: MilestoneBurnupLoad) {
  const { state, retry } = load;
  return {
    targetText: state.status === 'ready' ? (state.burnup.archived?.targetText ?? null) : null,
    onRetry: state.status === 'error' ? retry : null,
  };
}

export function MilestoneProgressView({ milestone, canWrite, onChanged, hold }: MilestoneProgressViewProps) {
  const placement = usePlacementRefresh(onChanged, hold);
  const showsBurnup = milestone.stage === 'in_progress';
  // dec-4: In progress and Sign off: an archive stops the clock, and the tile says how it stood.
  const archivedTile = Boolean(milestone.archived) && (milestone.stage === 'in_progress' || milestone.stage === 'sign_off');
  // The milestone object is the read's version: a page refetch re-reads the burn-up.
  const burnup = useMilestoneBurnup(milestone.handle, milestone, showsBurnup || archivedTile);
  const archived = Boolean(milestone.archived);
  const { user } = useAuth();
  const show = useShowPending();
  return (
    <div data-testid="milestone-progress-view" className="space-y-6">
      {!archived && <ReasonsBanner count={milestone.pendingReasonCount} stage={milestone.stage} onShow={show.request} />}
      {milestone.stage === 'in_progress' && !archived && (
        <MoveToSignOffStrip handle={milestone.handle} canWrite={canWrite} onChanged={onChanged} />
      )}
      <div className="space-y-2">
        <FactTiles facts={milestone.facts} archived={archivedTile ? archivedTarget(burnup) : null} />
        <OriginalPlanLine plan={milestone.originalPlan} />
      </div>
      {showsBurnup && <MilestoneBurnupPanel load={burnup} />}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <OrderOfWork milestone={milestone} canWrite={canWrite} onChanged={placement.reload} hold={placement.hold} />
          <MilestoneAcs
            handle={milestone.handle}
            acs={milestone.acs}
            removedAcs={milestone.removedAcs}
            canWrite={canWrite}
            onChanged={onChanged}
            stage={milestone.stage}
            specs={milestone.specs}
            currentUserId={user?.id ?? null}
          />
        </div>
        <div className="min-w-0">
          <ScopeChanges
            milestone={milestone}
            canWrite={canWrite}
            onChanged={onChanged}
            showPending={show.requested}
            onPendingShown={show.done}
          />
        </div>
      </div>
    </div>
  );
}
