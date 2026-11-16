// spec-591 t-12 — "Review and accept n ACs" (Design & UX § Milestone acceptance; dec-5;
// ac-4): one dialog listing each open milestone AC with its evidence, each ticked to be
// accepted. Each is accepted as its own write (`acceptMilestoneAc`), one after another,
// never a batch: one refusal can never undo or hide the others. ACs already accepted when
// the dialog opens are left out; one accepted meanwhile by someone else comes back as
// "already accepted" and counts as skipped, not failed, shown in the server's words. A
// refusal saying the page is behind (the milestone went Done) stops the run there.
//
// After a run every AC shows its result, and a summary line says what went through. An
// accepted or skipped AC is done with; a failed one stays ticked, so pressing the button
// again retries only the failures. The page reloads once per run that changed anything,
// or that met a refusal saying the page is behind.
// Closing the dialog (Cancel, Close, Esc) during a run stops it: no AC after the one in
// flight is sent (that one write cannot be recalled; sendOnce has no abort), and the page
// still reloads if anything went through.
// A plain accept only: an exception is the single AC's Accept dialog. No warning, so a
// primary confirm. On the focus-trapped TagDialogShell.
//
// std-35 (t-15): each AC this run accepts is tracked as milestone.ac_accepted with
// with_exception: false (a plain accept); a skipped ("already accepted") or failed AC is not.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTelemetry } from '../../../../hooks/useTelemetry';
import { acceptMilestoneAc, type MilestoneAcView } from '../../../../api/milestones';
import { TagDialogShell } from '../../../TagDialogShell';
import { Button } from '../../../ui/Button';
import { isAlreadyAccepted, OWNER_CALL, refusalOf } from './acceptanceText';
import { EvidenceLines } from './EvidenceLines';

export interface ReviewAllDialogProps {
  milestoneHandle: string;
  /** The milestone's ACs; the accepted ones are left out. */
  acs: readonly MilestoneAcView[];
  onClose: () => void;
  /** Reload the milestone after a run that accepted (or found accepted) any AC. */
  onChanged: () => void;
}

type Result =
  | { kind: 'accepted' }
  | { kind: 'skipped'; message: string }
  /** `stale`: the refusal says the page is behind (e.g. the milestone went Done). */
  | { kind: 'failed'; message: string; stale: boolean };
type Results = Readonly<Record<string, Result>>;

const FORM_ID = 'milestone-ac-review-form';
const countOfAcs = (n: number) => `${n} AC${n === 1 ? '' : 's'}`;

function summaryOf(results: Results): string {
  const all = Object.values(results);
  const tally = (kind: Result['kind']) => all.filter((r) => r.kind === kind).length;
  const parts = [
    `Accepted ${tally('accepted')}.`,
    tally('skipped') > 0 ? `Already accepted ${tally('skipped')}.` : null,
    tally('failed') > 0 ? `Could not accept ${tally('failed')}.` : null,
  ];
  return parts.filter((p) => p !== null).join(' ');
}

const settled = (r: Result | undefined) => r !== undefined && r.kind !== 'failed';

async function acceptOne(milestoneHandle: string, acHandle: string): Promise<Result> {
  try {
    await acceptMilestoneAc(milestoneHandle, acHandle, {});
    return { kind: 'accepted' };
  } catch (err) {
    const { message, stale } = refusalOf(err, 'Could not accept the AC.');
    return isAlreadyAccepted(err) ? { kind: 'skipped', message } : { kind: 'failed', message, stale };
  }
}

export function ReviewAllDialog({ milestoneHandle, acs: all, onClose, onChanged }: ReviewAllDialogProps) {
  // Fixed when the dialog opens, so a reload mid-review never drops a row or its result.
  const [open] = useState(() => all.filter((ac) => ac.acceptedAt === null));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(open.map((ac) => ac.handle)));
  const [results, setResults] = useState<Results>({});
  const [running, setRunning] = useState(false);
  const { track } = useTelemetry(true);
  const pending = open.filter((ac) => ticked.has(ac.handle) && !settled(results[ac.handle]));
  // Set once the dialog closes, so a run in progress sends nothing more.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const close = () => {
    closed.current = true;
    onClose();
  };

  const toggle = (handle: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(handle)) next.delete(handle);
      else next.add(handle);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (running || pending.length === 0) return;
    setRunning(true);
    let changed = false;
    for (const ac of pending) {
      if (closed.current) break;
      const result = await acceptOne(milestoneHandle, ac.handle);
      if (result.kind === 'accepted') track('milestone.ac_accepted', { with_exception: false });
      changed = changed || result.kind !== 'failed' || result.stale;
      setResults((prev) => ({ ...prev, [ac.handle]: result }));
      // The page is behind (e.g. the milestone went Done): the rest would be refused too.
      if (result.kind === 'failed' && result.stale) break;
    }
    if (!closed.current) setRunning(false);
    if (changed) onChanged();
  };

  const ran = Object.keys(results).length > 0;

  return (
    <TagDialogShell
      title={`Review and accept ${countOfAcs(open.length)}`}
      testId="milestone-ac-review-dialog"
      nowrapFooter
      onClose={close}
      width="wide"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={close}>
            {ran ? 'Close' : 'Cancel'}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={running || pending.length === 0}>
            {`Accept ${countOfAcs(pending.length)}`}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-xs text-muted">{OWNER_CALL} Each AC is accepted on its own.</p>
        <ul className="divide-y divide-edge-subtle">
          {open.map((ac, i) => (
            <ReviewItem
              key={ac.id}
              milestoneHandle={milestoneHandle}
              ac={ac}
              ticked={ticked.has(ac.handle)}
              result={results[ac.handle]}
              disabled={running}
              autoFocus={i === 0}
              onToggle={() => toggle(ac.handle)}
            />
          ))}
        </ul>
        {ran && (
          <p role="status" data-testid="milestone-ac-review-summary" className="text-sm text-primary">
            {summaryOf(results)}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}

function ReviewItem({
  milestoneHandle,
  ac,
  ticked,
  result,
  disabled,
  autoFocus,
  onToggle,
}: {
  milestoneHandle: string;
  ac: MilestoneAcView;
  ticked: boolean;
  result: Result | undefined;
  disabled: boolean;
  autoFocus: boolean;
  onToggle: () => void;
}) {
  const id = `milestone-ac-review-${ac.handle}`;
  return (
    <li data-testid="milestone-ac-review-item" data-ac={ac.handle} className="space-y-1 py-2.5">
      <div className="flex items-start gap-2">
        <input
          id={id}
          type="checkbox"
          className="mt-1"
          checked={ticked}
          disabled={disabled || settled(result)}
          onChange={onToggle}
          aria-label={`Accept ${ac.handle}`}
          data-autofocus={autoFocus ? true : undefined}
        />
        <label htmlFor={id} className="min-w-0 text-sm text-primary">
          <span className="whitespace-pre-wrap">{ac.statement}</span>
          <span className="block font-mono text-xs text-muted">{ac.handle}</span>
        </label>
      </div>
      <div className="pl-5">
        <EvidenceLines milestoneHandle={milestoneHandle} ac={ac} removerUserId={null} onChanged={() => undefined} />
        <ItemResult result={result} />
      </div>
    </li>
  );
}

function ItemResult({ result }: { result: Result | undefined }) {
  if (!result) return null;
  if (result.kind === 'failed') {
    return (
      <p role="alert" data-testid="milestone-ac-review-result" className="text-xs text-status-danger-text">
        {result.message}
      </p>
    );
  }
  return (
    <p data-testid="milestone-ac-review-result" className="text-xs text-status-success-text">
      {result.kind === 'accepted' ? 'Accepted' : result.message}
    </p>
  );
}
