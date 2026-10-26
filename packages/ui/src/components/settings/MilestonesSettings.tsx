// spec-590 t-14 — the Milestones section of Memex settings (Design & UX § Memex
// settings; ac-1, ac-33). MemexSettings mounts it for org admins only, at the bottom
// of the page; the server's adminGate is the real gate.
//
//   - The switch. Turning it ON runs the switch-on check first (dec-13, ac-33). t-36
//     (issue-4, ac-55): a clean Memex (ok, no clash) then applies at once, with no
//     dialog, because a "Ready" dialog told the admin nothing. Only a check with
//     clashes, or a 409 `milestone_settings_clash` on the apply (the server re-runs the
//     check under the tag-scope lock), opens the check dialog, handed the check to show.
//     The switch is busy (aria-disabled, keeping focus) until the check and apply settle, and a
//     failure is shown in the section with the switch left off. Turning it OFF hides
//     milestones and touches no tag, so it applies straight away (t-10: flag only, no lock).
//   - The tag group, shown once on, with Change… (the same check, dec-12).
//   - t-32 (Will's visual review, 2026-10-22): the prototype's layout with shorter copy.
//     One description line under the heading, the switch in its own bordered row (the
//     Visibility section's card), and the group as a full-width read-only field with
//     Change… beside it (the Rename section's field row), then one helper sentence whose
//     example pill is a TagChip built from the current group.
//   - Every applied flip is tracked as settings.milestones_toggled with the new state
//     only (std-35: no ids beyond the event's own, no names).
//
// Reads and updates the tenant's MilestonesSwitchProvider, so the sidebar's Milestones
// item follows the moment a change applies.

import { useCallback, useRef, useState } from 'react';
import {
  applyMilestoneSettings,
  checkMilestoneSettings,
  isMilestoneSettingsClash,
  type MilestoneSettingsApplied,
  type MilestoneSettingsCheck,
} from '../../api/milestones';
import { useTelemetry } from '../../hooks/useTelemetry';
import { useMilestonesSwitch, type MilestonesSwitchStatus } from '../milestones/MilestonesSwitch';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { TagChip } from '../TagChip';
import { MilestonesSettingsDialog, type MilestonesSettingsDialogMode } from './MilestonesSettingsDialog';

const ON_LINE = 'On · everyone in this Memex sees Milestones under Specs';
const OFF_LINE = 'Off · nobody in this Memex sees Milestones';
const TURNING_ON_LINE = 'Turning on…';
/** The example value in the helper sentence's pill; the scope is the live group. */
const EXAMPLE_TAG_VALUE = 'checkout-v2';

/** The state line under the switch row's title. Off is claimed only once the server has said so. */
function stateLine(status: MilestonesSwitchStatus, enabled: boolean, turningOn: boolean): string {
  if (status === 'loading') return 'Loading…';
  if (turningOn) return TURNING_ON_LINE;
  if (status !== 'ready') return '';
  return enabled ? ON_LINE : OFF_LINE;
}

/**
 * The switch. `disabled` (the settings are not read yet) is native; `busy` (a toggle is
 * running) is aria-disabled only, so the focused switch KEEPS focus: a natively disabled
 * button drops it to <body>, the flip goes unannounced, and the check dialog's focus trap
 * would store <body> as its opener (t-36 review M1). The section's in-flight guard
 * ignores a press while busy.
 */
function MilestonesSwitchControl({
  on,
  busy,
  disabled,
  onToggle,
}: {
  on: boolean;
  busy: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={busy}
      aria-disabled={busy || undefined}
      aria-labelledby="milestones-switch-title"
      aria-describedby="milestones-settings-state"
      onClick={onToggle}
      disabled={disabled}
      data-testid="milestones-switch"
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 aria-disabled:opacity-50 aria-disabled:cursor-wait ${
        on ? 'bg-accent' : 'bg-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
          on ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

/** The switch in its own bordered row: title and state line on the left, toggle on the right. */
function SwitchRow({
  line,
  on,
  busy,
  disabled,
  onToggle,
}: {
  line: string;
  on: boolean;
  busy: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className="flex items-center justify-between gap-6 p-3 rounded-lg border border-edge bg-card"
      data-testid="milestones-switch-row"
    >
      <div className="text-sm">
        <span id="milestones-switch-title" className="font-medium text-primary">
          Milestones
        </span>
        {/* Always mounted and polite, so "Turning on…" and then the result are heard
            (t-36 review L4); only its text swaps. */}
        <span id="milestones-settings-state" aria-live="polite" className="block text-secondary">
          {line}
        </span>
      </div>
      <MilestonesSwitchControl on={on} busy={busy} disabled={disabled} onToggle={onToggle} />
    </div>
  );
}

/**
 * The group as a read-only field (the Rename section's field row: label, then the
 * field and its button). A native read-only input, titled with the group so a long
 * one can still be read in full; Change… opens the check dialog, where the edit happens.
 */
function TagGroup({ group, onChange }: { group: string; onChange: () => void }) {
  return (
    <div className="space-y-2">
      <div>
        <span id="milestones-tag-group-label" className="block text-sm text-secondary">
          Milestone tag group
        </span>
        <div className="flex gap-2 mt-1">
          <Input
            readOnly
            value={group}
            title={group}
            aria-labelledby="milestones-tag-group-label"
            className="font-mono"
            data-testid="milestones-tag-group"
          />
          <Button type="button" variant="secondary" className="shrink-0" onClick={onChange}>
            Change…
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted">
        A Spec belongs to a milestone when it carries a tag from this group, like{' '}
        <TagChip tag={{ scope: group, value: EXAMPLE_TAG_VALUE }} className="align-middle" />, so it can be in
        only one.
      </p>
    </div>
  );
}

/** The check dialog, as the section opens it: switch-on always carries the check to show. */
type OpenDialog = { mode: 'switch_on'; initialCheck: MilestoneSettingsCheck } | { mode: 'group_change' };

/** Clean means nothing to show: the check passes and names no clash. */
function isClean(check: MilestoneSettingsCheck): boolean {
  return check.ok && check.clashCount === 0;
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function MilestonesSettings({ memexId }: { memexId: string }) {
  const milestonesSwitch = useMilestonesSwitch();
  const { track } = useTelemetry(true);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [pending, setPending] = useState<'on' | 'off' | null>(null);
  // Set synchronously, so a second press before the re-render cannot start a second run.
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { status, enabled, tagGroup, update } = milestonesSwitch;

  // `update` is bound to the tenant this render serves, so a reflect captured at press time
  // compares that tenant with the provider's current one. It returns false when the admin
  // has since moved to another Memex, and the toggle event is then not tracked (t-36 L3).
  const reflect = useCallback(
    (applied: MilestoneSettingsApplied): boolean =>
      update({
        milestonesEnabled: applied.memex.milestonesEnabled,
        milestoneTagGroup: applied.memex.milestoneTagGroup,
      }),
    [update],
  );

  const switchOff = async () => {
    setPending('off');
    setError(null);
    try {
      // reflect + track run even if the section unmounted mid-apply (the write committed);
      // only the local busy/error state below is moot then.
      const applied = await applyMilestoneSettings(memexId, { milestonesEnabled: false });
      if (reflect(applied)) track('settings.milestones_toggled', { on: false });
    } catch (err) {
      setError(errorText(err, 'Could not turn Milestones off. Try again.'));
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  // t-36: check, then apply a clean Memex at once. The press is the admin's request, so a
  // clean check applies even if the section unmounts meanwhile, and reflect + track still
  // run once the write commits (as in switchOff). A dialog opened after an unmount is a
  // no-op: nothing has changed, and the admin can press again. If the admin has moved to
  // another Memex by then, the provider drops the reflect and nothing is tracked.
  const switchOn = async () => {
    setPending('on');
    setError(null);
    try {
      let check: MilestoneSettingsCheck;
      try {
        check = await checkMilestoneSettings(memexId, { milestonesEnabled: true });
      } catch (err) {
        setError(errorText(err, 'Could not check whether Milestones can be turned on. Try again.'));
        return;
      }
      if (!isClean(check)) {
        setDialog({ mode: 'switch_on', initialCheck: check });
        return;
      }
      try {
        const applied = await applyMilestoneSettings(memexId, { milestonesEnabled: true });
        if (reflect(applied)) track('settings.milestones_toggled', { on: true });
      } catch (err) {
        // A clash appeared between the check and the apply: show the check that refused it.
        if (isMilestoneSettingsClash(err)) setDialog({ mode: 'switch_on', initialCheck: err.check });
        else setError(errorText(err, 'Could not turn Milestones on. Try again.'));
      }
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  const onToggle = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (enabled) void switchOff();
    else void switchOn();
  };

  // Runs even if this section has unmounted mid-apply (the dialog calls it regardless):
  // the provider update and the event must not be lost; setDialog is then a no-op.
  const onApplied = (applied: MilestoneSettingsApplied, mode: MilestonesSettingsDialogMode) => {
    if (reflect(applied) && mode === 'switch_on') track('settings.milestones_toggled', { on: true });
    setDialog(null);
  };

  const closeDialog = useCallback(() => setDialog(null), []);

  return (
    <section className="space-y-4 border-t border-edge pt-6" data-testid="milestones-settings">
      <div>
        <h3 className="text-sm font-semibold text-heading">Milestones</h3>
        <p className="text-sm text-secondary mt-1">
          Group the Specs that deliver one outcome, on a page with its need, ACs and progress.
        </p>
      </div>
      <SwitchRow
        line={stateLine(status, enabled, pending === 'on')}
        on={enabled}
        busy={pending !== null}
        disabled={status !== 'ready'}
        onToggle={onToggle}
      />
      {status === 'unavailable' && (
        <Alert variant="danger" size="md">
          Could not read the Milestones settings. Reload the page to try again.
        </Alert>
      )}
      {error && (
        <Alert variant="danger" size="md">
          {error}
        </Alert>
      )}
      {enabled && tagGroup !== null && (
        <TagGroup group={tagGroup} onChange={() => setDialog({ mode: 'group_change' })} />
      )}
      {dialog && (
        <MilestonesSettingsDialog
          {...dialog}
          memexId={memexId}
          currentGroup={tagGroup ?? ''}
          onClose={closeDialog}
          onApplied={onApplied}
        />
      )}
    </section>
  );
}
