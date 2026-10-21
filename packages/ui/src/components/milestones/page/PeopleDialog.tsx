// spec-590 t-16 — the header's people picker: Change owner (one person) or Edit
// assignees (any number, up to the server's cap). The roster is the org's members, each
// shown with the shared <Avatar>; it shows loading, or its error, never a silent empty
// list. An assignee who is no longer a member still shows, checked and labelled so: the
// server refuses a list that names a non-member, so they must stay reachable to uncheck. Save hands the choice to the caller, which writes it with updateMilestone; a
// refusal is shown as the server said it, and the dialog stays open.
// On the focus-trapped TagDialogShell (Escape closes, focus returns to the opener).

import { useEffect, useState } from 'react';
import { MILESTONE_ASSIGNEES_MAX } from '@memex/shared';
import type { MilestonePerson } from '../../../api/milestones';
import { listTeamMembersApi, type TeamMemberDto } from '../../../api/org';
import { useAuth } from '../../AuthContext';
import { TagDialogShell } from '../../TagDialogShell';
import { Avatar } from '../../ui/Avatar';
import { Button } from '../../ui/Button';
import { messageOf } from './messageOf';

type Roster = { status: 'loading' } | { status: 'ready'; members: TeamMemberDto[] } | { status: 'error'; message: string };

const memberName = (m: Pick<TeamMemberDto, 'name' | 'email'>) => m.name?.trim() || m.email;

function useRoster(): Roster {
  const { token } = useAuth();
  const [roster, setRoster] = useState<Roster>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    listTeamMembersApi(token)
      .then((members) => live && setRoster({ status: 'ready', members }))
      .catch((err: unknown) => live && setRoster({ status: 'error', message: messageOf(err, 'Could not load people.') }));
    return () => {
      live = false;
    };
  }, [token]);
  return roster;
}

export type PeopleDialogProps =
  | {
      mode: 'owner';
      selected: string | null;
      onClose: () => void;
      onSave: (ownerUserId: string) => Promise<void>;
    }
  | {
      mode: 'assignees';
      /** The current assignees, members or not. */
      selected: readonly MilestonePerson[];
      onClose: () => void;
      onSave: (assigneeUserIds: string[]) => Promise<void>;
    };

export function PeopleDialog(props: PeopleDialogProps) {
  const roster = useRoster();
  const [owner, setOwner] = useState<string | null>(props.mode === 'owner' ? props.selected : null);
  const [assignees, setAssignees] = useState<string[]>(
    props.mode === 'assignees' ? props.selected.map((p) => p.userId) : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const title = props.mode === 'owner' ? 'Change owner' : 'Edit assignees';

  const toggle = (userId: string) =>
    setAssignees((prev) => (prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]));

  const save = async () => {
    if (saving) return;
    if (props.mode === 'owner' && !owner) {
      setError('Choose an owner.');
      return;
    }
    if (props.mode === 'assignees' && assignees.length > MILESTONE_ASSIGNEES_MAX) {
      setError(`A milestone has at most ${MILESTONE_ASSIGNEES_MAX} assignees.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (props.mode === 'owner') await props.onSave(owner!);
      else await props.onSave(assignees);
    } catch (err) {
      setError(messageOf(err, 'Could not save.'));
      setSaving(false);
    }
  };

  const members = roster.status === 'ready' ? roster.members : [];
  // Assignees the roster no longer lists: shown once the roster is known, so they can be unchecked.
  const departed =
    props.mode === 'assignees' && roster.status === 'ready'
      ? props.selected.filter((p) => !members.some((m) => m.userId === p.userId))
      : [];

  return (
    <TagDialogShell
      title={title}
      testId="milestone-people-dialog"
      onClose={props.onClose}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={saving || roster.status !== 'ready'}>
            Save
          </Button>
        </>
      }
    >
      <fieldset className="space-y-1">
        <legend className="sr-only">{title}</legend>
        <div className="max-h-64 overflow-y-auto space-y-1">
          {roster.status === 'loading' && <p className="text-xs text-muted">Loading people…</p>}
          {roster.status === 'error' && <p className="text-xs text-status-danger-text">{roster.message}</p>}
          {members.map((m) => (
            <label key={m.userId} className="flex items-center gap-2 text-sm text-primary">
              {props.mode === 'owner' ? (
                <input
                  type="radio"
                  name="milestone-owner"
                  checked={owner === m.userId}
                  onChange={() => setOwner(m.userId)}
                />
              ) : (
                <input type="checkbox" checked={assignees.includes(m.userId)} onChange={() => toggle(m.userId)} />
              )}
              <Avatar person={m} size="xs" decorative />
              <span>{memberName(m)}</span>
            </label>
          ))}
          {departed.map((p) => (
            <label key={p.userId} className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={assignees.includes(p.userId)} onChange={() => toggle(p.userId)} />
              <Avatar person={p} size="xs" decorative />
              <span>{`${p.name ?? 'Unknown'} (no longer a member)`}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}
    </TagDialogShell>
  );
}
