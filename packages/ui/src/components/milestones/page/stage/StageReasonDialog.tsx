// spec-591 t-10 — Back to In progress and Reopen, the two backward stage moves (dec-9;
// Design & UX § Sign-off dialogs, "Reopen <name> / Back to In progress"; ac-21, ac-29).
//
// Each asks for a reason, says what happens, and moves the milestone through the REST
// client (`changeMilestoneStage`): Back moves Sign off → In progress, Reopen moves
// Done → Sign off. Nothing here moves a milestone to Plan; there is no way back there.
//
// AddReasonDialog is the template: the reason is trimmed, non-blank and at most the
// shared MILESTONE_MOVE_REASON_MAX (std-50). A blank or overlong reason is stopped before
// any request, focus goes back to the field and the problem is announced (role="alert");
// anything the server refuses is shown as it said it (messageOf), also announced. Neither
// dialog carries a warning, so each confirms with the primary button (the severity rule).
// On the focus-trapped TagDialogShell: Esc and Cancel close it, and focus returns to the
// button that opened it.
//
// t-11 places Back to In progress in the Sign off callout and t-13 places Reopen milestone
// on the Done view, each through StageReasonButton (the trigger and its dialog).

import { useRef, useState, type FormEvent } from 'react';
import {
  changeMilestoneStage,
  MILESTONE_MOVE_REASON_MAX,
  type MilestoneStage,
  type MilestoneStageChanged,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { messageOf } from '../messageOf';

/** The two backward moves: Sign off → In progress, and Done → Sign off. */
export type StageReasonMove = 'back' | 'reopen';

/** What a stage dialog needs of the milestone. */
export interface StageReasonMilestone {
  handle: string;
  title: string;
}

interface MoveCopy {
  to: MilestoneStage;
  title: (milestoneTitle: string) => string;
  /** The trigger's label and the dialog's confirm button. */
  action: string;
  /** What happens, one line. */
  effect: string;
  failed: string;
}

const MOVES: Record<StageReasonMove, MoveCopy> = {
  back: {
    to: 'in_progress',
    title: () => 'Back to In progress',
    action: 'Back to In progress',
    effect: 'It goes back to In progress. Its acceptances and the Specs and issues already settled stay as they are.',
    failed: 'Could not move the milestone back to In progress.',
  },
  reopen: {
    to: 'sign_off',
    title: (milestoneTitle) => `Reopen ${milestoneTitle}`,
    action: 'Reopen milestone',
    effect:
      "It goes back to Sign off. Its record is kept in history, and the time since it was marked done doesn't count as active time.",
    failed: 'Could not reopen the milestone.',
  },
};

function reasonProblem(reason: string): string | null {
  if (reason.length === 0) return 'Give a reason.';
  if (reason.length > MILESTONE_MOVE_REASON_MAX) {
    return `A reason must be at most ${MILESTONE_MOVE_REASON_MAX} characters.`;
  }
  return null;
}

export interface StageReasonDialogProps {
  move: StageReasonMove;
  milestone: StageReasonMilestone;
  onClose: () => void;
  /** The move committed; the caller closes the dialog and reloads the milestone. */
  onMoved: (result: MilestoneStageChanged) => void;
}

export function StageReasonDialog({ move, milestone, onClose, onMoved }: StageReasonDialogProps) {
  const copy = MOVES[move];
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const formId = `milestone-stage-${move}-form`;
  const fieldId = `milestone-stage-${move}-reason`;
  const errorId = `${fieldId}-error`;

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
    let result: MilestoneStageChanged;
    try {
      result = await changeMilestoneStage(milestone.handle, copy.to, trimmed);
    } catch (err) {
      setServerError(messageOf(err, copy.failed));
      setSaving(false);
      return;
    }
    onMoved(result);
  };

  return (
    <TagDialogShell
      title={copy.title(milestone.title)}
      testId={`milestone-stage-${move}-dialog`}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving}>
            {copy.action}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-2">
        <p className="text-sm text-secondary">{copy.effect}</p>
        <label htmlFor={fieldId} className="block text-xs font-medium text-secondary">
          Reason
        </label>
        <textarea
          ref={fieldRef}
          id={fieldId}
          data-autofocus
          required
          className="w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errorId : undefined}
        />
        {fieldError && (
          <p id={errorId} role="alert" className="text-xs text-status-danger-text">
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

export interface StageReasonButtonProps {
  move: StageReasonMove;
  milestone: StageReasonMilestone;
  /** Reload the milestone after the move. */
  onChanged: () => void;
}

/**
 * The secondary "Back to In progress" / "Reopen milestone" button with its dialog. The
 * caller shows it only to a visitor who may write (std-4).
 */
export function StageReasonButton({ move, milestone, onChanged }: StageReasonButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpen(true)}
        data-testid={`milestone-stage-${move}-button`}
      >
        {MOVES[move].action}
      </Button>
      {open && (
        <StageReasonDialog
          move={move}
          milestone={milestone}
          onClose={() => setOpen(false)}
          onMoved={() => {
            setOpen(false);
            onChanged();
          }}
        />
      )}
    </>
  );
}
