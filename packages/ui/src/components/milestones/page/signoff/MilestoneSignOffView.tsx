// spec-591 t-10 — the milestone page's Sign off view: a PLACEHOLDER seam. t-11 fills it by
// replacing this one file, so the shell (MilestoneShell.tsx) never changes for it (the
// pattern spec-590 t-16/t-17 used for the In progress view).
//
// Props (stable; t-11 keeps them):
//   milestone  MilestoneDetail — the whole milestone as the REST read returned it.
//   signOff    MilestoneSignOffView — `milestone.signOff`, never null here: the shell
//              renders this view only in Sign off, when the read carries it.
//   canWrite   the visitor may write to this Memex (std-4); false → no write affordances.
//   onChanged  reload the milestone after a write.
//   hold       pause the page's live refetches; returns the release (as the In progress
//              view's drags use it).
//
// Until t-11 lands it shows the callout's words, as the server wrote them.

import type { MilestoneDetail, MilestoneSignOffView as SignOffData } from '../../../../api/milestones';

export interface MilestoneSignOffViewProps {
  milestone: MilestoneDetail;
  signOff: SignOffData;
  canWrite: boolean;
  onChanged: () => void;
  hold: () => () => void;
}

export function MilestoneSignOffView({ signOff }: MilestoneSignOffViewProps) {
  return (
    <div data-testid="milestone-signoff-view" className="space-y-1 rounded-lg border border-edge-subtle px-3.5 py-2.5 text-sm">
      <p>
        <strong className="font-semibold text-heading">{signOff.callout.title}</strong> {signOff.callout.body}
      </p>
      {signOff.callout.advisory && <p className="text-xs text-muted">{signOff.callout.advisory}</p>}
    </div>
  );
}
