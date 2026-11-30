// spec-664 (dec-1, dec-3; ac-2, ac-3) — the Spec page's Draft pill, by the title.
//
// One quiet pill, no banner: Draft is a label beside the phase, like a draft pull
// request, and it gates nothing. For someone who can write, the pill is a button that
// opens a small popover saying who marked it and offering "Mark as ready"; marking ready
// clears the label and leaves the phase where it is. For a reader it is the plain pill.
// "Mark as draft" lives in the ⋯ menu (SpecActionsMenu).

import { useEffect, useRef, useState } from 'react';
import { markDocReady } from '../api/client';
import { DRAFT_PILL_CLASS, DraftPill, draftSummary, type DraftFields } from '../components/DraftPill';

export function DraftControl({
  doc,
  canWrite,
  onChange,
}: {
  doc: DraftFields & { id: string };
  canWrite: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!doc.draftAt) return null;
  if (!canWrite) return <DraftPill doc={doc} testId="spec-draft-pill" />;

  const markReady = () => {
    setBusy(true);
    setError(null);
    markDocReady(doc.id)
      .then(() => {
        setOpen(false);
        onChange();
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not mark the Spec as ready.'))
      .finally(() => setBusy(false));
  };

  return (
    <span ref={box} className="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        data-testid="spec-draft-pill"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={draftSummary(doc)}
        onClick={() => setOpen((v) => !v)}
        className={`${DRAFT_PILL_CLASS} cursor-pointer hover:border-edge-strong`}
      >
        Draft
      </button>
      {open && (
        <span
          role="dialog"
          aria-label="Draft"
          data-testid="spec-draft-popover"
          className="absolute left-0 top-full z-30 mt-1.5 flex w-64 flex-col gap-2 rounded-lg border border-edge bg-panel p-3 text-left shadow-xl"
        >
          <span className="text-xs text-secondary">{draftSummary(doc)}. Its phase is unchanged, and the label blocks nothing.</span>
          <button
            type="button"
            data-testid="spec-mark-ready"
            disabled={busy}
            onClick={markReady}
            className="spec-btn self-start"
          >
            {busy ? 'Marking as ready…' : 'Mark as ready'}
          </button>
          {error && (
            <span role="alert" className="text-xs text-status-danger-text">
              {error}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
