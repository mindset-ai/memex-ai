// spec-591 t-13 — the Milestones page's Done tab list (dec-10; Design & UX § Milestones
// page: the Done tab; ac-25, ac-6).
//
// The Done milestones in the order the server sent them: newest first by done_at. Each
// row: name and ms-N · the done date · the target with "N days early / late" · "Planned n
// · delivered n · n won't do · n moved" · "n exceptions" where any · "reopened n×" where
// any. Every word is the server's (`statusText` "Done 24 Oct 2026", and the row's `done`
// summary from its frozen record, whose `targetLine` reads "Target 30 Oct 2026 · 2 days
// late" or "No target date"), shown unchanged — no date maths and no joining here.
//
// t-25 (issue-7, dec-9): the row also shows the Done record's time line, `timeText`, written
// by the same server function as the record's timeline row: "14 days, 11 active", then
// "· paused 3 days" and "· reopened once" only when there are any. That line carries the
// reopens, so the row no longer shows `reopenedText` on its own as well.
//
// No drag, no rank and no ⋯ menu: a Done milestone keeps its rank key but is not ranked
// while Done (dec-9). The row is spec-590's card shape (MilestoneRow), without its grid.
// The list knows nothing about the server.

import { Link } from 'react-router-dom';
import type { MilestoneListItem } from '../../../api/milestones';
import { tenantPath } from '../../../utils/tenantUrl';

export interface DoneListProps {
  /** Newest first, as the server sent them. */
  items: readonly MilestoneListItem[];
}

const EMPTY = 'No milestones are done yet.';

function DoneRow({ item }: { item: MilestoneListItem }) {
  const done = item.done;
  return (
    <li
      data-testid="done-milestone-row"
      data-handle={item.handle}
      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg border border-edge-subtle bg-panel px-3 py-2.5"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <Link
            to={tenantPath(`/milestones/${item.handle}`)}
            className="min-w-0 truncate text-sm font-semibold text-heading hover:underline"
          >
            <span data-testid="done-milestone-title">{item.title}</span>
          </Link>
          <span className="font-mono text-[11px] text-muted">{item.handle}</span>
        </span>
        {done && (
          <span data-testid="done-milestone-summary" className="text-xs text-secondary">
            {done.summaryText}
          </span>
        )}
        {done && (
          <span className="flex flex-wrap gap-x-3 text-xs text-muted">
            <span data-testid="done-milestone-time">{done.timeText}</span>
            {done.exceptionsText && <span data-testid="done-milestone-exceptions">{done.exceptionsText}</span>}
          </span>
        )}
      </span>
      <span className="flex flex-col items-start gap-0.5 text-xs sm:items-end">
        <span data-testid="done-milestone-date" className="font-semibold text-secondary">
          {item.statusText}
        </span>
        <span data-testid="done-milestone-target" className="text-muted">
          {done ? done.targetLine : item.targetLabel}
        </span>
      </span>
    </li>
  );
}

export function DoneList({ items }: DoneListProps) {
  if (items.length === 0) {
    return (
      <p
        data-testid="done-milestones-empty"
        className="rounded-lg border border-dashed border-edge-subtle px-6 py-10 text-center text-sm text-secondary"
      >
        {EMPTY}
      </p>
    );
  }
  return (
    <ul aria-label="Done milestones, newest first" data-testid="done-milestones-list" className="space-y-1.5">
      {items.map((item) => (
        <DoneRow key={item.id} item={item} />
      ))}
    </ul>
  );
}
