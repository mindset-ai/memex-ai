// spec-590 t-14 — the one check-then-apply dialog behind "switch on" and "Change…"
// (dec-12, dec-13, ac-33). Both run the SAME server check before anything changes:
//   - switching on: the section runs the check when the switch is pressed and applies a
//     clean one at once, with no dialog (t-36, ac-55). It opens this dialog only when
//     there is something to show, handing over the check it already has (`initialCheck`:
//     the clash list, or the one a 409 on apply carried), so the dialog never asks twice.
//     Opened without one, it checks as soon as it mounts;
//   - Change… checks the typed group when the admin presses Check.
// The result is "Ready" / "Renames N tags (used on M Specs)", or the clash list under
// "Update these first". Apply stays disabled until a clean check matches exactly what
// would be applied; once pressed it is all or nothing on the server. If a clash appears
// between check and apply, the 409 carries a fresh check and the dialog shows it.
//
// The `alive` guard covers this dialog's LOCAL state only; a successful apply always
// reaches onApplied, so the shell's switch follows even if the admin has left.
//
// Built on TagDialogShell: portal, role="dialog" labelled by its title, focus trap,
// Escape / backdrop close, focus returned to the trigger.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyMilestoneSettings,
  checkMilestoneSettings,
  isMilestoneSettingsClash,
  type MilestoneSettingsApplied,
  type MilestoneSettingsChange,
  type MilestoneSettingsCheck,
} from '../../api/milestones';
import { TagDialogShell } from '../TagDialogShell';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Alert } from '../ui/Alert';
import { MilestonesCheckResult } from './MilestonesCheckResult';

export type MilestonesSettingsDialogMode = 'switch_on' | 'group_change';

interface Props {
  memexId: string;
  mode: MilestonesSettingsDialogMode;
  /** The current milestone tag group (prefills Change…). */
  currentGroup: string;
  /** switch_on only: the check the section already ran, shown as is instead of a fresh one. */
  initialCheck?: MilestoneSettingsCheck;
  onClose: () => void;
  /**
   * Called whenever an apply succeeds, EVEN after this dialog has unmounted (the admin
   * navigated away mid-apply): the change has happened, so the shell must follow it.
   */
  onApplied: (applied: MilestoneSettingsApplied, mode: MilestonesSettingsDialogMode) => void;
}

const COPY: Record<MilestonesSettingsDialogMode, { title: string; apply: string; testId: string }> = {
  switch_on: { title: 'Turn on Milestones', apply: 'Turn on', testId: 'milestones-switch-on-dialog' },
  group_change: { title: 'Change the milestone tag group', apply: 'Apply', testId: 'milestones-group-dialog' },
};

/** A stable key for a change, so a check is only trusted for exactly what it checked. */
function changeKey(change: MilestoneSettingsChange): string {
  return 'milestonesEnabled' in change ? `on:${change.milestonesEnabled}` : `group:${change.milestoneTagGroup}`;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.';
}

export function MilestonesSettingsDialog({ memexId, mode, currentGroup, initialCheck, onClose, onApplied }: Props) {
  const copy = COPY[mode];
  const [groupInput, setGroupInput] = useState(currentGroup);
  // Read once, at mount: a handed-over check stands for the switch-on change it ran on.
  const [seeded] = useState(() => (mode === 'switch_on' && initialCheck ? initialCheck : null));
  const [checked, setChecked] = useState<{ key: string; check: MilestoneSettingsCheck } | null>(() =>
    seeded ? { key: changeKey({ milestonesEnabled: true }), check: seeded } : null,
  );
  const [busy, setBusy] = useState<'checking' | 'applying' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    // Set on every mount, not only at init: StrictMode's mount → unmount → mount would
    // otherwise leave it false and drop every answer.
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const group = groupInput.trim();
  const change: MilestoneSettingsChange | null =
    mode === 'switch_on' ? { milestonesEnabled: true } : group && group !== currentGroup ? { milestoneTagGroup: group } : null;
  const key = change ? changeKey(change) : null;
  // A check counts only for the exact change it ran on; editing the group discards it.
  const current = checked && checked.key === key ? checked.check : null;
  const canApply = !!change && !!current && current.ok && busy === null;

  const runCheck = useCallback(
    async (next: MilestoneSettingsChange) => {
      setBusy('checking');
      setError(null);
      try {
        const check = await checkMilestoneSettings(memexId, next);
        if (alive.current) setChecked({ key: changeKey(next), check });
      } catch (err) {
        if (alive.current) setError(errorText(err));
      } finally {
        if (alive.current) setBusy(null);
      }
    },
    [memexId],
  );

  // Switching on checks straight away (there is nothing to type first), unless the
  // section handed over the check it already ran.
  useEffect(() => {
    if (mode === 'switch_on' && !seeded) void runCheck({ milestonesEnabled: true });
  }, [mode, runCheck, seeded]);

  const apply = async () => {
    if (!change || !canApply) return;
    setBusy('applying');
    setError(null);
    try {
      const applied = await applyMilestoneSettings(memexId, change);
      // Not guarded by `alive`: the write committed, so the provider must hear of it.
      onApplied(applied, mode);
    } catch (err) {
      if (!alive.current) return;
      // Refused while a clash remains: show the check the refusal carries.
      if (isMilestoneSettingsClash(err)) setChecked({ key: changeKey(change), check: err.check });
      else setError(errorText(err));
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  // Switching on has no input to edit, so a failed or clashing check needs its own way
  // to run again once the admin has fixed things, without reopening the dialog.
  const canCheckAgain = mode === 'switch_on' && busy === null && (!!error || (!!current && !current.ok));

  const close = useCallback(() => {
    if (busy !== 'applying') onClose();
  }, [busy, onClose]);

  return (
    <TagDialogShell
      title={copy.title}
      testId={copy.testId}
      onClose={close}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={close} disabled={busy === 'applying'}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={apply} disabled={!canApply}>
            {busy === 'applying' ? 'Applying…' : copy.apply}
          </Button>
        </>
      }
    >
      {mode === 'group_change' && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (change) void runCheck(change);
          }}
        >
          <label className="flex-1 space-y-1">
            <span className="block text-xs font-medium text-secondary">New tag group</span>
            <Input
              data-autofocus
              value={groupInput}
              onChange={(e) => setGroupInput(e.target.value)}
              aria-describedby="milestones-group-hint"
            />
          </label>
          <Button type="submit" variant="secondary" size="sm" disabled={!change || busy !== null}>
            Check
          </Button>
        </form>
      )}
      {mode === 'group_change' && (
        <p id="milestones-group-hint" className="text-xs text-muted">
          Every milestone's tag moves into the new group. Check shows what changes before anything does.
        </p>
      )}
      {/* One live region, always mounted, whose contents swap: a region that mounts
          with its text is often not announced. */}
      <div aria-live="polite" data-testid="milestones-check-status">
        {busy === 'checking' ? (
          <p className="text-sm text-muted">Checking…</p>
        ) : (
          current && <MilestonesCheckResult check={current} />
        )}
      </div>
      {error && (
        // A danger Alert renders role="alert" (ui/Alert), so the failure is announced.
        <Alert variant="danger" size="md">
          {error}
        </Alert>
      )}
      {canCheckAgain && (
        <Button type="button" variant="secondary" size="sm" onClick={() => void runCheck({ milestonesEnabled: true })}>
          Check again
        </Button>
      )}
    </TagDialogShell>
  );
}
