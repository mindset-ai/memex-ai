// spec-590 t-16 — the milestone page's shell: the title, Open on board, the header, the
// stage bar, and the stage's view. Plan → the Plan view (t-16). Any other stage → the
// In progress view, `progress/MilestoneProgressView` — the seam t-17 fills by replacing
// that one file, so this shell never changes for it.
//
// No Assistant tab (dec-7, ac-20): the milestone assistant is a later Spec.

import { Link } from 'react-router-dom';
import type { MilestoneDetail } from '../../../api/milestones';
import { PageHeader } from '../../PageHeader';
import { MilestoneHeader } from './MilestoneHeader';
import { MilestoneStageBar } from './MilestoneStageBar';
import { boardUrlForTag } from './milestoneLinks';
import { MilestonePlanView } from './plan/MilestonePlanView';
import type { NewNeedSection } from './plan/need/NeedSections';
import { MilestoneProgressView } from './progress/MilestoneProgressView';

export interface MilestoneShellProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  /** Reload the milestone after a write. */
  onChanged: () => void;
  /** Pause live refetches; returns the release (for the In progress view's drags). */
  hold: () => () => void;
  /** Writes a new need section; the Plan view's chips show only when it is given. */
  onAddSection?: (section: NewNeedSection) => Promise<void>;
  /** A background refetch failed; the milestone shown is the last one loaded. */
  refreshError?: string | null;
}

export function MilestoneShell({
  milestone,
  canWrite,
  onChanged,
  hold,
  onAddSection,
  refreshError = null,
}: MilestoneShellProps) {
  const openOnBoard = (
    <Link
      to={boardUrlForTag(milestone.tag)}
      data-testid="milestone-open-on-board"
      className="text-sm font-medium text-accent hover:underline"
    >
      Open on board
    </Link>
  );

  return (
    <div className="max-w-6xl mx-auto px-6 py-6 space-y-6" data-testid="milestone-page">
      <PageHeader title={milestone.title} actions={openOnBoard} />
      {refreshError && (
        <div
          role="status"
          data-testid="milestone-refresh-error"
          className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
        >
          <span>{`Couldn't refresh this milestone, so it may be out of date. ${refreshError}`}</span>
          <button type="button" onClick={onChanged} className="flex-none font-medium text-accent hover:underline">
            Try again
          </button>
        </div>
      )}
      <MilestoneHeader milestone={milestone} canWrite={canWrite} onChanged={onChanged} />
      <MilestoneStageBar stage={milestone.stage} />
      {milestone.stage === 'plan' ? (
        <MilestonePlanView
          milestone={milestone}
          canWrite={canWrite}
          onChanged={onChanged}
          onAddSection={onAddSection}
        />
      ) : (
        <MilestoneProgressView milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={hold} />
      )}
    </div>
  );
}
