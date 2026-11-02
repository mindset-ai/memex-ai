// spec-418 t-6, rewritten by spec-599 t-5 (dec-3) — the Delete confirm for a tag no Spec
// carries and no milestone holds, such as a typo: the only tag a Delete removes.
//
//   Title "Delete [tag]" / "No Spec carries it. This can't be undone." / Cancel, Delete tag
//   (danger).
//
// A carried tag never reaches this dialog (TagCarriedDialog offers Archive instead), nor
// does a milestone's tag (TagMilestoneDialog). The page picks the dialog from the
// catalogue it holds; a refusal the server makes anyway, because the page was stale, is
// answered by the page swapping in the right dialog. Any other failure stays here, with
// the server's plain reason and the button live to retry (spec-418 ac-34).

import { useId } from 'react';
import { Button } from './ui';
import { TagDialogShell } from './TagDialogShell';
import { useDialogAction } from './useDialogAction';

interface TagDeleteDialogProps {
  /** The tag as a person reads it, `scope::value` or the flat value. */
  label: string;
  /** Delete it. Rejects with the server's plain reason to keep the dialog open. */
  onDelete: () => Promise<void>;
  onClose: () => void;
}

export function TagDeleteDialog({ label, onDelete, onClose }: TagDeleteDialogProps) {
  const { submitting, error, run } = useDialogAction(onDelete, onClose);
  const descId = useId();
  return (
    <TagDialogShell
      title={`Delete ${label}`}
      testId="tag-delete-dialog"
      onClose={onClose}
      describedBy={descId}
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
            onClick={() => void run()}
            disabled={submitting}
          >
            {submitting ? 'Deleting…' : 'Delete tag'}
          </Button>
        </>
      }
    >
      <p id={descId} data-testid="tag-delete-text" className="text-sm text-body">
        No Spec carries it. This can't be undone.
      </p>
      {error && (
        <p role="alert" data-testid="tag-dialog-block" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}
    </TagDialogShell>
  );
}
