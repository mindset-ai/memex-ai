// spec-589 t-9 (dec-2) — "Pause…" on the Spec byline, beside the other title actions.
//
// ONE component for both Spec pages (DocDocument and the new-design SpecMapPage), so
// the two cannot drift — the rule spec-535/521 settled for everything near the title.
//
// CALLERS GATE IT: render it only for a Spec that is neither paused (a paused Spec's
// Unpause… sits on its banner, next to the reason it answers) nor archived (the
// server refuses to pause an archived Spec: "restore it first"). The pages own that
// gate because they also own the byline separator beside it.
//
// Write affordance, so writers only (spec-596): a read-only reader gets nothing — not
// a disabled control. State is OWNED BY THE PAGE: this reports upward via onChange and
// the page refetches, the BylineSensitive pattern. After a page-initiated unpause this
// control replaces the banner's Unpause…, so it takes the focus hand-off (pauseHandoff).

import { useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { PauseReasonDialog } from './PauseReasonDialog';
import { notePauseAct, usePauseFocusOnMount } from './pauseHandoff';

export function BylinePause({ docId, title, onChange }: { docId: string; title: string; onChange: () => void }) {
  const { canWrite } = useMemexAccess(useLocation().pathname);
  const [dialogOpen, setDialogOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  usePauseFocusOnMount(docId, 'unpaused', buttonRef);

  if (!canWrite) return null;

  return (
    <>
      <button
        ref={buttonRef}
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
          onDone={() => {
            notePauseAct(docId, 'paused');
            onChange();
          }}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </>
  );
}
