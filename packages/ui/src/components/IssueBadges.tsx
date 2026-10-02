import type { Issue, IssueStatus, IssueType } from '../api/types';
import { Badge } from './ui';

// An issue's type and status, as the tabbed IssuePanel labels them, and its one-line
// meta. One place for both pages (spec-578 t-17), so "won't fix" or the type's colour
// never read differently on the new Spec page.
const TYPE_LABEL: Record<IssueType, string> = { bug: 'bug', todo: 'todo' };

// Type → Badge status token, status-aware (spec-188 ac-5): the pronounced type colour
// (bug = red/danger) is the call-to-action of an OPEN issue. Once the issue leaves
// `open`, the type chip recedes to the neutral grey so resolved issues stop shouting.
function typeTone(issue: Issue): string {
  if (issue.status !== 'open') return 'archived';
  return issue.type === 'bug' ? 'blocked' : 'archived';
}

// Status → Badge status token. `open` reads as a live task; converted / resolved /
// wont_fix wind down the visual weight.
const STATUS_BADGE: Record<IssueStatus, string> = {
  open: 'in_progress',
  converted: 'archived',
  resolved: 'complete',
  wont_fix: 'archived',
};

const STATUS_LABEL: Record<IssueStatus, string> = {
  open: 'open',
  converted: 'converted',
  resolved: 'resolved',
  wont_fix: "won't fix",
};

/** The type badge, the status badge and the severity, in IssuePanel's order. */
export function IssueBadges({ issue }: { issue: Issue }) {
  return (
    <>
      <span data-testid="issue-type" data-tone={typeTone(issue)} className="inline-flex">
        <Badge status={typeTone(issue)} label={TYPE_LABEL[issue.type]} />
      </span>
      <Badge status={STATUS_BADGE[issue.status]} label={STATUS_LABEL[issue.status]} />
      {issue.severity && <span className="text-[11px] text-muted">{issue.severity}</span>}
    </>
  );
}

/** "issue-N · type · status · severity X · raised <date>". */
export function IssueMeta({ issue }: { issue: Issue }) {
  return (
    <p data-testid="issue-meta" className="text-[11px] text-muted">
      issue-{issue.seq} · {TYPE_LABEL[issue.type]} · {STATUS_LABEL[issue.status]}
      {issue.severity ? <> · severity {issue.severity}</> : null} · raised {new Date(issue.createdAt).toLocaleDateString()}
    </p>
  );
}
