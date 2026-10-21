// spec-590 t-25 — "Add reason" on a scope change recorded without one (dec-15, ac-48).
//
// The reason follows the same rules as a "Move here" reason, from @memex/shared (std-50):
// trimmed, non-blank, at most MILESTONE_MOVE_REASON_MAX characters. A blank or overlong
// reason is stopped here — focus goes back to the field and the error is announced
// (role="alert"); anything else the server refuses (control characters, a
// change that is not a join or a leave) is shown as it said it. The caller handles the
// one refusal that is not a mistake — someone added a reason first. On the focus-trapped
// TagDialogShell.

import { useRef, useState, type FormEvent } from 'react';
import { MILESTONE_MOVE_REASON_MAX } from '../../../../../api/milestones';
import { TagDialogShell } from '../../../../TagDialogShell';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';

export interface AddReasonDialogProps {
  /** The change, as the list words it ("spec-12 joined the milestone"). */
  what: string;
  onClose: () => void;
  /** Sends the trimmed reason; a throw is shown in the dialog. */
  onAdd: (reason: string) => Promise<void>;
}

function reasonProblem(reason: string): string | null {
  if (reason.length === 0) return 'Give a reason.';
  if (reason.length > MILESTONE_MOVE_REASON_MAX) {
    return `A reason must be at most ${MILESTONE_MOVE_REASON_MAX} characters.`;
  }
  return null;
}

export function AddReasonDialog({ what, onClose, onAdd }: AddReasonDialogProps) {
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = reason.trim();
    const problem = reasonProblem(trimmed);
    setServerError(null);
    setFieldError(problem);
    if (problem) {
      fieldRef.current?.focus();
      return;
    }
    setSaving(true);
    try {
      await onAdd(trimmed);
    } catch (err) {
      setServerError(messageOf(err, 'Could not add the reason.'));
      setSaving(false);
    }
  };

  return (
    <TagDialogShell
      title="Add a reason"
      testId="milestone-add-reason-dialog"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" form="milestone-add-reason-form" disabled={saving}>
            Add reason
          </Button>
        </>
      }
    >
      <form id="milestone-add-reason-form" noValidate onSubmit={submit} className="space-y-2">
        <p className="text-sm text-secondary">{what}</p>
        <label htmlFor="milestone-add-reason" className="block text-xs font-medium text-secondary">
          Reason
        </label>
        <textarea
          ref={fieldRef}
          id="milestone-add-reason"
          data-autofocus
          className="w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? 'milestone-add-reason-error' : undefined}
        />
        {fieldError && (
          <p
            id="milestone-add-reason-error"
            role="alert"
            data-testid="milestone-add-reason-field-error"
            className="text-xs text-status-danger-text"
          >
            {fieldError}
          </p>
        )}
        {serverError && (
          <p role="alert" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
