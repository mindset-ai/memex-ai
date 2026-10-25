// spec-592 t-9 — the pause / unpause dialog opened from a Milestones row's ⋯ menu. The list
// row carries no Spec list, so the dialog fetches the milestone's detail for its offer (one
// read, only when the dialog opens — Design & UX § Pausing a milestone). After the act the
// list refreshes itself on the bus's milestone/paused | unpaused event (useMilestoneList, std-8).

import { useEffect, useState } from 'react';
import { fetchMilestone, type MilestonePauseMode } from '../../../../api/milestones';
import { messageOf } from '../messageOf';
import { MilestonePauseDialog, type SpecOffer } from './MilestonePauseDialog';
import { pauseOffer, unpauseOffer } from './pauseOffer';

export interface RowPauseDialogProps {
  mode: MilestonePauseMode;
  milestone: { handle: string; title: string };
  onClose: () => void;
}

export function RowPauseDialog({ mode, milestone, onClose }: RowPauseDialogProps) {
  const [offer, setOffer] = useState<SpecOffer>({ status: 'loading' });
  const { handle } = milestone;

  useEffect(() => {
    let live = true;
    fetchMilestone(handle)
      .then((detail) => {
        if (live) setOffer({ status: 'ready', specs: mode === 'pause' ? pauseOffer(detail) : unpauseOffer(detail) });
      })
      .catch((err: unknown) => {
        if (live) setOffer({ status: 'error', message: messageOf(err, 'Could not load its Specs.') });
      });
    return () => {
      live = false;
    };
  }, [handle, mode]);

  return <MilestonePauseDialog mode={mode} milestone={milestone} offer={offer} onClose={onClose} onDone={onClose} />;
}
