// spec-608 t-7 (dec-1) — the Remove milestone AC dialog, opened from the AC row's ⋯ menu.
//
// The owner's copy, exactly: the title "Remove ac-N"; one line, "A removed AC no longer
// counts toward Done."; a "Removal reason" field; Cancel and Remove AC. No info box, no
// bullets (prototype round 2, "Remove and Accept dialogs").
//
// The reason is optional in Plan and required after Start. The server decides that
// (remove-ac.ts, AC_REMOVAL_NEEDS_REASON_CODE), so the page sends what was typed and shows
// the refusal as said, tied to the field (std-50: the rule lives in one place). After
// Start the field is marked required for assistive tech; a reason over the shared cap
// (MILESTONE_AC_REMOVAL_REASON_MAX) is stopped here before a round trip. The reason is
// plain text, sent trimmed. An accepted AC is removed directly: its acceptance goes with
// it on the server, nothing to withdraw first.
//
// A refusal that means the page is behind is the shared rule (acceptanceText refusalOf):
//   - already removed (someone else got there first): what was asked for stands, so it
//     is the success path, with a note saying so (`onRemoved(note)`);
//   - any other stale refusal (the milestone went Done): the dialog closes and the
//     message goes to the section (`onStale`), since the row is about to change under it.
// While a removal is in flight the dialog can't be closed (Cancel disabled, Escape and the
// backdrop ignored), so no late result lands on a dialog that is gone.
//
// On the focus-trapped TagDialogShell, which hands focus back to the menu button that
// opened it on Cancel; after a removal the row is gone, and the caller places focus.

import { useRef, useState, type FormEvent } from 'react';
import { MILESTONE_AC_REMOVAL_REASON_MAX, removeMilestoneAc } from '../../../../../api/milestones';
import { TagDialogShell } from '../../../../TagDialogShell';
import { Button } from '../../../../ui/Button';
import { isAlreadyRemoved, overCap, refusalOf } from '../../acceptance/acceptanceText';

export interface RemoveAcDialogProps {
  milestoneHandle: string;
  /** `ac-N`. */
  acHandle: string;
  /** After Start the server requires a reason; the field says so to assistive tech. */
  reasonRequired: boolean;
  onClose: () => void;
  /** The removal stands (with a note when someone else made it first): close and reload. */
  onRemoved: (note?: string) => void;
  /** A stale refusal other than "already removed": close, show `message` on the section, reload. */
  onStale: (message: string) => void;
}

const INPUT =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export function RemoveAcDialog({ milestoneHandle, acHandle, reasonRequired, onClose, onRemoved, onStale }: RemoveAcDialogProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fieldId = `milestone-ac-remove-${acHandle}-reason`;
  const errorId = `${fieldId}-error`;
  const formId = `${fieldId}-form`;

  const refuse = (message: string) => {
    setError(message);
    fieldRef.current?.focus();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = reason.trim();
    const tooLong = overCap(trimmed, MILESTONE_AC_REMOVAL_REASON_MAX, 'A removal reason');
    if (tooLong) return refuse(tooLong);
    setError(null);
    setSaving(true);
    try {
      await removeMilestoneAc(milestoneHandle, acHandle, trimmed);
    } catch (err) {
      setSaving(false);
      if (isAlreadyRemoved(err)) return onRemoved(`${acHandle} was already removed.`);
      const refusal = refusalOf(err, 'Could not remove the AC.');
      if (refusal.stale) return onStale(refusal.message);
      return refuse(refusal.message);
    }
    onRemoved();
  };

  const close = () => {
    if (!saving) onClose();
  };

  return (
    <TagDialogShell
      title={`Remove ${acHandle}`}
      testId="milestone-ac-remove-dialog"
      nowrapFooter
      onClose={close}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="danger" disabled={saving}>
            Remove AC
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-primary">A removed AC no longer counts toward Done.</p>
        <div className="space-y-1">
          <label htmlFor={fieldId} className="block text-xs font-medium text-secondary">
            Removal reason
          </label>
          <textarea
            ref={fieldRef}
            id={fieldId}
            data-autofocus
            className={INPUT}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-required={reasonRequired || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
          {error && (
            <p id={errorId} role="alert" className="text-xs text-status-danger-text">
              {error}
            </p>
          )}
        </div>
      </form>
    </TagDialogShell>
  );
}
