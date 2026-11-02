// spec-599 t-4 — the one-line banner above an archived milestone's page (dec-4; ac-9):
// "**Archived** [date] by [person]: [reason]" in the server's words (the read's
// `archived.text`), with Restore for a visitor who can write to the Memex.
//
// Restore opens the Restore dialog. Once restored, the page reads the milestone again and is
// live (the shell turns editing back on and this banner goes), and focus moves to the
// milestone's title, which stays through the re-read (the banner's Restore does not).
//
// `focusOnMount`: the page has just archived this milestone, so the banner takes focus when
// it appears, and a keyboard or screen-reader user lands on what changed, with Restore next.

import { useEffect, useRef } from 'react';
import type { MilestoneArchive, MilestoneDetail } from '../../../api/milestones';
import { Button } from '../../ui/Button';
import { splitArchiveLine } from './archiveCopy';
import { useMilestoneArchiveDialog } from './useMilestoneArchiveDialog';

/** The milestone title's id, the focus target after a restore (MilestoneHeader's <h1>). */
export const MILESTONE_TITLE_ID = 'milestone-title';

export interface ArchivedBannerProps {
  milestone: MilestoneDetail;
  archive: MilestoneArchive;
  /** The visitor may write to this Memex: Restore is offered. */
  canRestore: boolean;
  /** Read the milestone again after the restore. */
  onChanged: () => void;
  focusOnMount?: boolean;
  /** The banner took focus (focusOnMount), so the caller can stop asking. */
  onFocused?: () => void;
}

export function ArchivedBanner({
  milestone,
  archive,
  canRestore,
  onChanged,
  focusOnMount = false,
  onFocused,
}: ArchivedBannerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { lead, rest } = splitArchiveLine(archive.text);
  const restore = useMilestoneArchiveDialog(onChanged, () => document.getElementById(MILESTONE_TITLE_ID)?.focus());

  const onFocusedRef = useRef(onFocused);
  useEffect(() => {
    onFocusedRef.current = onFocused;
  });
  useEffect(() => {
    if (!focusOnMount) return;
    ref.current?.focus();
    onFocusedRef.current?.();
  }, [focusOnMount]);

  return (
    <div
      ref={ref}
      tabIndex={-1}
      data-testid="milestone-archived-banner"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-edge-strong bg-surface py-2 pl-3.5 pr-2 text-sm text-primary focus:outline-2 focus:outline-accent"
    >
      <p className="min-w-0 wrap-break-word">
        {lead && <strong className="font-semibold text-heading">{lead}</strong>}
        {lead && ' '}
        {rest}
      </p>
      {canRestore && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="milestone-restore-button"
          onClick={() =>
            restore.open({
              mode: 'restore',
              milestone: { handle: milestone.handle, title: milestone.title, stage: milestone.stage, tag: milestone.tag },
            })
          }
        >
          Restore
        </Button>
      )}
      {restore.dialog}
    </div>
  );
}
