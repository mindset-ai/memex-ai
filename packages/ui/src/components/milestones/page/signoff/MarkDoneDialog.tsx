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
// moved, archived elsewhere, and each settled issue's outcome (its server line).
//
// The summary's counts come from the page's read (facts, acs, outOfScope, issues); only
// their phrasing is written here, because the read carries no summary line of its own.

import { useEffect, useState } from 'react';
import {
  changeMilestoneStage,
  fetchMarkDoneCheck,
  type MarkDoneCheck,
  type MilestoneDetail,
  type MilestoneSignOffView,
} from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { messageOf } from '../messageOf';
import { ServerError } from './SignOffBits';
import { useSending } from './useSending';

export interface MarkDoneDialogProps {
  milestone: MilestoneDetail;
  signOff: MilestoneSignOffView;
  onClose: () => void;
  /** Marked done: the caller reloads the milestone (into its Done view). */
  onDone: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function summaryLines(milestone: MilestoneDetail, signOff: MilestoneSignOffView): string[] {
  const accepted = milestone.acs.filter((a) => a.acceptance !== 'open').length;
  const excepted = milestone.acs.filter((a) => a.acceptance === 'accepted_with_exception').length;
  const out = (kind: string) => signOff.outOfScope.filter((o) => o.kind === kind).length;
  return [
    `${plural(milestone.facts.specsDone.done, 'Spec', 'Specs')} Done`,
    ...(milestone.acs.length > 0
      ? [`${plural(accepted, 'milestone AC', 'milestone ACs')} accepted${excepted > 0 ? `, ${excepted} with an exception` : ''}`]
      : []),
    `${out('wont_do')} won't do`,
    `${out('moved')} moved`,
    ...(out('archived') > 0 ? [`${out('archived')} archived elsewhere`] : []),
    ...signOff.issues.filter((i) => i.state !== 'open').map((i) => `${i.issue} ${i.detail}: ${i.stateText}`),
  ];
}

function MarkDoneWarning({ check }: { check: MarkDoneCheck }) {
  const open = check.warnings.openIssues;
  return (
    <div
      role="alert"
      data-testid="signoff-mark-done-warning"
      className="space-y-1 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
    >
      {open.length > 0 && (
        <>
          <p>{`${plural(open.length, 'issue is', 'issues are')} still open and will be left open:`}</p>
          <ul className="list-disc pl-5">
            {open.map((i) => (
              <li key={`${i.onSpec}/${i.issue}`}>{`${i.issue} on ${i.onSpec}: ${i.title}`}</li>
            ))}
          </ul>
          <p>They stay open and are listed on the record.</p>
        </>
      )}
      {check.warnings.noAcs && <p>This milestone has no ACs: nothing was accepted</p>}
    </div>
  );
}

function MarkDoneHeld({ check }: { check: MarkDoneCheck }) {
  return (
    <div data-testid="signoff-mark-done-held" className="space-y-1 text-sm text-secondary">
      <p>Mark done is held:</p>
      <ul className="list-disc pl-5">
        {check.stage !== 'sign_off' && <li>{`${check.handle} is no longer in Sign off`}</li>}
        {check.specsNotDone.map((s) => (
          <li key={s.handle}>{`${s.handle} ${s.title} is not Done`}</li>
        ))}
        {check.acsNotAccepted.map((a) => (
          <li key={a.seq}>{`ac-${a.seq} ${a.statement} is not accepted`}</li>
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

export function MarkDoneDialog({ milestone, signOff, onClose, onDone }: MarkDoneDialogProps) {
  const { check, error } = useMarkDoneCheck(milestone.handle);
  const sending = useSending();
  const openCount = check?.warnings.openIssues.length ?? 0;
  const warns = check !== null && (openCount > 0 || check.warnings.noAcs);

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
      {check && warns && <MarkDoneWarning check={check} />}
      <p className="text-sm text-secondary">This is the milestone's finish line.</p>
      {!check && !error && (
        <p role="status" className="text-sm text-muted">
          Checking what is left…
        </p>
      )}
      {check && !check.ready && <MarkDoneHeld check={check} />}
      {check && (
        <ul data-testid="signoff-mark-done-summary" className="list-disc space-y-0.5 pl-5 text-sm text-primary">
          {summaryLines(milestone, signOff).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <ServerError message={error ?? sending.serverError} />
    </TagDialogShell>
  );
}
