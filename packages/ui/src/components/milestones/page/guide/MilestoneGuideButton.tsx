// spec-591 t-10 — the "?" How milestones work button beside the stage bar (Design & UX §
// Stages, everywhere; S19, ac-7, ac-11).
//
// dec-3: the guide opens ONLY when this button is pressed. There is no first-visit
// behaviour, no "seen" flag and no storage, in the browser or on the server: the open
// state is this component's own React state, and the dialog opens on the milestone's
// current stage each time.

import { useState } from 'react';
import type { MilestoneStage } from '../../../../api/milestones';
import { MilestoneGuideDialog } from './MilestoneGuideDialog';
import { MILESTONE_GUIDE_PROSE } from '@memex/shared/scaffold-data';

export function MilestoneGuideButton({ stage }: { stage: MilestoneStage }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="milestone-guide-button"
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/10"
      >
        <span
          aria-hidden="true"
          className="inline-grid h-5 w-5 place-items-center rounded-full border-[1.5px] border-current text-[11px] leading-none"
        >
          ?
        </span>
        {MILESTONE_GUIDE_PROSE.title}
      </button>
      {open && <MilestoneGuideDialog stage={stage} onClose={() => setOpen(false)} />}
    </>
  );
}
