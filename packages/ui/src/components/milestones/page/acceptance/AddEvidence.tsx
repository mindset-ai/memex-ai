// spec-591 t-12 — "+ Add evidence: a note, links welcome" (Design & UX § Milestone
// acceptance; dec-7; ac-30). Opens a small form for one plain-text note, trimmed,
// non-blank and at most the shared MILESTONE_AC_EVIDENCE_MAX the server checks too
// (std-50). A blank or overlong note is stopped before any request, announced and tied to
// the field; anything the server refuses is shown as it said it. Each note records who
// added it and when (the server stamps both); links in it are made clickable on display.
//
// It renders its own <form>, so a dialog places it outside the dialog's form (forms do
// not nest). Closing the form (Cancel, or a note added) puts focus back on the "+ Add
// evidence" button, so it never drops out of a dialog's focus trap. Ids come from useId:
// the row and the Accept dialog can each have the form open for the same AC.

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { addMilestoneAcEvidence, MILESTONE_AC_EVIDENCE_MAX } from '../../../../api/milestones';
import { Button } from '../../../ui/Button';
import { ADD_EVIDENCE, overCap, refusalOf } from './acceptanceText';

export interface AddEvidenceProps {
  milestoneHandle: string;
  acHandle: string;
  /** Reload the milestone after the note is added (or on a stale refusal). */
  onChanged: () => void;
}

const INPUT =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export function AddEvidence({ milestoneHandle, acHandle, onChanged }: AddEvidenceProps) {
  const [open, setOpen] = useState(false);
  const [refocus, setRefocus] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus) return;
    toggleRef.current?.focus();
    setRefocus(false);
  }, [refocus]);
  const close = () => {
    setOpen(false);
    setRefocus(true);
  };
  if (!open) {
    return (
      <button
        ref={toggleRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${ADD_EVIDENCE} (${acHandle})`}
        className="text-xs text-muted hover:text-primary focus-visible:text-primary"
      >
        {ADD_EVIDENCE}
      </button>
    );
  }
  return (
    <EvidenceForm
      milestoneHandle={milestoneHandle}
      acHandle={acHandle}
      onClose={close}
      onAdded={() => {
        close();
        onChanged();
      }}
      onStale={onChanged}
    />
  );
}

function EvidenceForm({
  milestoneHandle,
  acHandle,
  onClose,
  onAdded,
  onStale,
}: {
  milestoneHandle: string;
  acHandle: string;
  onClose: () => void;
  onAdded: () => void;
  onStale: () => void;
}) {
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const id = `milestone-ac-evidence-${useId()}`;
  const errorId = `${id}-error`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = body.trim();
    const problem = trimmed.length === 0 ? 'Write the note first.' : overCap(trimmed, MILESTONE_AC_EVIDENCE_MAX, 'A note');
    setError(problem);
    if (problem) {
      fieldRef.current?.focus();
      return;
    }
    setSaving(true);
    try {
      await addMilestoneAcEvidence(milestoneHandle, acHandle, trimmed);
      onAdded();
    } catch (err) {
      const refusal = refusalOf(err, 'Could not add the note.');
      setError(refusal.message);
      setSaving(false);
      if (refusal.stale) onStale();
    }
  };

  return (
    <form onSubmit={submit} noValidate className="mt-1 space-y-2">
      <label htmlFor={id} className="sr-only">
        Evidence note for {acHandle}
      </label>
      <textarea
        ref={fieldRef}
        id={id}
        className={INPUT}
        value={body}
        placeholder="What shows this AC is met? Links welcome."
        onChange={(e) => setBody(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoFocus
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          Add evidence
        </Button>
      </div>
    </form>
  );
}
