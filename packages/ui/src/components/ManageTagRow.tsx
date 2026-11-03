// spec-418 t-5/t-6, moved out of pages/ManageTags.tsx by spec-599 t-5 — one live row of
// the Manage Tags catalogue: the reused chip, the assigned-count bar and number, and the
// row actions.
//
// spec-599 dec-3: every row shows Rename, Archive and Delete, and Delete is never hidden
// or disabled. A refused Delete or Archive opens a dialog that says why and offers the way
// forward; the page picks it. dec-4: a live milestone's tag row links its ms-N, with no
// note text (with Milestones switched off the catalogue names no milestone, so there is
// no link). The buttons are real <button>s, each named for its tag, so a keyboard user
// reaches and invokes them, and focus comes back to them when their dialog closes.

import { Link } from 'react-router-dom';
import type { TagWithCount } from '../api/docs';
import { Button } from './ui';
import { TagChip } from './TagChip';
import { formatTagString } from './TagDialogShell';
import { useMilestoneHref } from './tagLinks';

interface ManageTagRowProps {
  tag: TagWithCount;
  /** The busiest live tag's count: the bars read as a comparison. */
  maxCount: number;
  canWrite: boolean;
  onRename: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

function MilestoneLink({ handle }: { handle: string }) {
  const href = useMilestoneHref(handle);
  return (
    <Link to={href} data-testid="tag-row-milestone" className="font-mono text-xs text-accent hover:underline">
      {handle}
    </Link>
  );
}

export function ManageTagRow({ tag, maxCount, canWrite, onRename, onArchive, onDelete }: ManageTagRowProps) {
  const pct = maxCount > 0 ? Math.round((tag.assignedCount / maxCount) * 100) : 0;
  const label = formatTagString(tag);
  const handle = tag.milestone && 'handle' in tag.milestone ? tag.milestone.handle : null;
  return (
    <li data-testid="tag-row" className="flex items-center gap-3 px-3 py-2">
      <div className="flex flex-none items-center gap-2">
        <TagChip tag={tag} />
        {handle && <MilestoneLink handle={handle} />}
      </div>

      {/* Assigned-count: a proportional bar + the number, read as "how used". */}
      <div className="ml-2 flex flex-1 items-center gap-2 min-w-0">
        <div
          data-testid="tag-count-bar"
          className="h-1.5 max-w-40 flex-1 overflow-hidden rounded-full bg-overlay"
          role="presentation"
        >
          <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
        </div>
        <span
          data-testid="tag-count"
          className="flex-none w-8 text-right text-xs tabular-nums text-secondary"
          title={`${tag.assignedCount} Spec${tag.assignedCount === 1 ? '' : 's'}`}
        >
          {tag.assignedCount}
        </span>
      </div>

      {canWrite && (
        <div className="flex flex-none items-center gap-1">
          <Button type="button" variant="ghost" size="sm" data-testid="tag-rename" data-tag-id={tag.id} data-tag-action="rename" aria-label={`Rename ${label}`} onClick={onRename}>
            Rename
          </Button>
          <Button type="button" variant="ghost" size="sm" data-testid="tag-archive" data-tag-id={tag.id} data-tag-action="archive" aria-label={`Archive ${label}`} onClick={onArchive}>
            Archive
          </Button>
          <Button type="button" variant="ghost" size="sm" data-testid="tag-delete" data-tag-id={tag.id} data-tag-action="delete" aria-label={`Delete ${label}`} onClick={onDelete}>
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
