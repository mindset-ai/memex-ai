// spec-590 t-16 — the Plan view's right column, "Specs in order of work" (Design & UX §
// Plan): the tag pill and "the same order as every board"; the Spec search (writers
// only); the server's Build/Verify warning (dec-2, ac-13), computed at read time and
// shown as sent; the placement notice of a join that stood but could not be placed
// (c-35); and the milestone's Specs grouped by phase.
//
// The placement notice is non-blocking (std-53): the Spec did join, so the notice can be
// dismissed and the list refreshes regardless. It is the page's own human copy, not the
// server's warning text, which is written for an agent and names an MCP verb (std-34):
// any warning on a join is the placement one.

import { useState } from 'react';
import type { MilestoneDetail, MilestoneSpecJoined } from '../../../../../api/milestones';
import { TagChip } from '../../../../TagChip';
import { SectionHeading } from '../../SectionHeading';
import { SpecPhaseGroups } from './SpecPhaseGroups';
import { SpecSearch } from './SpecSearch';

/** What a person reads when a join stood but its placement did not. */
function placementNotice(specHandle: string): string {
  return `${specHandle} was added, but it couldn't be placed after the milestone's last Spec. Drag it into place on the board.`;
}

export interface SpecsInOrderProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  /** A Spec joined: reload the milestone. */
  onChanged: () => void;
}

export function SpecsInOrder({ milestone, canWrite, onChanged }: SpecsInOrderProps) {
  const [notice, setNotice] = useState<string | null>(null);

  const joined = (result: MilestoneSpecJoined) => {
    setNotice((result.warnings?.length ?? 0) > 0 ? placementNotice(result.spec.handle) : null);
    onChanged();
  };

  return (
    <section className="space-y-3" aria-labelledby="milestone-specs-heading" data-testid="milestone-specs">
      <SectionHeading
        id="milestone-specs-heading"
        helperTestId="milestone-specs-helper"
        helper={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>Tag</span> <TagChip tag={milestone.tag} /> <span>· the same order as every board.</span>
          </span>
        }
      >
        Specs in order of work
      </SectionHeading>

      {canWrite && <SpecSearch handle={milestone.handle} onJoined={joined} />}

      {notice && (
        <div
          role="status"
          data-testid="milestone-placement-warning"
          className="flex items-start justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
        >
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="flex-none text-muted hover:text-primary">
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
