// spec-591 t-10 — the milestone page's Done view (the record page): a PLACEHOLDER seam.
// t-13 fills it by replacing this one file, so the shell (MilestoneShell.tsx) never
// changes for it (the pattern spec-590 t-16/t-17 used for the In progress view).
//
// Props (stable; t-13 keeps them):
//   milestone  MilestoneDetail — the whole milestone as the REST read returned it.
//   done       MilestoneDoneView — `milestone.done`, never null here: the shell renders
//              this view only in Done, when the read carries it.
//   canWrite   the visitor may write to this Memex (std-4); false → no write affordances
//              (no Reopen milestone).
//   onChanged  reload the milestone after a write (e.g. after Reopen).
//
// Reopen milestone is `StageReasonButton` with move="reopen", from ../stage/StageReasonDialog.
// Until t-13 lands it shows the headline and the sub-line, as the server wrote them.

import type { MilestoneDetail, MilestoneDoneView as DoneData } from '../../../../api/milestones';

export interface MilestoneDoneViewProps {
  milestone: MilestoneDetail;
  done: DoneData;
  canWrite: boolean;
  onChanged: () => void;
}

export function MilestoneDoneView({ done }: MilestoneDoneViewProps) {
  return (
    <div data-testid="milestone-done-view" className="space-y-1">
      <p className="text-base font-semibold text-heading">{done.headline}</p>
      <p className="text-sm text-secondary">{done.subline}</p>
    </div>
  );
}
