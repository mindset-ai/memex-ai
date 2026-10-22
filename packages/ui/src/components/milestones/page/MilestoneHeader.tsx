// spec-590 t-16 — the milestone page's header (Design & UX § The milestone page):
// ms-N, the tag pill, the owner (Change), the assignees (Edit) and the target. In
// progress, the days-to-target or Overdue pill (the server's status text, ac-19) sits
// beside the title. Owner, assignee and target edits write through updateMilestone and
// reload; a refusal is shown as the server said it. Read-only visitors see the same facts
// with no Change / Edit.
//
// t-30 item 15: the metadata line sits above the title, which is larger, as on a Spec.
// Owner and assignees are t-28's shared PeoplePicker (one person-picking pattern, Will):
// the owner in single mode, where a pick replaces them; the assignees in multi mode, each
// a chip with ×. A pick or a removal writes at once. An assignee who has left the org is
// still a chip, so they stay removable (the server refuses a list naming a non-member).
// The roster loads the first time a picker opens, never for a reader.

import { useCallback, useState } from 'react';
import { MILESTONE_ASSIGNEES_MAX } from '@memex/shared';
import {
  updateMilestone,
  type MilestoneDetail,
  type MilestonePerson,
  type MilestoneUpdate,
} from '../../../api/milestones';
import { listTeamMembersApi } from '../../../api/org';
import { useAuth } from '../../AuthContext';
import { PeoplePicker, type PickerPerson } from '../../PeoplePicker';
import { TagChip } from '../../TagChip';
import { messageOf } from './messageOf';
import { TargetDialog } from './TargetDialog';

export interface MilestoneHeaderProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
}

const LABEL = 'text-xs text-muted';
const EDIT = 'text-xs font-medium text-accent hover:underline';

const asPicked = (p: MilestonePerson): PickerPerson => ({
  userId: p.userId,
  name: p.name,
  avatarLabel: p.avatarLabel,
  avatarColor: p.avatarColor,
});

/** One people write at a time; a refusal is kept to show as the server said it. */
function useHeaderWrite(handle: string, onChanged: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = useCallback(
    async (patch: MilestoneUpdate) => {
      setSaving(true);
      setError(null);
      try {
        await updateMilestone(handle, patch);
        onChanged();
      } catch (err) {
        setError(messageOf(err, 'Could not save.'));
      } finally {
        setSaving(false);
      }
    },
    [handle, onChanged],
  );
  return { saving, error, setError, write };
}

export function MilestoneHeader({ milestone, canWrite, onChanged }: MilestoneHeaderProps) {
  const { token, user } = useAuth();
  const [editingTarget, setEditingTarget] = useState(false);
  const { saving, error, setError, write } = useHeaderWrite(milestone.handle, onChanged);
  const loadRoster = useCallback(() => listTeamMembersApi(token), [token]);
  const me: PickerPerson | null = user
    ? { userId: user.id, name: user.name, email: user.email, avatarLabel: user.avatarLabel, avatarColor: user.avatarColor }
    : null;
  const started = milestone.stage !== 'plan';
  const owner = milestone.owner ? [asPicked(milestone.owner)] : [];
  const assignees = milestone.assignees.map(asPicked);

  const saveOwner = (next: readonly PickerPerson[]) => {
    const picked = next[0];
    if (picked) void write({ ownerUserId: picked.userId });
  };
  const saveAssignees = (next: readonly PickerPerson[]) => {
    if (next.length > MILESTONE_ASSIGNEES_MAX) {
      setError(`A milestone has at most ${MILESTONE_ASSIGNEES_MAX} assignees.`);
      return;
    }
    void write({ assigneeUserIds: next.map((p) => p.userId) });
  };

  return (
    <div data-testid="milestone-header" className="space-y-2">
      <div
        data-testid="milestone-header-meta"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-secondary"
      >
        <span data-testid="milestone-handle" className="font-mono text-xs text-muted">
          {milestone.handle}
        </span>
        <span data-testid="milestone-header-tag">
          <TagChip tag={milestone.tag} />
        </span>

        <span className="inline-flex flex-wrap items-center gap-2" data-testid="milestone-header-owner">
          <span id="milestone-owner-label" className={LABEL}>
            Owner
          </span>
          {owner.length === 0 && <span className="text-muted">No owner</span>}
          <PeoplePicker
            mode="single"
            value={owner}
            onChange={saveOwner}
            roster={loadRoster}
            readOnly={!canWrite}
            disabled={saving}
            addLabel="Change"
            labelledBy="milestone-owner-label"
            testId="milestone-owner-picker"
          />
        </span>

        <span className="inline-flex flex-wrap items-center gap-2" data-testid="milestone-header-assignees">
          <span id="milestone-assignees-label" className={LABEL}>
            Assignees
          </span>
          {assignees.length === 0 && <span className="text-muted">none yet</span>}
          <PeoplePicker
            mode="multi"
            value={assignees}
            onChange={saveAssignees}
            roster={loadRoster}
            assignMe={me ? { person: me, testId: 'milestone-assign-me' } : undefined}
            readOnly={!canWrite}
            disabled={saving}
            addLabel="Edit"
            labelledBy="milestone-assignees-label"
            testId="milestone-assignees-picker"
          />
        </span>

        <span className="inline-flex items-center gap-1.5" data-testid="milestone-header-target">
          <span className={LABEL}>Target</span>
          <span className="font-medium text-primary">{milestone.targetLabel}</span>
          {canWrite && (
            <button
              type="button"
              className={EDIT}
              onClick={() => setEditingTarget(true)}
              aria-label={milestone.targetDate ? 'Change target date' : 'Set target date'}
            >
              {milestone.targetDate ? 'Change' : 'Set'}
            </button>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-2xl font-bold text-heading">{milestone.title}</h1>
        {started && (
          <span
            data-testid="milestone-header-status"
            className="rounded-full bg-overlay px-2 py-0.5 text-xs font-medium text-secondary"
          >
            {milestone.statusText}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" data-testid="milestone-header-error" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}

      {editingTarget && (
        <TargetDialog
          targetDate={milestone.targetDate}
          canClear={!started}
          onClose={() => setEditingTarget(false)}
          onSave={async (targetDate) => {
            await updateMilestone(milestone.handle, { targetDate });
            setEditingTarget(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
