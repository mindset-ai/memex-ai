// spec-418 t-6 — the Rename-tag dialog. A single field editing the tag's
// `scope::value`; every Spec carrying it follows the new name.
//
// Guarded, not clever (dec-3). Two block cases, both surfaced inline with a plain
// reason and a disabled confirm (ac-24 — no descriptive sub-header, only the block
// reason):
//   (a) DUPLICATE — the new name collides (case-insensitively, dec-8) with another
//       tag. Detected client-side so the confirm disables before a round-trip.
//   (b) SCOPE-EXCLUSIVITY — the new scope would leave a Spec holding two values in
//       one scope. This needs per-Spec data the client doesn't have, so it can only
//       come back from the server: on a blocked submit we show the reason inline,
//       keep the dialog open, and disable the confirm until the field changes.
//   (c) MILESTONE (spec-590 t-37, ac-11/ac-30) — the tag is bound to a milestone and the
//       new name would move it out of the milestone tag group. The catalogue says the
//       tag is bound, so this is caught client-side too: the binding message shows in
//       place of a block reason and the confirm disables (issue-6). A rename within the
//       group, in any case, is allowed — the milestone follows the stable tag id.
//       A scoped name (it has `::`) is judged at once; a flat one only once the person
//       pauses, so typing `milestone::…` from scratch never flashes the refusal at the
//       `milestone` stage. Until then the confirm simply waits.
//   (d) RESERVED (spec-599 dec-2) — the new name is an archived tag's. Caught client-side
//       against the archived tags, in the server's own words.

import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Input } from './ui';
import {
  TagDialogShell,
  parseTagString,
  formatTagString,
  findCiDuplicate,
  ARCHIVED_NAME_RESERVED,
} from './TagDialogShell';
import type { TagMilestone } from '../api/docs';
import { TagBindingNotice } from './milestones/TagBindingNotice';

interface TagLike {
  id: string;
  scope: string | null;
  value: string;
}

/** How long a flat name must sit unchanged before it is judged as leaving the group. */
const FLAT_NAME_SETTLE_MS = 400;

interface TagRenameDialogProps {
  /** The tag being renamed, with the milestone bound to it, if any (spec-590 t-37). */
  tag: TagLike & { milestone?: TagMilestone | null };
  /** The Memex's milestone tag group, when known. A bound tag sits in it, so its own
   *  scope stands in until the group has been read. */
  tagGroup?: string | null;
  /** The live catalogue — drives the case-insensitive duplicate pre-check. */
  existingTags: readonly TagLike[];
  /** The archived tags, whose names stay reserved (spec-599 dec-2). */
  archivedTags: readonly TagLike[];
  /** Apply the rename. Rejects (with the server's plain reason — duplicate OR
   *  scope-exclusivity) to keep the dialog open and surface the block. */
  onRename: (input: { scope: string | null; value: string }) => Promise<void>;
  onClose: () => void;
}

export function TagRenameDialog({ tag, tagGroup, existingTags, archivedTags, onRename, onClose }: TagRenameDialogProps) {
  const original = formatTagString(tag);
  const [raw, setRaw] = useState(original);
  const [submitting, setSubmitting] = useState(false);
  // The last server-returned block (scope-exclusivity or a duplicate race). Cleared
  // whenever the field changes, so an edited name gets a fresh attempt.
  const [serverError, setServerError] = useState<string | null>(null);

  const parsed = useMemo(() => parseTagString(raw), [raw]);
  const unchanged = raw.trim() === original;

  const duplicate = useMemo(
    () => (parsed.value && !unchanged ? findCiDuplicate(existingTags, parsed, tag.id) : null),
    [existingTags, parsed, tag.id, unchanged],
  );
  const reserved = useMemo(
    () => (parsed.value && !unchanged && !duplicate ? findCiDuplicate(archivedTags, parsed, tag.id) : null),
    [archivedTags, parsed, tag.id, unchanged, duplicate],
  );

  const milestone = tag.milestone ?? null;
  const group = tagGroup ?? tag.scope ?? '';
  const noticeId = useId();
  const [settledRaw, setSettledRaw] = useState(raw);
  useEffect(() => {
    const id = setTimeout(() => setSettledRaw(raw), FLAT_NAME_SETTLE_MS);
    return () => clearTimeout(id);
  }, [raw]);
  const outsideGroup =
    milestone !== null &&
    parsed.value.length > 0 &&
    !unchanged &&
    (parsed.scope ?? '').trim().toLowerCase() !== group.trim().toLowerCase();
  // Shown only once the name is judged: scoped now, flat after the pause.
  const leavesGroup = outsideGroup && (raw.includes('::') || settledRaw === raw);

  // The server's reason names the milestone even with the switch off (ac-38): when the
  // binding notice is up, it speaks instead.
  const blockReason = duplicate
    ? `A tag named "${formatTagString(duplicate)}" already exists`
    : reserved
      ? ARCHIVED_NAME_RESERVED
      : leavesGroup
        ? null
        : serverError;

  const canConfirm =
    parsed.value.length > 0 && !unchanged && !duplicate && !reserved && !outsideGroup && !serverError && !submitting;

  async function handleConfirm() {
    if (!canConfirm) return;
    setSubmitting(true);
    setServerError(null);
    try {
      await onRename({ scope: parsed.scope, value: parsed.value });
      onClose();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return (
    <TagDialogShell
      title="Rename tag"
      testId="tag-rename-dialog"
      onClose={onClose}
      describedBy={leavesGroup ? noticeId : undefined}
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
            size="sm"
            data-testid="tag-dialog-confirm"
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
          >
            {submitting ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirm();
        }}
        className="space-y-3"
      >
        <label htmlFor="tag-rename-input" className="block text-xs font-medium uppercase tracking-wider text-muted">
          Tag
        </label>
        <Input
          id="tag-rename-input"
          data-testid="tag-dialog-input"
          data-autofocus
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            setServerError(null);
          }}
          maxLength={260}
          aria-invalid={blockReason || leavesGroup ? true : undefined}
          aria-describedby={blockReason ? 'tag-rename-block' : leavesGroup ? noticeId : undefined}
        />
        {leavesGroup && milestone && (
          <div role="alert">
            <TagBindingNotice id={noticeId} label={original} milestone={milestone} tagGroup={group} />
          </div>
        )}
        {blockReason && (
          <p id="tag-rename-block" role="alert" data-testid="tag-dialog-block" className="text-sm text-status-danger-text">
            {blockReason}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
