// spec-590 t-16 — the Plan view's right column, "Specs in order of work" (Design & UX §
// Plan): the tag pill and "the same order as every board"; the Spec search (writers
// only); the server's Build/Verify warning (dec-2, ac-13), computed at read time and
// shown as sent; the placement notices of a join that stood but could not be placed
// (c-35); and the milestone's Specs grouped by phase.
//
// The placement notice is non-blocking (std-53): the Spec did join, so the notice says
// what the server said and can be dismissed; the list refreshes regardless.

import { useState } from 'react';
import type { MilestoneDetail, MilestoneSpecJoined } from '../../../../../api/milestones';
import { TagChip } from '../../../../TagChip';
import { SpecPhaseGroups } from './SpecPhaseGroups';
import { SpecSearch } from './SpecSearch';

export interface SpecsInOrderProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  /** A Spec joined: reload the milestone. */
  onChanged: () => void;
}

export function SpecsInOrder({ milestone, canWrite, onChanged }: SpecsInOrderProps) {
  const [warnings, setWarnings] = useState<string[]>([]);

  const joined = (result: MilestoneSpecJoined) => {
    setWarnings(result.warnings ?? []);
    onChanged();
  };

  return (
    <section className="space-y-3" aria-labelledby="milestone-specs-heading" data-testid="milestone-specs">
      <div className="space-y-1">
        <h2 id="milestone-specs-heading" className="text-base font-semibold text-heading">
          Specs in order of work
        </h2>
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <TagChip tag={milestone.tag} />
          <span>the same order as every board</span>
        </p>
      </div>

      {canWrite && <SpecSearch handle={milestone.handle} onJoined={joined} />}

      {warnings.length > 0 && (
        <div
          role="status"
          data-testid="milestone-placement-warning"
          className="flex items-start justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
        >
          <ul className="space-y-0.5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <button type="button" onClick={() => setWarnings([])} className="flex-none text-muted hover:text-primary">
            Dismiss
          </button>
        </div>
      )}

      {milestone.planWarning && (
        <p
          role="status"
          data-testid="milestone-plan-warning"
          className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
        >
          {milestone.planWarning.text}
        </p>
      )}

      <SpecPhaseGroups specs={milestone.specs} />
    </section>
  );
}
