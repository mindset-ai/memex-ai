// spec-590 — THE SEAM FOR t-17. The milestone page's In progress view (Design & UX §
// In progress: fact tiles, the original plan line, Order of work, Scope changes).
//
// t-16 ships this minimal placeholder; t-17 replaces this file WHOLE, keeping the named
// export `MilestoneProgressView` and its props, so the shell (MilestoneShell.tsx) never
// needs editing. The shell renders it whenever the milestone's stage is not Plan.
//
// Until then it shows the original plan's line (never bare, dec-1) and the server's
// facts as text.

import type { MilestoneDetail } from '../../../../api/milestones';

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

export function MilestoneProgressView({ milestone }: MilestoneProgressViewProps) {
  const { facts, originalPlan } = milestone;
  return (
    <div data-testid="milestone-progress-view" className="space-y-3">
      {originalPlan && (
        <p data-testid="milestone-original-plan" className="text-sm text-secondary">
          {originalPlan.text}
        </p>
      )}
      <ul className="space-y-1 text-sm text-primary">
        <li>{`Specs done ${facts.specsDone.text}`}</li>
        <li>{`ACs accepted ${facts.acsAccepted.text}`}</li>
        {facts.scope && <li>{`Scope: ${facts.scope.text}`}</li>}
        <li>{`Target: ${facts.target.label}${facts.target.daysText ? ` · ${facts.target.daysText}` : ''}`}</li>
      </ul>
    </div>
  );
}
