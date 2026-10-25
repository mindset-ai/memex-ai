// spec-592 t-9 — the milestone page's pause and unpause dialogs, opened from the header's
// Pause milestone / Unpause and from Pause them (dec-6). The page already holds the
// milestone read, so the offer comes from it (pauseOffer / unpauseOffer) with no request
// of its own. After the act the page reads the milestone again; the bus's milestone/paused
// and milestone/unpaused events (std-8) refresh every other open view.
//
// FOCUS. The dialog's focus trap hands focus back to its trigger as it unmounts, but some
// triggers are gone once the page re-reads (Pause them, when nothing is left unpaused; Unpause
// on a Done or archived milestone). So after a committed act `onSettled` runs once the dialog
// has unmounted (React runs every unmount cleanup before the next mount effects), and the
// caller moves focus to a target that survives the re-read.

import { useEffect, useRef, useState } from 'react';
import type { MilestoneDetail, MilestonePauseMode } from '../../../../api/milestones';
import { MilestonePauseDialog } from './MilestonePauseDialog';
import { pauseOffer, unpauseOffer } from './pauseOffer';

export interface PauseDialogRequest {
  mode: MilestonePauseMode;
  /** Exactly these start ticked (Pause them); every offered Spec when absent. */
  ticked?: readonly string[];
}

export function usePauseDialog(milestone: MilestoneDetail, onChanged: () => void, onSettled?: () => void) {
  const [request, setRequest] = useState<PauseDialogRequest | null>(null);
  const [settled, setSettled] = useState(0);
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  });

  useEffect(() => {
    if (settled > 0) onSettledRef.current?.();
  }, [settled]);

  const dialog = request ? (
    <MilestonePauseDialog
      mode={request.mode}
      milestone={{ handle: milestone.handle, title: milestone.title }}
      offer={{ status: 'ready', specs: request.mode === 'pause' ? pauseOffer(milestone) : unpauseOffer(milestone) }}
      ticked={request.ticked}
      onClose={() => setRequest(null)}
      onDone={() => {
        setRequest(null);
        setSettled((n) => n + 1);
        onChanged();
      }}
    />
  ) : null;
  return { open: setRequest, dialog };
}
