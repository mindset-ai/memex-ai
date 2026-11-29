// spec-599 t-5 — the Manage Tags dialogs that archive a tag or say why it can't be changed
// on its own. Copy is spec-599's, exactly (dec-3, dec-4); nothing else is said:
//
//   - Archive (dec-4): "Archive [tag]" / "It stays on the n Specs that carry it, and is no
//     longer offered in pickers and filters." / Cancel, Archive tag. No reason: a reason
//     only means something for a milestone's tag, and that one is recorded on the milestone.
//     A tag no Spec carries reads "No Spec carries it. It is no longer offered in pickers and
//     filters." (the orchestrator's wording for the 0 case, noted on dec-4).
//   - Delete refused, carried (dec-3): "[tag] can't be deleted" / "n Specs carry it. Archive
//     it instead: those Specs keep it." / Cancel, Archive instead (which archives it).
//   - A milestone's tag, for Delete, Archive and Restore alike (dec-3): "[tag] is ms-N's
//     tag" / "A milestone's tag is archived with its milestone, and can't be archived or
//     deleted on its own." / Cancel, Open ms-N. With Milestones switched off the catalogue
//     names no milestone (spec-590 ac-38, spec-599 ac-22), so neither does this dialog: the
//     title reads "[tag] is a milestone's tag" and there is nothing to open. It keeps
//     spec-590's owner-approved pointer (c-69), "Milestones can be re-enabled from Memex
//     settings in order to break the link.", with "Memex settings" a link for an org admin
//     only — the one person who can act on it (std-34).
//
// The Delete dialog for a tag no Spec carries is TagDeleteDialog. All four sit on
// TagDialogShell (focus in, trap, Escape, focus back to the row button).

import { useId } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from './ui';
import { TagDialogShell } from './TagDialogShell';
import { useDialogAction } from './useDialogAction';
import { useMilestoneHref } from './tagLinks';
import { useMemexAdmin } from './milestones/useMemexAdmin';
import type { TagMilestone } from '../api/docs';

const MILESTONE_TAG_TEXT =
  "A milestone's tag is archived with its milestone, and can't be archived or deleted on its own.";

function specs(n: number): string {
  return n === 1 ? '1 Spec' : `${n} Specs`;
}

interface ArchiveProps {
  /** The tag as a person reads it, `scope::value` or the flat value. */
  label: string;
  /** How many Specs carry it. */
  assignedCount: number;
  /** Archive it. Rejects with the server's plain reason to keep the dialog open. */
  onArchive: () => Promise<void>;
  onClose: () => void;
}

function CancelButton({ onClose, disabled }: { onClose: () => void; disabled: boolean }) {
  return (
    <Button type="button" variant="secondary" size="sm" data-testid="tag-dialog-cancel" onClick={onClose} disabled={disabled}>
      Cancel
    </Button>
  );
}

function FailureLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" data-testid="tag-dialog-block" className="text-sm text-status-danger-text">
      {error}
    </p>
  );
}

export function TagArchiveDialog({ label, assignedCount, onArchive, onClose }: ArchiveProps) {
  const { submitting, error, run } = useDialogAction(onArchive, onClose);
  const descId = useId();
  const carries = assignedCount === 1 ? 'carries' : 'carry';
  return (
    <TagDialogShell
      title={`Archive ${label}`}
      testId="tag-archive-dialog"
      onClose={onClose}
      describedBy={descId}
      footer={
        <>
          <CancelButton onClose={onClose} disabled={submitting} />
          <Button type="button" size="sm" data-testid="tag-dialog-confirm" onClick={() => void run()} disabled={submitting}>
            {submitting ? 'Archiving…' : 'Archive tag'}
          </Button>
        </>
      }
    >
      <p id={descId} data-testid="tag-archive-text" className="text-sm text-body">
        {assignedCount === 0
          ? 'No Spec carries it. It is no longer offered in pickers and filters.'
          : `It stays on the ${specs(assignedCount)} that ${carries} it, and is no longer offered in pickers and filters.`}
      </p>
      <FailureLine error={error} />
    </TagDialogShell>
  );
}

export function TagCarriedDialog({ label, assignedCount, onArchive, onClose }: ArchiveProps) {
  const { submitting, error, run } = useDialogAction(onArchive, onClose);
  const descId = useId();
  return (
    <TagDialogShell
      title={`${label} can't be deleted`}
      testId="tag-carried-dialog"
      onClose={onClose}
      describedBy={descId}
      footer={
        <>
          <CancelButton onClose={onClose} disabled={submitting} />
          <Button type="button" size="sm" data-testid="tag-dialog-confirm" onClick={() => void run()} disabled={submitting}>
            {submitting ? 'Archiving…' : 'Archive instead'}
          </Button>
        </>
      }
    >
      <p id={descId} data-testid="tag-carried-text" className="text-sm text-body">
        {specs(assignedCount)} {assignedCount === 1 ? 'carries' : 'carry'} it. Archive it instead: those Specs keep it.
      </p>
      <FailureLine error={error} />
    </TagDialogShell>
  );
}

function OpenMilestoneButton({ handle }: { handle: string }) {
  const navigate = useNavigate();
  const href = useMilestoneHref(handle);
  return (
    <Button type="button" size="sm" data-testid="tag-dialog-confirm" onClick={() => navigate(href)}>
      Open {handle}
    </Button>
  );
}

function SettingsPointer({ id }: { id: string }) {
  const { isOrgAdmin, settingsHref } = useMemexAdmin();
  const settings =
    isOrgAdmin && settingsHref ? (
      <Link to={`${settingsHref}?tab=features`} className="font-medium text-accent hover:underline">
        Memex settings
      </Link>
    ) : (
      'Memex settings'
    );
  return (
    <p id={id} data-testid="tag-milestone-settings" className="text-sm text-body">
      Milestones can be re-enabled from {settings} in order to break the link.
    </p>
  );
}

export function TagMilestoneDialog({
  label,
  milestone,
  onClose,
}: {
  label: string;
  milestone: TagMilestone;
  onClose: () => void;
}) {
  const descId = useId();
  const settingsId = useId();
  const handle = 'handle' in milestone ? milestone.handle : null;
  return (
    <TagDialogShell
      title={handle ? `${label} is ${handle}'s tag` : `${label} is a milestone's tag`}
      testId="tag-milestone-dialog"
      onClose={onClose}
      describedBy={handle ? descId : `${descId} ${settingsId}`}
      footer={
        <>
          <CancelButton onClose={onClose} disabled={false} />
          {handle && <OpenMilestoneButton handle={handle} />}
        </>
      }
    >
      <p id={descId} data-testid="tag-milestone-text" className="text-sm text-body">
        {MILESTONE_TAG_TEXT}
      </p>
      {!handle && <SettingsPointer id={settingsId} />}
    </TagDialogShell>
  );
}
