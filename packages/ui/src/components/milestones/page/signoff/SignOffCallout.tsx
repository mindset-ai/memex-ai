// spec-591 t-11 — the callout at the top of Sign off (Design & UX § Sign off; dec-6), the
// prototype's "beforedone" box. Its words are the server's (signOff.callout, markDone):
// - the main line: the bold title and the blocking counts ("Before Mark done: …"), or
//   "Ready. Every Spec is Done and every milestone AC is accepted.";
// - below it, quieter and on a line of its own, the advisory open-issue count. The
//   blocking and the advisory counts never share a line or a visual weight;
// - the actions: Scope changes (shows the summary below; for every visitor), Back to In
//   progress (t-10's StageReasonButton) and Mark milestone done, both for a writer only.
//   Mark done is disabled until every Spec is Done and every AC is accepted, with one line
//   per missing condition under it (markDone.blockers); open issues never disable it.

import type { MilestoneDetail, MilestoneSignOffView } from '../../../../api/milestones';
import { Button } from '../../../ui/Button';
import { StageReasonButton } from '../stage/StageReasonDialog';

export interface SignOffCalloutProps {
  milestone: MilestoneDetail;
  signOff: MilestoneSignOffView;
  canWrite: boolean;
  onChanged: () => void;
  scopeOpen: boolean;
  onToggleScope: () => void;
  onMarkDone: () => void;
}

export const SCOPE_SUMMARY_ID = 'signoff-scope-summary';

export function SignOffCallout({
  milestone,
  signOff,
  canWrite,
  onChanged,
  scopeOpen,
  onToggleScope,
  onMarkDone,
}: SignOffCalloutProps) {
  const { callout, markDone } = signOff;
  const ready = markDone.ready;
  return (
    <div
      data-testid="signoff-callout"
      className={`space-y-2 rounded-lg border px-3.5 py-3 text-sm ${ready ? 'border-edge' : 'border-edge-subtle'} bg-surface`}
    >
      <p data-testid="signoff-callout-main" className="text-primary">
        <strong className="font-semibold text-heading">{callout.title}</strong> {callout.body}
      </p>
      {callout.advisory && (
        <p data-testid="signoff-callout-advisory" className="text-xs text-muted">
          {callout.advisory}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={onToggleScope}
          aria-expanded={scopeOpen}
          aria-controls={scopeOpen ? SCOPE_SUMMARY_ID : undefined}
          data-testid="signoff-scope-toggle"
        >
          Scope changes
        </Button>
        {canWrite && (
          <>
            <StageReasonButton move="back" milestone={milestone} onChanged={onChanged} />
            <Button
              type="button"
              variant={ready ? 'primary' : 'secondary'}
              disabled={!ready}
              aria-describedby={ready ? undefined : 'signoff-mark-done-blockers'}
              onClick={onMarkDone}
              data-testid="signoff-mark-done"
            >
              Mark milestone done
            </Button>
          </>
        )}
      </div>
      {canWrite && markDone.blockers.length > 0 && (
        <ul id="signoff-mark-done-blockers" data-testid="signoff-mark-done-blockers" className="space-y-0.5 text-xs text-muted">
          {markDone.blockers.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
