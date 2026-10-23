// spec-418 t-6 — the Delete-tag confirm. Delete NEVER blocks (ac-15); the confirm
// only names the blast radius before removing.
//
// Copy is load-bearing only (ac-24): a tag still on N Specs shows "Still in use on
// N Specs" and the button reads "Delete from N Specs"; a 0-Spec tag drops the
// warning entirely and reads simply "Delete". Deleting unlinks the tag from those
// Specs — the Specs themselves are untouched. The named post-delete confirmation
// toast ("Deleted '…' from N Specs", ac-36) is raised by the surface, not here.
//
// spec-590 t-37 — the one exception to "never blocks": a tag bound to a milestone
// (ac-30). The catalogue says so up front, so the binding message replaces the
// Spec-count line and the confirm is disabled before anyone presses it (issue-6). A
// server refusal coded TAG_MILESTONE_BOUND — a binding made after the page loaded —
// disables the confirm too, so a refused request is never repeated by pressing again;
// any other failure (network, 5xx) leaves it live to retry (ac-34).

import { useId, useState } from 'react';
import { Button } from './ui';
import { TagDialogShell, formatTagString } from './TagDialogShell';
import { isTagMilestoneBound, type TagMilestone } from '../api/docs';
import { TagBindingNotice } from './milestones/TagBindingNotice';

interface TagLike {
  id: string;
  scope: string | null;
  value: string;
  assignedCount: number;
  /** The milestone bound to the tag, if any (spec-590 t-37). */
  milestone?: TagMilestone | null;
}

interface TagDeleteDialogProps {
  tag: TagLike;
  /** Remove the tag. Rejects (with the server's plain reason) to keep the dialog
   *  open and surface the failure (ac-34). */
  onDelete: () => Promise<void>;
  onClose: () => void;
  /** The server already refused deleting this tag as a milestone's (the surface
   *  remembers it across reopening the dialog): the confirm stays disabled (t-37). */
  refused?: boolean;
}

export function TagDeleteDialog({ tag, onDelete, onClose, refused = false }: TagDeleteDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [refusedHere, setRefusedHere] = useState(false);
  const noticeId = useId();

  const n = tag.assignedCount;
  const inUse = n > 0;
  const label = formatTagString(tag);
  const milestone = tag.milestone ?? null;
  const blocked = milestone !== null || refused || refusedHere;

  async function handleDelete() {
    if (submitting || blocked) return;
    setSubmitting(true);
    setServerError(null);
    try {
      await onDelete();
      onClose();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err));
      if (isTagMilestoneBound(err)) setRefusedHere(true);
      setSubmitting(false);
    }
  }

  return (
    <TagDialogShell
      title="Delete tag"
      testId="tag-delete-dialog"
      onClose={onClose}
      describedBy={milestone ? noticeId : undefined}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="tag-dialog-cancel"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            data-testid="tag-dialog-confirm"
            onClick={() => void handleDelete()}
            disabled={submitting || blocked}
          >
            {submitting ? 'Deleting…' : inUse && !blocked ? `Delete from ${n} Spec${n === 1 ? '' : 's'}` : 'Delete'}
          </Button>
        </>
      }
    >
      <p data-testid="tag-delete-prompt" className="text-sm text-body">
        Delete <span className="font-medium text-heading">{label}</span>?
      </p>
      {milestone ? (
        <TagBindingNotice
          id={noticeId}
          label={label}
          milestone={milestone}
          action="delete"
          tagGroup={tag.scope ?? ''}
        />
      ) : inUse && (
        <p data-testid="tag-delete-blast" className="text-sm text-status-warning-text">
          Still in use on {n} Spec{n === 1 ? '' : 's'} — deleting removes it from{' '}
          {n === 1 ? 'that Spec' : 'those Specs'} (the Spec{n === 1 ? '' : 's'} stay).
        </p>
      )}
      {/* Once the binding is known the notice says it all; the server's own reason names
          the milestone even with the switch off (ac-38), so it is not shown beside it. */}
      {serverError && !milestone && (
        <p role="alert" data-testid="tag-dialog-block" className="text-sm text-status-danger-text">
          {serverError}
        </p>
      )}
    </TagDialogShell>
  );
}
