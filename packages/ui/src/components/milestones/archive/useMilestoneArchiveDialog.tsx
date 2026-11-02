// spec-599 t-4 — opening the milestone Archive / Restore dialog from a menu item or a
// button, and moving focus once the act is done.
//
// FOCUS. The dialog's focus trap hands focus back to its trigger as it unmounts, but the
// trigger is usually gone after the re-read: a Priorities row's ⋯ menu once its milestone is
// archived, an Archived row's Restore once it is restored, the page header's ⋯ menu once the
// page turns read-only, the banner's Restore once the page is live. So after a committed act
// `onSettled` runs once the dialog has unmounted (React runs every unmount cleanup before
// the next mount effects), with the act and what was asked, and the caller moves focus to
// a target that survives the re-read (as usePauseDialog does).

import { useEffect, useRef, useState } from 'react';
import { MilestoneArchiveDialog, type MilestoneArchiveAct, type MilestoneArchiveRequest } from './MilestoneArchiveDialog';

export interface ArchiveSettled {
  request: MilestoneArchiveRequest;
  act: MilestoneArchiveAct;
}

export function useMilestoneArchiveDialog(onChanged: () => void, onSettled?: (settled: ArchiveSettled) => void) {
  const [request, setRequest] = useState<MilestoneArchiveRequest | null>(null);
  const [settled, setSettled] = useState<ArchiveSettled | null>(null);
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  });

  useEffect(() => {
    if (settled) onSettledRef.current?.(settled);
  }, [settled]);

  const dialog = request ? (
    <MilestoneArchiveDialog
      request={request}
      onClose={() => setRequest(null)}
      onDone={(act) => {
        setRequest(null);
        setSettled({ request, act });
        onChanged();
      }}
    />
  ) : null;
  return { open: setRequest, dialog };
}
