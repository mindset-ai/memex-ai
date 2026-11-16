// spec-591 t-11 — Convert issue-K to a task (Design & UX § Sign-off dialogs; dec-1, dec-11,
// dec-12). The task title is pre-filled visibly from the issue and editable; it goes on the
// Spec the issue was raised on. No reason is asked: the task and its AC say why (dec-12).
//
// What it says before anything changes depends on that Spec's phase (dec-1, ac-3):
// - Build: nothing. Primary "Convert to task".
// - Verify: a gentle note, "spec-N stays in Verify. …". Still primary (a note, not a warning).
// - Done: a short loud warning, and two explicit choices: "New Spec" (which switches to the
//   Convert to Spec dialog) and "Reopen and add task", which first reveals a required
//   reopen reason with no default and then confirms, in warning style. The platform's
//   reopen sets no length cap, so none is invented here. The labels are short so the
//   footer fits on one line in the dialog's width (t-23, issue-5: the owner's call over a
//   wider dialog); the warning above them says what each does.
// - Paused (any phase): one more line, "spec-N is paused: <reason>. The pause stays in
//   place." (dec-11). Nothing here unpauses it.
// When the server refuses because the Spec needs a reopen reason (it went Done since the
// page loaded, SPEC_REOPEN_NEEDS_REASON_CODE), the dialog becomes the Done one and shows
// what the server said.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  settleMilestoneIssue,
  SPEC_REOPEN_NEEDS_REASON_CODE,
  type MilestoneSignOffIssue,
} from '../../../../api/milestones';
import { ApiError } from '../../../../api/errors';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import type { Destination } from './MilestonePicker';
import { FIELD, ReasonField, ServerError, SignOffNote, SignOffWarning } from './SignOffBits';
import { settled, type Settled } from './settled';
import { useReason } from './useReason';
import { useSending } from './useSending';

export interface ConvertToTaskDialogProps {
  milestone: Destination;
  issue: MilestoneSignOffIssue;
  /** The pause of the issue's Spec while it is paused (dec-11); null otherwise. */
  pauseReason: string | null;
  onClose: () => void;
  onSettled: (s: Settled) => void;
  /** Done: switch to Convert to Spec instead. */
  onConvertToSpec: () => void;
}

const NO_REOPEN_CAP = Number.POSITIVE_INFINITY;

function announceOf(issue: MilestoneSignOffIssue, out: { task: string | null; reopened: boolean }): string {
  const made = out.task ? `${issue.issue} is converted to ${out.task}` : `${issue.issue} is settled`;
  return out.reopened ? `${issue.onSpec} is reopened. ${made}.` : `${made}.`;
}

export function ConvertToTaskDialog({
  milestone,
  issue,
  pauseReason,
  onClose,
  onSettled,
  onConvertToSpec,
}: ConvertToTaskDialogProps) {
  const [title, setTitle] = useState(issue.title ?? '');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [wentDone, setWentDone] = useState(false);
  const [reopening, setReopening] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const reopen = useReason(NO_REOPEN_CAP);
  const sending = useSending();
  const done = wentDone || issue.onSpecPhase === 'done';
  const spec = issue.onSpec;
  const formId = 'signoff-task-form';

  // The reopen reason appears on the first press of Reopen and add task: put focus there.
  useEffect(() => {
    if (reopening) reopen.ref.current?.focus();
  }, [reopening, reopen.ref]);

  const refused = (err: unknown) => {
    if (err instanceof ApiError && err.code === SPEC_REOPEN_NEEDS_REASON_CODE) setWentDone(true);
    return false;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending.saving) return;
    sending.clearError();
    const taskTitle = title.trim();
    setTitleError(taskTitle.length === 0 ? 'Give the task a title.' : null);
    if (taskTitle.length === 0) {
      titleRef.current?.focus();
      return;
    }
    if (done && !reopening) {
      setReopening(true);
      return;
    }
    const reason = done ? reopen.check() : null;
    if (done && reason === null) return;
    const act = { task: { title: taskTitle, ...(reason === null ? {} : { reopen: { reason } }) } };
    const out = await sending.send(
      () => settleMilestoneIssue(milestone.handle, { spec, issue: issue.issue }, act),
      `Could not convert ${issue.issue} to a task.`,
      refused,
    );
    if (out) onSettled(settled('task', announceOf(issue, out), out));
  };

  return (
    <TagDialogShell
      title={`Convert ${issue.issue} to a task`}
      testId="signoff-task-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {done ? (
            <>
              <Button type="button" variant="secondary" onClick={onConvertToSpec}>
                New Spec
              </Button>
              <Button type="submit" form={formId} variant="warning" disabled={sending.saving}>
                Reopen and add task
              </Button>
            </>
          ) : (
            <Button type="submit" form={formId} disabled={sending.saving}>
              Convert to task
            </Button>
          )}
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-secondary">{`${issue.title ?? issue.issue} · ${issue.detail}`}</p>
        <div className="space-y-1">
          <label htmlFor="signoff-task-title" className="block text-xs font-medium text-secondary">
            Task
          </label>
          <input
            ref={titleRef}
            id="signoff-task-title"
            data-autofocus
            className={FIELD}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={titleError ? true : undefined}
            aria-describedby={titleError ? 'signoff-task-title-error' : undefined}
          />
          {titleError && (
            <p id="signoff-task-title-error" role="alert" className="text-xs text-status-danger-text">
              {titleError}
            </p>
          )}
        </div>
        <p className="text-xs text-muted">{`On ${spec} · the Spec the issue was raised on`}</p>
        {issue.onSpecPhase === 'verify' && !done && (
          <SignOffNote>{`${spec} stays in Verify. Whoever picks up the task moves it back to Build.`}</SignOffNote>
        )}
        {done && (
          <SignOffWarning>
            {`${spec} is Done. Adding a task reopens it, and the milestone can't be marked done until it's Done again.`}
          </SignOffWarning>
        )}
        {pauseReason !== null && (
          <SignOffNote testId="signoff-dialog-pause">{`${spec} is paused: ${pauseReason}. The pause stays in place.`}</SignOffNote>
        )}
        {done && reopening && (
          <ReasonField
            ref={reopen.ref}
            id="signoff-task-reopen-reason"
            label="Reopen reason"
            value={reopen.value}
            onChange={reopen.setValue}
            error={reopen.error}
          />
        )}
        <ServerError message={sending.serverError} />
      </form>
    </TagDialogShell>
  );
}
