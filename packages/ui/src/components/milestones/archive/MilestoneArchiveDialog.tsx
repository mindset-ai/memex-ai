// spec-599 t-4 — the milestone Archive and Restore dialogs (dec-4, dec-5; ac-1).
//
// Archive: "Archive ms-N: [title]", the dec-4 text (plus the not-Done line for a milestone
// that isn't Done), a required Reason, Cancel · Archive milestone. Restore: "Restore ms-N:
// [title]", "It comes back [stage], at the bottom of the Milestones list, with its tag
// [tag].", a required Reason, Cancel · Restore milestone. Both acts are undone by the other,
// so the primary button and no danger colour (spec-589 c-12's rule, as the pause dialogs).
//
// The reason is checked before anything is sent (reasonProblem, the rule every milestone
// reason dialog shares, capped at the shared ARCHIVE_REASON_MAX_LENGTH the server checks too,
// std-50); a refusal is shown in the server's words (messageOf), with what was typed kept.
// archiveMilestone / restoreMilestone are single-shot (sendOnce): a failure surfaces here and
// the person decides to try again.
//
// On the focus-trapped TagDialogShell: focus starts in the reason, Tab stays inside, Esc and
// Cancel close it, and focus returns to what opened it. std-34: nothing here names an MCP step.

import { useState, type FormEvent } from 'react';
import {
  ARCHIVE_REASON_MAX_LENGTH,
  archiveMilestone,
  restoreMilestone,
  type MilestoneArchived,
  type MilestoneRestored,
} from '../../../api/milestones';
import { TagChip } from '../../TagChip';
import { TagDialogShell } from '../../TagDialogShell';
import { Button } from '../../ui/Button';
import { messageOf } from '../page/messageOf';
import { reasonProblem } from '../page/reasonProblem';
import {
  archiveNotDoneText,
  archiveText,
  archiveTitle,
  restoreText,
  restoreTitle,
  tagText,
  type ArchiveSubject,
  type RestoreSubject,
} from './archiveCopy';

export type MilestoneArchiveRequest =
  | { mode: 'archive'; milestone: ArchiveSubject }
  | { mode: 'restore'; milestone: RestoreSubject };

export type MilestoneArchiveAct = MilestoneArchived | MilestoneRestored;

export interface MilestoneArchiveDialogProps {
  request: MilestoneArchiveRequest;
  onClose: () => void;
  /** The act committed; the caller closes the dialog and reads again. */
  onDone: (act: MilestoneArchiveAct) => void;
}

const FIELD =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

/** A sentence with the tag shown as its chip, where the tag's text stands. */
function WithTag({ text, tag }: { text: string; tag: RestoreSubject['tag'] }) {
  const at = text.indexOf(tagText(tag));
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <TagChip tag={{ scope: tag.scope ?? null, value: tag.value }} className="align-middle" />
      {text.slice(at + tagText(tag).length)}
    </>
  );
}

function Lines({ request }: { request: MilestoneArchiveRequest }) {
  if (request.mode === 'restore') {
    return (
      <p data-testid="milestone-restore-text" className="text-sm text-primary">
        <WithTag text={restoreText(request.milestone)} tag={request.milestone.tag} />
      </p>
    );
  }
  const notDone = archiveNotDoneText(request.milestone);
  return (
    <>
      <p data-testid="milestone-archive-text" className="text-sm text-primary">
        <WithTag text={archiveText(request.milestone)} tag={request.milestone.tag} />
      </p>
      {notDone && (
        <p data-testid="milestone-archive-not-done" className="text-sm text-primary">
          {notDone}
        </p>
      )}
    </>
  );
}

export function MilestoneArchiveDialog({ request, onClose, onDone }: MilestoneArchiveDialogProps) {
  const { mode, milestone } = request;
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formId = `milestone-${mode}-form`;
  const fieldId = `milestone-${mode}-reason`;
  const errorId = `${fieldId}-error`;
  const countId = `${fieldId}-count`;
  // While the act is in flight the dialog stays: Cancel, Esc and the close button would shut
  // it over a write that may still land, leaving the page to say nothing about it.
  const close = () => {
    if (!saving) onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = reason.trim();
    const problem = reasonProblem(trimmed, ARCHIVE_REASON_MAX_LENGTH);
    setServerError(null);
    setFieldError(problem);
    if (problem) {
      document.getElementById(fieldId)?.focus();
      return;
    }
    setSaving(true);
    try {
      const act = await (mode === 'archive' ? archiveMilestone : restoreMilestone)(milestone.handle, trimmed);
      onDone(act);
    } catch (err) {
      setServerError(messageOf(err, mode === 'archive' ? 'Could not archive the milestone.' : 'Could not restore the milestone.'));
      setSaving(false);
    }
  };

  return (
    <TagDialogShell
      title={mode === 'archive' ? archiveTitle(milestone) : restoreTitle(milestone)}
      testId={`milestone-${mode}-dialog`}
      onClose={close}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving}>
            {mode === 'archive' ? 'Archive milestone' : 'Restore milestone'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <Lines request={request} />
        <div className="space-y-1">
          <label htmlFor={fieldId} className="block text-xs font-medium text-secondary">
            Reason
          </label>
          <textarea
            id={fieldId}
            data-autofocus
            required
            className={FIELD}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${errorId} ${countId}` : countId}
          />
          <p className="flex justify-end text-xs text-muted">
            <span id={countId} className="tabular-nums">
              {reason.length}/{ARCHIVE_REASON_MAX_LENGTH}
            </span>
          </p>
          {fieldError && (
            <p id={errorId} role="alert" className="text-xs text-status-danger-text">
              {fieldError}
            </p>
          )}
        </div>
        {serverError && (
          <p role="alert" data-testid="milestone-archive-error" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
