// spec-590 t-16 — "Move here" asks for a reason (dec-15, ac-47).
//
// A Spec already in another milestone moves here only with a non-blank reason: a blank
// one is stopped here, and the server refuses one too (move_needs_reason), shown as it
// says it. The reason is recorded on the move's history entries. Its cap is the
// server's, from @memex/shared (std-50). On the focus-trapped TagDialogShell.

import { useState, type FormEvent } from 'react';
import { MILESTONE_MOVE_REASON_MAX, type MilestoneSpecSearchResult } from '../../../../../api/milestones';
import { TagDialogShell } from '../../../../TagDialogShell';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';

export interface MoveHereDialogProps {
  result: MilestoneSpecSearchResult;
  onClose: () => void;
  onMove: (reason: string) => Promise<void>;
}

export const BLANK_REASON = 'Give a reason for the move.';

export function MoveHereDialog({ result, onClose, onMove }: MoveHereDialogProps) {
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const from = result.milestone;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (moving) return;
    const trimmed = reason.trim();
    setServerError(null);
    if (trimmed.length === 0) {
      setFieldError(BLANK_REASON);
      return;
    }
    if (trimmed.length > MILESTONE_MOVE_REASON_MAX) {
      setFieldError(`A reason must be at most ${MILESTONE_MOVE_REASON_MAX} characters.`);
      return;
    }
    setFieldError(null);
    setMoving(true);
    try {
      await onMove(trimmed);
    } catch (err) {
      setServerError(messageOf(err, 'Could not move the Spec.'));
      setMoving(false);
    }
  };

  return (
    <TagDialogShell
      title={`Move ${result.handle} here`}
      testId="milestone-move-here-dialog"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" form="milestone-move-here-form" disabled={moving}>
            Move here
          </Button>
        </>
      }
    >
      <form id="milestone-move-here-form" noValidate onSubmit={submit} className="space-y-2">
        <p className="text-sm text-secondary">
          {from
            ? `${result.handle} ${result.title} is in ${from.handle} ${from.title}${from.archived ? ' (archived)' : ''}. Moving it takes it out of that milestone.`
            : `${result.handle} ${result.title}`}
        </p>
        <label htmlFor="milestone-move-reason" className="block text-xs font-medium text-secondary">
          Reason
        </label>
        <textarea
          id="milestone-move-reason"
          data-autofocus
          className="w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? 'milestone-move-reason-error' : undefined}
        />
        {fieldError && (
          <p id="milestone-move-reason-error" className="text-xs text-status-danger-text">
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
