// spec-589 t-9 (dec-2) — "Pause…" on the Spec byline, beside the other title actions.
//
// ONE component for both Spec pages (DocDocument and the new-design SpecMapPage), so
// the two cannot drift — the rule spec-535/521 settled for everything near the title.
// Offered only on a Spec that is NOT paused: once it is, the action moves to the
// paused banner's Unpause…, next to the reason it answers.
//
// Write affordance, so writers only (spec-596). A read-only reader gets nothing — not
// a disabled control — because the byline separators are gated on each item existing.
// State is OWNED BY THE PAGE: this reports upward via onChange and the page refetches,
// the BylineSensitive pattern.

import { useState } from 'react';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { PauseReasonDialog } from './PauseReasonDialog';

export function BylinePause({
  docId,
  title,
  paused,
  onChange,
}: {
  docId: string;
  title: string;
  paused: boolean;
  onChange: () => void;
}) {
  const { canWrite } = useMemexAccess();
  const [dialogOpen, setDialogOpen] = useState(false);

  if (!canWrite || paused) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setDialogOpen(true)}
        title="Pause — agents will stop and ask before working on this Spec. You can unpause any time."
        className="inline-flex h-6 items-center px-2 rounded-full border border-edge text-[11px] font-medium leading-none text-secondary hover:text-primary hover:bg-overlay"
      >
        Pause…
      </button>
      {dialogOpen && (
        <PauseReasonDialog
          mode="pause"
          docId={docId}
          title={title}
          onDone={onChange}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </>
  );
}
