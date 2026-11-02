// spec-608 t-7 (dec-1) — the Remove milestone AC dialog, opened from the AC row's ⋯ menu.
//
// The owner's copy, exactly: the title "Remove ac-N"; one line, "A removed AC no longer
// counts toward Done."; a "Removal reason" field; Cancel and Remove AC. No info box, no
// bullets (prototype round 2, "Remove and Accept dialogs").
//
// The reason is optional in Plan and required after Start. The server decides that
// (remove-ac.ts, AC_REMOVAL_NEEDS_REASON_CODE), so the page sends what was typed and shows
// the refusal as said, tied to the field (std-50: the rule lives in one place). After
// Start the field is marked required for assistive tech; a reason over the shared cap
// (MILESTONE_AC_REMOVAL_REASON_MAX) is stopped here before a round trip. A refusal that
// means the page is behind (already removed, or the milestone went Done) also reloads it.
// The reason is plain text, sent trimmed. An accepted AC is removed directly: its
// acceptance goes with it on the server, nothing to withdraw first.
//
// On the focus-trapped TagDialogShell, which hands focus back to the menu button that
// opened it on Cancel; after a removal the row is gone, and the caller places focus.

import { useRef, useState, type FormEvent } from 'react';
import {
  AC_ALREADY_REMOVED_CODE,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_DONE_CODE,
  removeMilestoneAc,
} from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';
import { TagDialogShell } from '../../../../TagDialogShell';
import { Button } from '../../../../ui/Button';
import { overCap } from '../../acceptance/acceptanceText';
import { messageOf } from '../../messageOf';

export interface RemoveAcDialogProps {
  milestoneHandle: string;
  /** `ac-N`. */
  acHandle: string;
  /** After Start the server requires a reason; the field says so to assistive tech. */
  reasonRequired: boolean;
  onClose: () => void;
  /** Reload the milestone after a stale refusal. */
  onStale: () => void;
  /** The removal committed; the caller closes the dialog and reloads. */
  onRemoved: () => void;
}

const STALE: ReadonlySet<string> = new Set([AC_ALREADY_REMOVED_CODE, MILESTONE_DONE_CODE]);
const INPUT =
  'w-full min-h-16 rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export function RemoveAcDialog({ milestoneHandle, acHandle, reasonRequired, onClose, onStale, onRemoved }: RemoveAcDialogProps) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fieldId = `milestone-ac-remove-${acHandle}-reason`;
  const errorId = `${fieldId}-error`;
  const formId = `${fieldId}-form`;

  const refuse = (message: string) => {
    setError(message);
    fieldRef.current?.focus();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = reason.trim();
    const tooLong = overCap(trimmed, MILESTONE_AC_REMOVAL_REASON_MAX, 'A removal reason');
    if (tooLong) return refuse(tooLong);
    setError(null);
    setSaving(true);
    try {
      await removeMilestoneAc(milestoneHandle, acHandle, trimmed);
    } catch (err) {
      setSaving(false);
      refuse(messageOf(err, 'Could not remove the AC.'));
      if (err instanceof ApiError && err.code !== undefined && STALE.has(err.code)) onStale();
      return;
    }
    onRemoved();
  };

  return (
    <TagDialogShell
      title={`Remove ${acHandle}`}
      testId="milestone-ac-remove-dialog"
      nowrapFooter
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="danger" disabled={saving}>
            Remove AC
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-3">
        <p className="text-sm text-primary">A removed AC no longer counts toward Done.</p>
        <div className="space-y-1">
          <label htmlFor={fieldId} className="block text-xs font-medium text-secondary">
            Removal reason
          </label>
          <textarea
            ref={fieldRef}
            id={fieldId}
            data-autofocus
            className={INPUT}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-required={reasonRequired || undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
          {error && (
            <p id={errorId} role="alert" className="text-xs text-status-danger-text">
              {error}
            </p>
          )}
        </div>
      </form>
    </TagDialogShell>
  );
}
