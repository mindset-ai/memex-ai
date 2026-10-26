// spec-591 t-12 — the Accept milestone AC dialog (Design & UX § Sign-off dialogs, "Accept
// milestone AC"; dec-2, dec-5, dec-7; ac-4).
//
// The statement; an evidence callout (the AC's evidence lines, plus "+ Add evidence");
// two options, Accept and Accept with an exception ("The exception is shown on the record
// and the milestone list"). Choosing an exception makes it required. An optional note.
// The button reads "Accept" or "Accept with exception". The copy says acceptance is the
// owner's call, without checking who presses it (dec-5).
//
// Exception and note are trimmed and each at most the shared MILESTONE_AC_EXCEPTION_MAX
// (std-50), checked before sending; an empty note is not sent. Refusals are the server's
// words (messageOf); already accepted, not accepted and Done also reload the page, which
// is behind. The dialog carries no warning, so it confirms with the primary button.
// On the focus-trapped TagDialogShell. The evidence callout sits outside the dialog's own
// form, because "+ Add evidence" is a form of its own.
//
// std-35 (t-15): an accept that commits is tracked as milestone.ac_accepted with
// with_exception (bool) only; a refusal, client-side or the server's, is not.

import { useRef, useState, type FormEvent } from 'react';
import { useTelemetry } from '../../../../hooks/useTelemetry';
import {
  acceptMilestoneAc,
  MILESTONE_AC_EXCEPTION_MAX,
  type MilestoneAcAcceptInput,
  type MilestoneAcView,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { EXCEPTION_HINT, OWNER_CALL, overCap, refusalOf } from './acceptanceText';
import { AddEvidence } from './AddEvidence';
import { EvidenceLines } from './EvidenceLines';

export interface AcceptDialogProps {
  milestoneHandle: string;
  ac: MilestoneAcView;
  onClose: () => void;
  /** Reload the milestone: after evidence is added here, or on a stale refusal. */
  onChanged: () => void;
  /** The acceptance committed; the caller closes the dialog and reloads. */
  onAccepted: () => void;
}

type Field = 'exception' | 'note';
type Problem = { field: Field; message: string };

const INPUT =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

function problemOf(withException: boolean, exception: string, note: string): Problem | null {
  if (withException && exception.length === 0) return { field: 'exception', message: 'Write the exception, or choose Accept.' };
  const exceptionTooLong = withException ? overCap(exception, MILESTONE_AC_EXCEPTION_MAX, 'An exception') : null;
  if (exceptionTooLong) return { field: 'exception', message: exceptionTooLong };
  const noteTooLong = overCap(note, MILESTONE_AC_EXCEPTION_MAX, 'A note');
  return noteTooLong ? { field: 'note', message: noteTooLong } : null;
}

function inputOf(withException: boolean, exception: string, note: string): MilestoneAcAcceptInput {
  return {
    ...(withException ? { exception } : {}),
    ...(note.length > 0 ? { note } : {}),
  };
}

export function AcceptDialog({ milestoneHandle, ac, onClose, onChanged, onAccepted }: AcceptDialogProps) {
  const [withException, setWithException] = useState(false);
  const [exception, setException] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { track } = useTelemetry(true);
  const exceptionRef = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const base = `milestone-ac-accept-${ac.handle}`;
  const formId = `${base}-form`;
  const errorId = `${base}-error`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmedException = exception.trim();
    const trimmedNote = note.trim();
    const found = problemOf(withException, trimmedException, trimmedNote);
    setServerError(null);
    setProblem(found);
    if (found) {
      (found.field === 'exception' ? exceptionRef : noteRef).current?.focus();
      return;
    }
    setSaving(true);
    try {
      await acceptMilestoneAc(milestoneHandle, ac.handle, inputOf(withException, trimmedException, trimmedNote));
    } catch (err) {
      const refusal = refusalOf(err, 'Could not accept the AC.');
      setServerError(refusal.message);
      setSaving(false);
      if (refusal.stale) onChanged();
      return;
    }
    track('milestone.ac_accepted', { with_exception: withException });
    onAccepted();
  };

  const fieldProps = (field: Field) => ({
    'aria-invalid': problem?.field === field ? true : undefined,
    'aria-describedby': problem?.field === field ? errorId : undefined,
  });
  const fieldError = (field: Field) =>
    problem?.field === field && (
      <p id={errorId} role="alert" className="text-xs text-status-danger-text">
        {problem.message}
      </p>
    );

  return (
    <TagDialogShell
      title={`Accept ${ac.handle}`}
      testId="milestone-ac-accept-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving}>
            {withException ? 'Accept with exception' : 'Accept'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="whitespace-pre-wrap text-sm text-primary">{ac.statement}</p>
        <div className="rounded-lg border border-edge-subtle px-3 py-2" data-testid="milestone-ac-accept-evidence">
          <p className="text-xs font-medium text-secondary">Evidence</p>
          <EvidenceLines milestoneHandle={milestoneHandle} ac={ac} removerUserId={null} onChanged={onChanged} />
          <div className="mt-1">
            <AddEvidence milestoneHandle={milestoneHandle} acHandle={ac.handle} onChanged={onChanged} />
          </div>
        </div>
        <p className="text-xs text-muted">{OWNER_CALL}</p>
        <form id={formId} noValidate onSubmit={submit} className="space-y-2">
          <fieldset className="space-y-1">
            <legend className="sr-only">How to accept</legend>
            <label className="flex items-center gap-2 text-sm text-primary">
              <input
                type="radio"
                name={`${base}-kind`}
                checked={!withException}
                onChange={() => setWithException(false)}
                data-autofocus
              />
              Accept
            </label>
            <div>
              <label className="flex items-center gap-2 text-sm text-primary">
                <input
                  type="radio"
                  name={`${base}-kind`}
                  checked={withException}
                  onChange={() => setWithException(true)}
                  aria-describedby={`${base}-exception-hint`}
                />
                Accept with an exception
              </label>
              <p id={`${base}-exception-hint`} className="pl-5 text-xs text-muted">
                {EXCEPTION_HINT}
              </p>
            </div>
          </fieldset>
          {withException && (
            <div className="space-y-1">
              <label htmlFor={`${base}-exception`} className="block text-xs font-medium text-secondary">
                Exception
              </label>
              <textarea
                ref={exceptionRef}
                id={`${base}-exception`}
                required
                className={INPUT}
                value={exception}
                onChange={(e) => setException(e.target.value)}
                {...fieldProps('exception')}
              />
              {fieldError('exception')}
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor={`${base}-note`} className="block text-xs font-medium text-secondary">
              Note (optional)
            </label>
            <textarea
              ref={noteRef}
              id={`${base}-note`}
              className={INPUT}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              {...fieldProps('note')}
            />
            {fieldError('note')}
          </div>
          {serverError && (
            <p role="alert" className="text-sm text-status-danger-text">
              {serverError}
            </p>
          )}
        </form>
      </div>
    </TagDialogShell>
  );
}
