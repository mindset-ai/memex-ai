// spec-590 t-14 — the Milestones section of Memex settings (Design & UX § Memex
// settings; ac-1, ac-33). MemexSettings mounts it for org admins only, at the bottom
// of the page; the server's adminGate is the real gate.
//
//   - The switch. Turning it ON opens the check dialog first (dec-13): nothing changes
//     until the check is clean and the admin applies. Turning it OFF hides milestones
//     and touches no tag, so it applies straight away (t-10: flag only, no lock).
//   - The tag group, shown once on, with Change… (the same check, dec-12).
//   - Every applied flip is tracked as settings.milestones_toggled with the new state
//     only (std-35: no ids beyond the event's own, no names).
//
// Reads and updates the tenant's MilestonesSwitchProvider, so the sidebar's Milestones
// item follows the moment a change applies.

import { useCallback, useState } from 'react';
import { applyMilestoneSettings, type MilestoneSettingsApplied } from '../../api/milestones';
import { useTelemetry } from '../../hooks/useTelemetry';
import { useMilestonesSwitch, type MilestonesSwitchStatus } from '../milestones/MilestonesSwitch';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { MilestonesSettingsDialog, type MilestonesSettingsDialogMode } from './MilestonesSettingsDialog';

const ON_LINE = 'On · everyone in this Memex sees Milestones under Specs';
const OFF_LINE = 'Off · nobody in this Memex sees Milestones';

/** The line under the heading. Off is claimed only once the server has said so. */
function stateLine(status: MilestonesSwitchStatus, enabled: boolean): string {
  if (status === 'loading') return 'Loading…';
  if (status !== 'ready') return '';
  return enabled ? ON_LINE : OFF_LINE;
}

function MilestonesSwitchControl({
  on,
  disabled,
  onToggle,
}: {
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby="milestones-settings-heading"
      aria-describedby="milestones-settings-state"
      onClick={onToggle}
      disabled={disabled}
      data-testid="milestones-switch"
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ${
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

function TagGroup({ group, onChange }: { group: string; onChange: () => void }) {
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-heading">Milestone tag group</h4>
      <div className="flex items-center gap-2">
        <code className="rounded-sm border border-edge bg-card px-2 py-0.5 text-sm" data-testid="milestones-tag-group">
          {group}
        </code>
        <Button type="button" variant="secondary" size="sm" onClick={onChange}>
          Change…
        </Button>
      </div>
      <p className="text-sm text-secondary">
        A Spec belongs to a milestone when it carries a tag from this group, and so can be in only one.
      </p>
    </div>
  );
}

export function MilestonesSettings({ memexId }: { memexId: string }) {
  const milestonesSwitch = useMilestonesSwitch();
  const { track } = useTelemetry(true);
  const [dialog, setDialog] = useState<MilestonesSettingsDialogMode | null>(null);
  const [switchingOff, setSwitchingOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { status, enabled, tagGroup, update } = milestonesSwitch;

  const reflect = useCallback(
    (applied: MilestoneSettingsApplied) => {
      update({
        milestonesEnabled: applied.memex.milestonesEnabled,
        milestoneTagGroup: applied.memex.milestoneTagGroup,
      });
    },
    [update],
  );

  const switchOff = async () => {
    setSwitchingOff(true);
    setError(null);
    try {
      // reflect + track run even if the section unmounted mid-apply (the write committed);
      // only the local busy/error state below is moot then.
      reflect(await applyMilestoneSettings(memexId, { milestonesEnabled: false }));
      track('settings.milestones_toggled', { on: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not turn Milestones off. Try again.');
    } finally {
      setSwitchingOff(false);
    }
  };

  const onToggle = () => {
    if (enabled) void switchOff();
    else setDialog('switch_on');
  };

  // Runs even if this section has unmounted mid-apply (the dialog calls it regardless):
  // the provider update and the event must not be lost; setDialog is then a no-op.
  const onApplied = (applied: MilestoneSettingsApplied, mode: MilestonesSettingsDialogMode) => {
    reflect(applied);
    if (mode === 'switch_on') track('settings.milestones_toggled', { on: true });
    setDialog(null);
  };

  const closeDialog = useCallback(() => setDialog(null), []);

  return (
    <section className="space-y-4 border-t border-edge pt-6" data-testid="milestones-settings">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 id="milestones-settings-heading" className="text-sm font-semibold text-heading">
            Milestones
          </h3>
          <p id="milestones-settings-state" className="text-sm text-secondary mt-1">
            {stateLine(status, enabled)}
          </p>
        </div>
        <MilestonesSwitchControl on={enabled} disabled={status !== 'ready' || switchingOff} onToggle={onToggle} />
      </div>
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
      {enabled && tagGroup !== null && <TagGroup group={tagGroup} onChange={() => setDialog('group_change')} />}
      {dialog && (
        <MilestonesSettingsDialog
          memexId={memexId}
          mode={dialog}
          currentGroup={tagGroup ?? ''}
          onClose={closeDialog}
          onApplied={onApplied}
        />
      )}
    </section>
  );
}
