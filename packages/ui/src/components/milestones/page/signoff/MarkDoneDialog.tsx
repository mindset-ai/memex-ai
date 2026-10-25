// spec-591 t-11 — Mark <name> done (Design & UX § Sign-off dialogs; dec-6, ac-5, ac-14).
//
// Opening it reads the confirm step (fetchMarkDoneCheck) before anything is written:
// - With open issues on the listed Specs, or no milestone ACs, the warning Alert at the
//   top names each open issue and its Spec, and/or says "This milestone has no ACs:
//   nothing was accepted". The confirm is warning-styled and, with issues open, reads
//   "Mark done, leaving n open". A warning, never a block (dec-6).
// - Otherwise the confirm is the primary "Mark done".
// - If the check finds Mark done held after all (the page was stale), the confirm stays
//   disabled and the dialog says what holds it.
// Then the summary: Specs Done, milestone ACs accepted (and with an exception), won't do,
// moved, removed and archived elsewhere when there are any, and each settled issue's
// outcome. Every line here (summary, warning, held) is the server's, from the check
// itself, so the dialog shows one fresh snapshot rather than the page's older read.

import { useEffect, useState } from 'react';
import {
  changeMilestoneStage,
  fetchMarkDoneCheck,
  type MarkDoneCheck,
  type MarkDoneWarningText,
  type MilestoneDetail,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { messageOf } from '../messageOf';
import { ServerError } from './SignOffBits';
import { useSending } from './useSending';

export interface MarkDoneDialogProps {
  milestone: Pick<MilestoneDetail, 'handle' | 'title'>;
  onClose: () => void;
  /** Marked done: the caller closes the dialog, then reloads the milestone into Done. */
  onDone: () => void;
}

function MarkDoneWarning({ text }: { text: MarkDoneWarningText }) {
  return (
    <div
      role="alert"
      data-testid="signoff-mark-done-warning"
      className="space-y-1 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
    >
      {text.lead && <p>{text.lead}</p>}
      {text.items.length > 0 && (
        <ul className="list-disc pl-5">
          {text.items.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {text.tail && <p>{text.tail}</p>}
      {text.noAcs && <p>{text.noAcs}</p>}
    </div>
  );
}

function MarkDoneHeld({ lines }: { lines: readonly string[] }) {
  return (
    <div data-testid="signoff-mark-done-held" className="space-y-1 text-sm text-secondary">
      <p>Mark done is held:</p>
      <ul className="list-disc pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** The confirm step's read, once per opening. */
function useMarkDoneCheck(handle: string) {
  const [check, setCheck] = useState<MarkDoneCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchMarkDoneCheck(handle)
      .then((c) => live && setCheck(c))
      .catch((err: unknown) => live && setError(messageOf(err, 'Could not check whether the milestone can be marked done.')));
    return () => {
      live = false;
    };
  }, [handle]);
  return { check, error };
}

export function MarkDoneDialog({ milestone, onClose, onDone }: MarkDoneDialogProps) {
  const { check, error } = useMarkDoneCheck(milestone.handle);
  const sending = useSending();
  const openCount = check?.warnings.openIssues.length ?? 0;
  const warns = Boolean(check?.warningText);

  const confirm = async () => {
    const out = await sending.send(
      () => changeMilestoneStage(milestone.handle, 'done'),
      'Could not mark the milestone done.',
    );
    if (out) onDone();
  };

  return (
    <TagDialogShell
      title={`Mark ${milestone.title} done`}
      testId="signoff-mark-done-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={warns ? 'warning' : 'primary'}
            disabled={!check?.ready || sending.saving}
            onClick={() => void confirm()}
          >
            {openCount > 0 ? `Mark done, leaving ${openCount} open` : 'Mark done'}
          </Button>
        </>
      }
    >
      {check?.warningText && <MarkDoneWarning text={check.warningText} />}
      <p className="text-sm text-secondary">This is the milestone's finish line.</p>
      {!check && !error && (
        <p role="status" className="text-sm text-muted">
          Checking what is left…
        </p>
      )}
      {check && !check.ready && check.heldLines.length > 0 && <MarkDoneHeld lines={check.heldLines} />}
      {check && (
        <ul data-testid="signoff-mark-done-summary" className="list-disc space-y-0.5 pl-5 text-sm text-primary">
          {check.summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <ServerError message={error ?? sending.serverError} />
    </TagDialogShell>
  );
}
