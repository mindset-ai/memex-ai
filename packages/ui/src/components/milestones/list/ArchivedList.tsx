// spec-599 t-4 — the Milestones page's Archived tab list (dec-4; ac-9).
//
// The archived milestones in the order the server sent them (newest archive first). Each row
// is the Priorities row's card: the name (a link to its read-only page), then ms-N and the
// owner; the stage as the Priorities list's pips and label (StageCell), never a pill; the
// Spec count; the server's archive line, "Archived [date] by [person]: [reason]", as sent;
// and Restore for a writer. No intro text above the rows, no drag, no rank.
//
// Restore opens the Restore dialog (dec-5's words). After it the caller reads the lists
// again and moves focus (`onRestored`, run once the dialog has gone), since the row and its
// Restore button go with the restore.

import { Link } from 'react-router-dom';
import type { ArchivedMilestoneItem, MilestoneStage } from '../../../api/milestones';
import { tenantPath } from '../../../utils/tenantUrl';
import { Button } from '../../ui/Button';
import { useMilestoneArchiveDialog } from '../archive/useMilestoneArchiveDialog';
import { StageCell } from './StageCell';

export interface ArchivedListProps {
  /** Newest archive first, as the server sent them. */
  items: readonly ArchivedMilestoneItem[];
  /** False for a read-only visitor: no Restore. */
  canWrite: boolean;
  /** A restore committed (after the dialog closed): the caller reads again and moves focus. */
  onRestored: (restored: { handle: string; stage: MilestoneStage }) => void;
}

const EMPTY = 'No milestones are archived.';
const ROW_GRID =
  'flex flex-wrap items-center gap-x-4 gap-y-2 md:grid md:grid-cols-[minmax(0,1fr)_7rem_5rem_minmax(0,1.3fr)_auto]';

const specs = (n: number) => `${n} ${n === 1 ? 'Spec' : 'Specs'}`;

function ArchivedRow({ item, onRestore }: { item: ArchivedMilestoneItem; onRestore: (() => void) | null }) {
  return (
    <li
      data-testid="archived-milestone-row"
      data-handle={item.handle}
      className={`${ROW_GRID} rounded-lg border border-edge-subtle bg-panel px-3 py-2.5`}
    >
      <span className="flex min-w-0 basis-full flex-col gap-0.5 md:basis-auto">
        <Link
          to={tenantPath(`/milestones/${item.handle}`)}
          className="block min-w-0 truncate text-sm font-semibold text-heading hover:underline"
        >
          {item.title}
        </Link>
        <span data-testid="archived-milestone-meta" className="text-[11px] text-muted">
          <span className="font-mono">{item.handle}</span>
          {' · '}
          {item.owner?.name ?? 'no owner'}
        </span>
      </span>
      <StageCell stage={item.stage} />
      <span data-testid="archived-milestone-specs" className="text-xs text-secondary whitespace-nowrap">
        {specs(item.specCount)}
      </span>
      <span data-testid="archived-milestone-line" className="min-w-0 text-xs text-secondary wrap-break-word">
        {item.archive.text}
      </span>
      <span className="flex justify-end">
        {onRestore && (
          <Button type="button" variant="secondary" size="sm" aria-label={`Restore ${item.title}`} onClick={onRestore}>
            Restore
          </Button>
        )}
      </span>
    </li>
  );
}

export function ArchivedList({ items, canWrite, onRestored }: ArchivedListProps) {
  const restore = useMilestoneArchiveDialog(
    () => {},
    ({ request }) => onRestored({ handle: request.milestone.handle, stage: request.milestone.stage }),
  );
  if (items.length === 0) {
    return (
      <>
        <p
          data-testid="archived-milestones-empty"
          className="rounded-lg border border-dashed border-edge-subtle px-6 py-10 text-center text-sm text-secondary"
        >
          {EMPTY}
        </p>
        {restore.dialog}
      </>
    );
  }
  return (
    <>
      <ul aria-label="Archived milestones, newest first" data-testid="archived-milestones-list" className="space-y-1.5">
        {items.map((item) => (
          <ArchivedRow
            key={item.id}
            item={item}
            onRestore={
              canWrite
                ? () =>
                    restore.open({
                      mode: 'restore',
                      milestone: { handle: item.handle, title: item.title, stage: item.stage, tag: item.tag },
                    })
                : null
            }
          />
        ))}
      </ul>
      {restore.dialog}
    </>
  );
}
