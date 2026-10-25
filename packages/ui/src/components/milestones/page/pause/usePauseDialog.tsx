// spec-592 t-9 — the milestone page's pause and unpause dialogs, opened from the header's
// Pause milestone / Unpause and from Pause them (dec-6). The page already holds the
// milestone read, so the offer comes from it (pauseOffer / unpauseOffer) with no request
// of its own. After the act the page reads the milestone again; the bus's milestone/paused
// and milestone/unpaused events (std-8) refresh every other open view.

import { useState } from 'react';
import type { MilestoneDetail, MilestonePauseMode } from '../../../../api/milestones';
import { MilestonePauseDialog } from './MilestonePauseDialog';
import { pauseOffer, unpauseOffer } from './pauseOffer';

export interface PauseDialogRequest {
  mode: MilestonePauseMode;
  /** Exactly these start ticked (Pause them); every offered Spec when absent. */
  ticked?: readonly string[];
}

export function usePauseDialog(milestone: MilestoneDetail, onChanged: () => void) {
  const [request, setRequest] = useState<PauseDialogRequest | null>(null);
  const dialog = request ? (
    <MilestonePauseDialog
      mode={request.mode}
      milestone={{ handle: milestone.handle, title: milestone.title }}
      offer={{ status: 'ready', specs: request.mode === 'pause' ? pauseOffer(milestone) : unpauseOffer(milestone) }}
      ticked={request.ticked}
      onClose={() => setRequest(null)}
      onDone={() => {
        setRequest(null);
        onChanged();
      }}
    />
  ) : null;
  return { open: setRequest, dialog };
}
