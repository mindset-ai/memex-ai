// spec-590 t-16 — the milestone page's header (Design & UX § The milestone page):
// ms-N, the tag pill, the owner (Change), the assignees (Edit) and the target. In
// progress, the days-to-target or Overdue pill (the server's status text, ac-19) sits
// beside the title. Owner, assignee and target edits write through updateMilestone and
// reload; a refusal is shown in the dialog as the server said it. Read-only visitors see
// the same facts with no Change / Edit.

import { useState } from 'react';
import { updateMilestone, type MilestoneDetail, type MilestoneUpdate } from '../../../api/milestones';
import { TagChip } from '../../TagChip';
import { Avatar } from '../../ui/Avatar';
import { PeopleDialog } from './PeopleDialog';
import { TargetDialog } from './TargetDialog';

export interface MilestoneHeaderProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
}

type Editing = 'owner' | 'assignees' | 'target' | null;

const EDIT = 'text-xs font-medium text-accent hover:underline';

export function MilestoneHeader({ milestone, canWrite, onChanged }: MilestoneHeaderProps) {
  const [editing, setEditing] = useState<Editing>(null);
  const close = () => setEditing(null);
  const save = async (patch: MilestoneUpdate) => {
    await updateMilestone(milestone.handle, patch);
    setEditing(null);
    onChanged();
  };
  const started = milestone.stage !== 'plan';

  return (
    <div data-testid="milestone-header" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span data-testid="milestone-handle" className="font-mono text-xs text-muted">
          {milestone.handle}
        </span>
        <span data-testid="milestone-header-tag">
          <TagChip tag={milestone.tag} />
        </span>
        {started && (
          <span
            data-testid="milestone-header-status"
            className="rounded-full bg-overlay px-2 py-0.5 text-xs font-medium text-secondary"
          >
            {milestone.statusText}
          </span>
        )}
      </div>

      <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <div className="flex items-center gap-2" data-testid="milestone-header-owner">
          <dt className="text-xs text-muted">Owner</dt>
          <dd className="flex items-center gap-1.5 text-primary">
            {milestone.owner ? (
              <>
                <Avatar person={milestone.owner} size="sm" decorative />
                <span>{milestone.owner.name ?? 'Unknown'}</span>
              </>
            ) : (
              <span className="text-muted">No owner</span>
            )}
            {canWrite && (
              <button type="button" className={EDIT} onClick={() => setEditing('owner')} aria-label="Change owner">
                Change
              </button>
            )}
          </dd>
        </div>

        <div className="flex items-center gap-2" data-testid="milestone-header-assignees">
          <dt className="text-xs text-muted">Assignees</dt>
          <dd className="flex flex-wrap items-center gap-1.5 text-primary">
            {milestone.assignees.length === 0 && <span className="text-muted">None</span>}
            {milestone.assignees.map((p) => (
              <span key={p.userId} className="inline-flex items-center gap-1">
                <Avatar person={p} size="sm" decorative />
                <span>{p.name ?? 'Unknown'}</span>
              </span>
            ))}
            {canWrite && (
              <button type="button" className={EDIT} onClick={() => setEditing('assignees')} aria-label="Edit assignees">
                Edit
              </button>
            )}
          </dd>
        </div>

        <div className="flex items-center gap-2" data-testid="milestone-header-target">
          <dt className="text-xs text-muted">Target</dt>
          <dd className="flex items-center gap-1.5 text-primary">
            <span>{milestone.targetLabel}</span>
            {canWrite && (
              <button
                type="button"
                className={EDIT}
                onClick={() => setEditing('target')}
                aria-label={milestone.targetDate ? 'Change target date' : 'Set target date'}
              >
                {milestone.targetDate ? 'Change' : 'Set'}
              </button>
            )}
          </dd>
        </div>
      </dl>

      {editing === 'owner' && (
        <PeopleDialog
          mode="owner"
          selected={milestone.owner?.userId ?? null}
          onClose={close}
          onSave={(ownerUserId) => save({ ownerUserId })}
        />
      )}
      {editing === 'assignees' && (
        <PeopleDialog
          mode="assignees"
          selected={milestone.assignees.map((p) => p.userId)}
          onClose={close}
          onSave={(assigneeUserIds) => save({ assigneeUserIds })}
        />
      )}
      {editing === 'target' && (
        <TargetDialog
          targetDate={milestone.targetDate}
          canClear={!started}
          onClose={close}
          onSave={(targetDate) => save({ targetDate })}
        />
      )}
    </div>
  );
}
