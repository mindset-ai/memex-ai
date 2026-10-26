// spec-591 t-11 — "Scope changes since the original plan", from the callout's Scope changes
// button (Design & UX § Sign off). The original plan line and the scope line are the
// server's (originalPlan.text, facts.scope.text), and so is "Delivered n · n won't do · n
// moved" with "· n removed" and "· n archived elsewhere" when there are any
// (signOff.deliveredText, the Done record sub-line's counts). Below them, the latest
// history rows: spec-590's ruled Scope changes list, unchanged.
//
// SettleNotice is what the last settle said back, shown as sent: the server's std-53
// warnings in a status-warning alert, and its notes (dec-1's Verify note, dec-11's pause)
// as a quiet status. Dismissible; the next settle replaces it.

import type { MilestoneDetail, MilestoneSignOffView } from '../../../../api/milestones';
import { ScopeChanges } from '../progress/scope/ScopeChanges';
import { SCOPE_SUMMARY_ID } from './SignOffCallout';
import type { Settled } from './settled';

export interface SignOffScopeProps {
  milestone: MilestoneDetail;
  signOff: MilestoneSignOffView;
  canWrite: boolean;
  onChanged: () => void;
  /** spec-593: the banner's "Show them", passed through to the Scope changes list. */
  showPending?: boolean;
  onPendingShown?: () => void;
}

export function SignOffScope({ milestone, signOff, canWrite, onChanged, showPending, onPendingShown }: SignOffScopeProps) {
  return (
    <section
      id={SCOPE_SUMMARY_ID}
      data-testid="signoff-scope-summary"
      aria-labelledby="signoff-scope-summary-heading"
      className="space-y-3 rounded-lg border border-edge-subtle px-3.5 py-3"
    >
      <h2 id="signoff-scope-summary-heading" className="text-sm font-semibold text-heading">
        Scope changes since the original plan
      </h2>
      <div className="space-y-0.5 text-sm text-secondary">
        {milestone.originalPlan && <p>{milestone.originalPlan.text}</p>}
        {milestone.facts.scope && <p>{milestone.facts.scope.text}</p>}
        <p>{signOff.deliveredText}</p>
      </div>
      <ScopeChanges
        milestone={milestone}
        canWrite={canWrite}
        onChanged={onChanged}
        showPending={showPending}
        onPendingShown={onPendingShown}
      />
    </section>
  );
}

export function SettleNotice({ notice, onDismiss }: { notice: Settled; onDismiss: () => void }) {
  if (notice.warnings.length === 0 && notice.notes.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="signoff-notice">
      {notice.warnings.length > 0 && (
        <div
          role="alert"
          data-testid="signoff-notice-warnings"
          className="space-y-1 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
        >
          {notice.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      )}
      {notice.notes.length > 0 && (
        <div role="status" data-testid="signoff-notice-notes" className="space-y-1 text-sm text-secondary">
          {notice.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      <button type="button" onClick={onDismiss} className="text-xs font-medium text-accent hover:underline">
        Dismiss
      </button>
    </div>
  );
}
