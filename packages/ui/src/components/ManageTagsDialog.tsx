// spec-599 t-5 — which Manage Tags dialog is open, and which one a row action opens.
//
// dec-3: Delete opens the milestone dialog for a milestone's tag, "can't be deleted" (with
// Archive instead) for a tag Specs carry, and the Delete confirm only for a tag no Spec
// carries. dec-3/dec-4: Archive opens the milestone dialog for a milestone's tag, else the
// Archive confirm. Decided from the catalogue the page holds; a stale page meeting the
// server's refusal swaps the dialog itself (pages/ManageTags.tsx).
//
// Each dialog reads its tag as the catalogue has it now (the page's liveTag), so a re-read
// after a refusal brings the current count or binding in. Rename keeps its opening snapshot:
// its own optimistic update renames the row under the open field.

import type { TagWithCount } from '../api/docs';
import { TagCreateDialog } from './TagCreateDialog';
import { TagRenameDialog } from './TagRenameDialog';
import { TagDeleteDialog } from './TagDeleteDialog';
import { TagArchiveDialog, TagCarriedDialog, TagMilestoneDialog } from './TagArchiveDialogs';
import { formatTagString } from './TagDialogShell';

type TagDialogMode = 'rename' | 'archive' | 'delete' | 'carried' | 'milestone';

/** The open dialog (only ever one: they're modal), or null. */
export type DialogState = { mode: 'create' } | { mode: TagDialogMode; tag: TagWithCount } | null;

/** The dialog a row's Delete opens. */
export function dialogForDelete(tag: TagWithCount): DialogState {
  if (tag.milestone) return { mode: 'milestone', tag };
  return { mode: tag.assignedCount > 0 ? 'carried' : 'delete', tag };
}

/** The dialog a row's Archive opens. */
export function dialogForArchive(tag: TagWithCount): DialogState {
  return { mode: tag.milestone ? 'milestone' : 'archive', tag };
}

type TagInput = { scope: string | null; value: string };

interface ManageTagsDialogProps {
  dialog: DialogState;
  /** The whole catalogue: Rename's duplicate pre-check covers archived names too. */
  tags: readonly TagWithCount[];
  live: readonly TagWithCount[];
  archived: readonly TagWithCount[];
  tagGroup: string | null;
  /** The tag as the catalogue has it now. */
  liveTag: (snapshot: TagWithCount) => TagWithCount;
  /** Close THIS dialog (a no-op if another has replaced it). */
  onClose: (d: DialogState) => void;
  onCreate: (input: TagInput) => Promise<void>;
  onRename: (tag: TagWithCount, input: TagInput) => Promise<void>;
  onArchive: (tag: TagWithCount) => Promise<void>;
  onDelete: (tag: TagWithCount) => Promise<void>;
}

export function ManageTagsDialog(props: ManageTagsDialogProps) {
  const { dialog, onClose } = props;
  if (!dialog) return null;
  const close = () => onClose(dialog);
  if (dialog.mode === 'create') {
    return (
      <TagCreateDialog existingTags={props.live} archivedTags={props.archived} onCreate={props.onCreate} onClose={close} />
    );
  }
  if (dialog.mode === 'rename') {
    return (
      <TagRenameDialog
        tag={dialog.tag}
        tagGroup={props.tagGroup}
        existingTags={props.tags}
        onRename={(input) => props.onRename(dialog.tag, input)}
        onClose={close}
      />
    );
  }
  const tag = props.liveTag(dialog.tag);
  const label = formatTagString(tag);
  switch (dialog.mode) {
    case 'archive':
      return (
        <TagArchiveDialog label={label} assignedCount={tag.assignedCount} onArchive={() => props.onArchive(tag)} onClose={close} />
      );
    case 'carried':
      return (
        <TagCarriedDialog label={label} assignedCount={tag.assignedCount} onArchive={() => props.onArchive(tag)} onClose={close} />
      );
    case 'delete':
      return <TagDeleteDialog label={label} onDelete={() => props.onDelete(tag)} onClose={close} />;
    case 'milestone':
      // A binding the catalogue no longer shows (a re-read raced the refusal) still reads
      // as a milestone's tag, naming none.
      return <TagMilestoneDialog label={label} milestone={tag.milestone ?? { bound: true }} onClose={close} />;
  }
}
