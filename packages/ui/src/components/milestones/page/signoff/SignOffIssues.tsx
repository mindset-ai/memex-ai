// spec-591 t-11 — Open issues on these Specs (Design & UX § Sign off; dec-12), shown only
// when the read lists any. The read lists the issues on member Specs in Build, Verify or
// Done only: a Spec that hasn't started is moved or dropped above, and its issues go with
// it (ac-1). This list shows exactly what it sends, in its order.
//
// Each row is in SpecRow's two-line shape: the issue glyph (aria-hidden), the handle above
// the title, then the server's "on spec-N · bug", and the state on the right. An open row
// offers Won't fix, Convert to task and Convert to Spec, to a writer only; a settled one
// shows its outcome, the server's stateText ("Won't fix: <reason>", "→ t-3 on spec-4",
// "→ spec-9 in ms-2").

import type { RefObject } from 'react';
import type { MilestoneSignOffIssue } from '../../../../api/milestones';
import { MapGlyph } from '../../../../spec-map/MapGlyph';
import type { ItemState } from '../../../../spec-map/buildMapLayout';
import { Button } from '../../../ui/Button';
import { SectionHeading } from '../SectionHeading';

export type IssueAct = 'wontFix' | 'task' | 'spec';

export interface SignOffIssuesProps {
  issues: readonly MilestoneSignOffIssue[];
  canWrite: boolean;
  onAct: (act: IssueAct, issue: MilestoneSignOffIssue) => void;
  /** The section, focused after an issue is settled. */
  sectionRef: RefObject<HTMLElement | null>;
}

const HELPER =
  "Only for Specs that are built or being built. A Spec that hasn't started is moved or dropped above, and its issues go with it.";

const ACTS: ReadonlyArray<{ act: IssueAct; label: string }> = [
  { act: 'wontFix', label: "Won't fix" },
  { act: 'task', label: 'Convert to task' },
  { act: 'spec', label: 'Convert to Spec' },
];

function glyphState(issue: MilestoneSignOffIssue): ItemState {
  if (issue.state === 'open') return 'active';
  return issue.state === 'wont_fix' ? 'ghost' : 'settled';
}

function IssueRow({ issue, canWrite, onAct }: { issue: MilestoneSignOffIssue } & Omit<SignOffIssuesProps, 'issues' | 'sectionRef'>) {
  const open = issue.state === 'open';
  return (
    <li
      data-testid={`signoff-issue-${issue.onSpec}-${issue.issue}`}
      className="flex flex-wrap items-center gap-3 rounded-lg border border-edge-subtle bg-page px-3 py-2.5"
    >
      <MapGlyph kind="issue" state={glyphState(issue)} size={18} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted wrap-break-word">
          <span className="font-mono">{issue.issue}</span>
          {' · '}
          {issue.detail}
        </p>
        <p className={`text-sm wrap-break-word ${open ? 'text-primary' : 'text-secondary'}`}>{issue.title ?? issue.issue}</p>
      </div>
      {open ? (
        <>
          <span className="flex-none rounded-full border border-edge-subtle px-2 py-0.5 text-[11px] font-medium text-secondary">
            {issue.stateText}
          </span>
          {canWrite && (
            <span className="flex flex-none flex-wrap gap-1.5">
              {ACTS.map(({ act, label }) => (
                <Button
                  key={act}
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label={`${label}: ${issue.issue}`}
                  onClick={() => onAct(act, issue)}
                >
                  {label}
                </Button>
              ))}
            </span>
          )}
        </>
      ) : (
        <span data-testid="signoff-outcome" className="flex-none text-xs text-muted">
          {issue.stateText}
        </span>
      )}
    </li>
  );
}

export function SignOffIssues({ issues, canWrite, onAct, sectionRef }: SignOffIssuesProps) {
  if (issues.length === 0) return null;
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="signoff-issues-heading"
      className="space-y-2 focus:outline-hidden"
    >
      <SectionHeading id="signoff-issues-heading" helper={HELPER}>
        Open issues on these Specs
      </SectionHeading>
      <ul aria-labelledby="signoff-issues-heading" className="space-y-1.5">
        {issues.map((issue) => (
          <IssueRow key={`${issue.onSpec}/${issue.issue}`} issue={issue} canWrite={canWrite} onAct={onAct} />
        ))}
      </ul>
    </section>
  );
}
