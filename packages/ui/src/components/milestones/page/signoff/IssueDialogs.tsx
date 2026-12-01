// spec-591 t-11 — Won't fix and Convert to Spec, two of the issue dialogs (Design & UX §
// Sign-off dialogs; dec-12). Convert to task is ConvertToTaskDialog. Each settles an open
// issue of "Open issues on these Specs" through the REST client (settleMilestoneIssue),
// naming the issue by its Spec and per-Spec handle.
//
// - Won't fix: the title and "<type> on spec-N" (the server's line), the warning, a
//   required reason at most ISSUE_RESOLUTION_REASON_MAX (std-50), and the warning-style
//   "Won't fix".
// - Convert to Spec: the title pre-filled visibly from the issue, and the milestone,
//   defaulting visibly to this one and changeable to any not Done or archived. No reason
//   (dec-12). What it does, then the primary "Create Spec". The milestone is a search
//   field (t-21): typing clears the choice, and the confirm stays disabled while none is
//   chosen (t-23); the "Choose a milestone." refusal remains as the fallback.

import { useRef, useState, type FormEvent } from 'react';
import {
  ISSUE_RESOLUTION_REASON_MAX,
  settleMilestoneIssue,
  type MilestoneSignOffIssue,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { MilestonePicker, useDestinations, type Destination } from './MilestonePicker';
import { FIELD, ReasonField, ServerError, SignOffWarning } from './SignOffBits';
import { settled, type Settled } from './settled';
import { useReason } from './useReason';
import { useSending } from './useSending';

export interface IssueDialogProps {
  milestone: Destination;
  issue: MilestoneSignOffIssue;
  onClose: () => void;
  onSettled: (s: Settled) => void;
}

const refOf = (issue: MilestoneSignOffIssue) => ({ spec: issue.onSpec, issue: issue.issue });

export function WontFixDialog({ milestone, issue, onClose, onSettled }: IssueDialogProps) {
  const reason = useReason(ISSUE_RESOLUTION_REASON_MAX);
  const sending = useSending();
  const formId = 'signoff-wont-fix-form';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending.saving) return;
    sending.clearError();
    const why = reason.check();
    if (why === null) return;
    const out = await sending.send(
      () => settleMilestoneIssue(milestone.handle, refOf(issue), { wontFix: { reason: why } }),
      `Could not close ${issue.issue} as won't fix.`,
    );
    if (out) onSettled(settled('wont_fix', `${issue.issue} is closed as won't fix.`, out));
  };

  return (
    <TagDialogShell
      title={`Won't fix: ${issue.issue}`}
      testId="signoff-wont-fix-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="warning" disabled={sending.saving}>
            Won't fix
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <div>
          {issue.title && <p className="text-sm text-primary">{issue.title}</p>}
          <p className="text-xs text-muted">{issue.detail}</p>
        </div>
        <SignOffWarning>{`${issue.issue} is closed as won't fix, and stays on the record with your reason.`}</SignOffWarning>
        <ReasonField
          ref={reason.ref}
          id="signoff-wont-fix-reason"
          label="Reason"
          value={reason.value}
          onChange={reason.setValue}
          error={reason.error}
          autoFocus
        />
        <ServerError message={sending.serverError} />
      </form>
    </TagDialogShell>
  );
}

export function ConvertToSpecDialog({ milestone, issue, onClose, onSettled }: IssueDialogProps) {
  const destinations = useDestinations(milestone, true);
  const [title, setTitle] = useState(issue.title ?? '');
  const [titleError, setTitleError] = useState<string | null>(null);
  const [to, setTo] = useState(milestone.handle);
  const [toError, setToError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const sending = useSending();
  const formId = 'signoff-spec-form';
  const chosen = destinations.options.find((d) => d.handle === to) ?? null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending.saving) return;
    sending.clearError();
    const specTitle = title.trim();
    setTitleError(specTitle.length === 0 ? 'Give the Spec a title.' : null);
    if (specTitle.length === 0) {
      titleRef.current?.focus();
      return;
    }
    if (!chosen) {
      setToError('Choose a milestone.');
      return;
    }
    setToError(null);
    const out = await sending.send(
      () => settleMilestoneIssue(milestone.handle, refOf(issue), { spec: { title: specTitle, milestone: chosen.handle } }),
      `Could not convert ${issue.issue} to a Spec.`,
    );
    if (out) onSettled(settled('spec', `${issue.issue} is converted to ${out.spec ?? 'a new Spec'}.`, out));
  };

  return (
    <TagDialogShell
      title={`Convert ${issue.issue} to a Spec`}
      testId="signoff-spec-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={sending.saving || !chosen}>
            Create Spec
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-secondary">{`${issue.title ?? issue.issue} · ${issue.detail}`}</p>
        <div className="space-y-1">
          <label htmlFor="signoff-spec-title" className="block text-xs font-medium text-secondary">
            Spec title
          </label>
          <input
            ref={titleRef}
            id="signoff-spec-title"
            data-autofocus
            className={FIELD}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={titleError ? true : undefined}
            aria-describedby={titleError ? 'signoff-spec-title-error' : undefined}
          />
          {titleError && (
            <p id="signoff-spec-title-error" role="alert" className="text-xs text-status-danger-text">
              {titleError}
            </p>
          )}
        </div>
        <MilestonePicker
          id="signoff-spec-milestone"
          label="Milestone"
          value={to}
          onChange={(handle) => {
            setTo(handle);
            setToError(null);
          }}
          destinations={destinations}
          error={toError}
        />
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-secondary" data-testid="signoff-spec-effects">
          <li>{`Creates a new Spec in Specify with ${chosen ? `${chosen.handle}'s` : "the chosen milestone's"} tag.`}</li>
          <li>{`${issue.issue} becomes "converted" and links to it.`}</li>
        </ul>
        <ServerError message={sending.serverError} />
      </form>
    </TagDialogShell>
  );
}
