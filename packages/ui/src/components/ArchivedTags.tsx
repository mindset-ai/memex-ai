// spec-599 t-5 (dec-4) — the "Archived (n)" accordion at the foot of Manage Tags: the one
// place archived tags are listed (ac-4). Collapsed by default, with no explanation text.
//
// Each row reads "Archived [date] by [person]" and offers "Filter the board" (the only
// place an archived tag is a board filter, dec-1) and Restore. An archived milestone's tag
// is restored only with its milestone, so its row reads "Archived with ms-N" and offers
// Open ms-N instead. With Milestones switched off the catalogue names no milestone, and
// the row is a plain archived tag's (ac-22), with no Restore: one that can never succeed
// is not offered.
//
// The toggle is a real <button> with aria-expanded / aria-controls; the page lands focus
// on it (by its testid) when an archived or restored row leaves the list.

import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TagWithCount } from '../api/docs';
import { formatWhen } from '../utils/format';
import { Button } from './ui';
import { TagChip } from './TagChip';
import { formatTagString } from './TagDialogShell';
import { useBoardHrefForTag, useMilestoneHref } from './tagLinks';

interface ArchivedTagsProps {
  tags: readonly TagWithCount[];
  canWrite: boolean;
  /** The tags whose Restore is in flight. */
  restoringIds: ReadonlySet<string>;
  /** Why the last Restore failed, if it did. */
  restoreError: string | null;
  onRestore: (tag: TagWithCount) => void;
}

const LINK_CLASS = 'text-xs font-medium text-accent hover:underline';

function specCount(n: number): string {
  return n === 1 ? '1 Spec' : `${n} Specs`;
}

function archiveLine(tag: TagWithCount): string {
  const when = formatWhen(tag.archivedAt);
  const by = tag.archivedByName?.trim();
  return ['Archived', when, by ? `by ${by}` : null].filter(Boolean).join(' ');
}

function MilestoneArchivedActions({ handle }: { handle: string }) {
  const href = useMilestoneHref(handle);
  return (
    <Link to={href} className={LINK_CLASS}>
      Open {handle}
    </Link>
  );
}

function PlainArchivedActions({
  tag,
  canWrite,
  restoring,
  onRestore,
}: {
  tag: TagWithCount;
  canWrite: boolean;
  restoring: boolean;
  onRestore: () => void;
}) {
  const boardHref = useBoardHrefForTag(tag);
  return (
    <>
      <Link to={boardHref} className={LINK_CLASS}>
        Filter the board
      </Link>
      {canWrite && !tag.milestone && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="archived-tag-restore"
          data-tag-id={tag.id}
          data-tag-action="restore"
          aria-label={`Restore ${formatTagString(tag)}`}
          disabled={restoring}
          onClick={onRestore}
        >
          {restoring ? 'Restoring…' : 'Restore'}
        </Button>
      )}
    </>
  );
}

function ArchivedTagRow({
  tag,
  canWrite,
  restoring,
  onRestore,
}: {
  tag: TagWithCount;
  canWrite: boolean;
  restoring: boolean;
  onRestore: () => void;
}) {
  const handle = tag.milestone && 'handle' in tag.milestone ? tag.milestone.handle : null;
  return (
    <li data-testid="archived-tag-row" className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
      <div className="min-w-0 flex-1">
        <TagChip tag={tag} />
      </div>
      <span data-testid="archived-tag-count" className="w-20 flex-none text-xs tabular-nums text-secondary">
        {specCount(tag.assignedCount)}
      </span>
      <span data-testid="archived-tag-line" className="w-56 flex-none text-xs text-muted">
        {handle ? `Archived with ${handle}` : archiveLine(tag)}
      </span>
      <div className="flex flex-none items-center justify-end gap-3">
        {handle ? (
          <MilestoneArchivedActions handle={handle} />
        ) : (
          <PlainArchivedActions tag={tag} canWrite={canWrite} restoring={restoring} onRestore={onRestore} />
        )}
      </div>
    </li>
  );
}

export function ArchivedTags({ tags, canWrite, restoringIds, restoreError, onRestore }: ArchivedTagsProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <section data-testid="archived-tags" className="border-t border-edge-subtle pt-2">
      <h2 className="m-0">
        <button
          type="button"
          data-testid="archived-tags-toggle"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 rounded-sm py-2 text-left text-sm font-semibold text-heading hover:text-primary"
        >
          <span aria-hidden="true" className={`inline-block w-3 text-xs text-muted transition-transform ${open ? 'rotate-90' : ''}`}>
            ▸
          </span>
          Archived ({tags.length})
        </button>
      </h2>
      {restoreError && (
        <div role="alert" data-testid="archived-tags-error" className="mb-2 text-sm text-status-danger-text">
          {restoreError}
        </div>
      )}
      {open && (
        <ul id={listId} className="divide-y divide-edge-subtle rounded-lg border border-edge-subtle">
          {tags.map((t) => (
            <ArchivedTagRow
              key={t.id}
              tag={t}
              canWrite={canWrite}
              restoring={restoringIds.has(t.id)}
              onRestore={() => onRestore(t)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
