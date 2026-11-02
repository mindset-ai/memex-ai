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
// The roster loads the first time a picker opens, never for a reader. Once it is read, an
// assignee it does not list shows as "(no longer a member)", as PeopleDialog showed them.
//
// spec-592 t-9 (Design & UX § Pausing a milestone; ac-3, ac-20, ac-21): the title row carries
// the Paused pill with the server's who/when/why while paused, and a writer's Pause milestone
// hidden on Done and archived milestones; Unpause whenever paused, Done and archived included
// (dec-5 §3: unpause is never refused). Under it, the member Specs not Done and not paused,
// with Pause them where a pause is offered (dec-6). The dialogs live in ./pause.
//
// spec-599 t-4 (dec-4; ac-1, ac-9): a writer's ⋯ menu ("Milestone actions") at the end of the
// title row holds Archive, which opens the Archive dialog (../archive). Archiving keeps the
// page and shows it read-only: the page re-reads, the shell turns editing off and puts the
// Archived banner above this header, and `onArchived` lets the shell focus that banner. An
// archived milestone's header has no ⋯ menu (the shell passes canWrite off) and no countdown
// pill: an archive stops the clock, and the Target tile says how it stood (dec-4). Unpause is
// the one act it keeps for a writer (`canUnpauseArchived`, the visitor's own access): unpause
// is never refused, so a pause can always be cleared (spec-592 dec-5 §3). The title carries
// MILESTONE_TITLE_ID, where focus goes after a restore.

import { useCallback, useEffect, useRef, useState } from 'react';
import { MILESTONE_ASSIGNEES_MAX } from '@memex/shared';
import {
  isTargetOverdue,
  updateMilestone,
  type MilestoneDetail,
  type MilestonePerson,
  type MilestoneUpdate,
} from '../../../api/milestones';
import { updateMilestoneList } from '../../../api/milestoneListWrite';
import { listTeamMembersApi } from '../../../api/org';
import { useAuth } from '../../AuthContext';
import { PeoplePicker, type PickerPerson } from '../../PeoplePicker';
import { TagChip } from '../../TagChip';
import { Button } from '../../ui/Button';
import { RowMenu } from '../RowMenu';
import { MILESTONE_TITLE_ID } from '../archive/ArchivedBanner';
import { useMilestoneArchiveDialog } from '../archive/useMilestoneArchiveDialog';
import { messageOf } from './messageOf';
import { NotPausedLine, PausedTitlePill } from './pause/MilestonePausedLine';
import { offersPause, offersUnpause } from './pause/pauseOffer';
import { usePauseDialog } from './pause/usePauseDialog';
import { TargetDialog } from './TargetDialog';

export interface MilestoneHeaderProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
  /** spec-599: the milestone was archived from this header's ⋯ menu (after the dialog closed). */
  onArchived?: () => void;
  /**
   * spec-599: the visitor may write to the Memex. An archived page passes canWrite off, but a
   * writer keeps Unpause there (spec-592 dec-5 §3). Defaults to canWrite.
   */
  canUnpauseArchived?: boolean;
}

const LABEL = 'text-xs text-muted';
const EDIT = 'text-xs font-medium text-accent hover:underline';
const ERROR_ID = 'milestone-header-error-message';
const DEPARTED = ' (no longer a member)';

const asPicked = (p: MilestonePerson): PickerPerson => ({
  userId: p.userId,
  name: p.name,
  avatarLabel: p.avatarLabel,
  avatarColor: p.avatarColor,
});

interface People {
  owner: PickerPerson[];
  assignees: PickerPerson[];
}

const peopleOf = (m: MilestoneDetail): People => ({
  owner: m.owner ? [asPicked(m.owner)] : [],
  assignees: m.assignees.map(asPicked),
});

/**
 * The people as last written. A write is built from these, never from the `milestone`
 * prop: the reload after a write is coalesced with the stream's echo, so the prop stays
 * stale for a while, and a second quick edit built on it would bring back a person just
 * removed, or drop one just added (as MilestoneReferences does for its list). The
 * server's people win whenever no write is in flight; a refused write rolls back.
 *
 * spec-603 dec-1 (spec-590 issue-13): every write carries the revision the people were
 * read at. On a conflict (someone changed the milestone meanwhile) updateMilestoneList
 * re-reads it and re-applies only THIS edit to the fresh people, so an assignee someone
 * else just added is kept.
 */
function useHeaderPeople(milestone: MilestoneDetail, onChanged: () => void) {
  const [people, setPeople] = useState<People>(() => peopleOf(milestone));
  const revisionRef = useRef(milestone.revision);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (savingRef.current) return;
    setPeople(peopleOf(milestone));
    revisionRef.current = milestone.revision;
  }, [milestone]);

  const write = useCallback(
    async (edit: (from: People) => People, patch: (people: People) => MilestoneUpdate) => {
      if (savingRef.current) return;
      const before = people;
      savingRef.current = true;
      setSaving(true);
      setError(null);
      setPeople(edit(people));
      try {
        const { updated, value } = await updateMilestoneList(
          milestone.handle,
          { revision: revisionRef.current, value: people },
          { apply: edit, read: peopleOf, patch },
        );
        setPeople(value);
        revisionRef.current = updated.revision;
        onChanged();
      } catch (err) {
        setPeople(before);
        setError(messageOf(err, 'Could not save.'));
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [people, milestone.handle, onChanged],
  );
  return { people, saving, error, setError, write };
}

/**
 * The org roster, loaded the first time either picker opens and shared by both. It also
 * says who has left the org, as PeopleDialog's roster did; until it is read nothing is
 * claimed about membership (std-50).
 */
function useLazyRoster(token: string | null) {
  const [members, setMembers] = useState<ReadonlySet<string> | null>(null);
  const loaded = useRef<Promise<readonly PickerPerson[]> | null>(null);
  const load = useCallback(() => {
    if (!loaded.current) {
      loaded.current = listTeamMembersApi(token).then(
        (people) => {
          setMembers(new Set(people.map((p) => p.userId)));
          return people;
        },
        (err: unknown) => {
          loaded.current = null; // a failed load is retried the next time a picker opens
          throw err;
        },
      );
    }
    return loaded.current;
  }, [token]);
  return { load, members };
}

/** An assignee the roster no longer lists reads "(no longer a member)", so they can be removed. */
function markDeparted(people: readonly PickerPerson[], members: ReadonlySet<string> | null): PickerPerson[] {
  if (!members) return [...people];
  return people.map((p) => (members.has(p.userId) ? p : { ...p, name: `${p.name ?? 'Unknown'}${DEPARTED}` }));
}

/**
 * t-31 item 26 — the days-to-target pill beside the title, as the prototype's outlined
 * pill: larger than a chip, neutral while on time, the danger tokens once Overdue. The
 * words are the server's statusText, as sent (ac-19).
 */
function StatusPill({ text, overdue }: { text: string; overdue: boolean }) {
  const tone = overdue
    ? 'border-status-danger-border bg-status-danger-bg text-status-danger-text'
    : 'border-edge-strong text-secondary';
  return (
    <span
      data-testid="milestone-header-status"
      data-overdue={overdue ? 'true' : undefined}
      className={`inline-flex rounded-full border px-2.5 py-0.5 text-sm font-semibold ${tone}`}
    >
      {text}
    </span>
  );
}

/** spec-599 dec-4: what the Archive dialog says about this milestone, from the page's own read. */
function archiveSubject(m: MilestoneDetail) {
  return {
    handle: m.handle,
    title: m.title,
    stage: m.stage,
    tag: m.tag,
    specCount: m.specs.length,
    specsNotDone: m.specs.filter((s) => s.phase !== 'done').length,
  };
}

export function MilestoneHeader({
  milestone,
  canWrite,
  onChanged,
  onArchived,
  canUnpauseArchived = canWrite,
}: MilestoneHeaderProps) {
  const { token, user } = useAuth();
  const [editingTarget, setEditingTarget] = useState(false);
  const { people, saving, error, setError, write } = useHeaderPeople(milestone, onChanged);
  const roster = useLazyRoster(token);
  const me: PickerPerson | null = user
    ? { userId: user.id, name: user.name, email: user.email, avatarLabel: user.avatarLabel, avatarColor: user.avatarColor }
    : null;
  const started = milestone.stage !== 'plan';
  const { owner, assignees } = people;
  const errorProps = { describedBy: error ? ERROR_ID : undefined, invalid: error !== null };
  const canPause = canWrite && offersPause(milestone);
  const canUnpause = (canWrite || (Boolean(milestone.archived) && canUnpauseArchived)) && offersUnpause(milestone);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  // After an act, focus a target that survives the re-read: the Pause / Unpause button where a
  // pause stays offered (it is one element whose words change), else the title — after Pause
  // them or an Unpause on a Done or archived milestone, the trigger itself goes.
  const pause = usePauseDialog(milestone, onChanged, () =>
    (canPause && actionRef.current ? actionRef.current : titleRef.current)?.focus(),
  );
  // Focus goes to the title first (it stays through the re-read); the shell then hands it to
  // the Archived banner once that appears.
  const archive = useMilestoneArchiveDialog(onChanged, () => {
    titleRef.current?.focus();
    onArchived?.();
  });
  const showPauseAct = canUnpause || (canPause && !milestone.paused);

  const saveOwner = (next: readonly PickerPerson[]) => {
    const picked = next[0];
    if (picked) void write((from) => ({ ...from, owner: [picked] }), () => ({ ownerUserId: picked.userId }));
  };
  const saveAssignees = (next: readonly PickerPerson[]) => {
    if (next.length > MILESTONE_ASSIGNEES_MAX) {
      setError(`A milestone has at most ${MILESTONE_ASSIGNEES_MAX} assignees.`);
      return;
    }
    // THIS edit as a difference from what was shown, so on a re-read it applies to the
    // fresh list (spec-603): who was added, who was removed. Each person is kept as held
    // (the chip's "(no longer a member)" is display only).
    const nextIds = new Set(next.map((p) => p.userId));
    const shownIds = new Set(assignees.map((a) => a.userId));
    const added = next.filter((p) => !shownIds.has(p.userId));
    const removed = new Set(assignees.filter((a) => !nextIds.has(a.userId)).map((a) => a.userId));
    void write(
      (from) => {
        const kept = from.assignees.filter((a) => !removed.has(a.userId));
        const keptIds = new Set(kept.map((a) => a.userId));
        return { ...from, assignees: [...kept, ...added.filter((p) => !keptIds.has(p.userId))] };
      },
      (p) => ({ assigneeUserIds: p.assignees.map((a) => a.userId) }),
    );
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
            roster={roster.load}
            readOnly={!canWrite}
            disabled={saving}
            addLabel="Change"
            addAriaLabel="Change owner"
            {...errorProps}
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
            value={markDeparted(assignees, roster.members)}
            onChange={saveAssignees}
            roster={roster.load}
            assignMe={me ? { person: me, testId: 'milestone-assign-me' } : undefined}
            readOnly={!canWrite}
            disabled={saving}
            addLabel="Edit"
            addAriaLabel="Edit assignees"
            {...errorProps}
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

      <div data-testid="milestone-header-title-row" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1
          ref={titleRef}
          id={MILESTONE_TITLE_ID}
          tabIndex={-1}
          className="text-2xl font-bold text-heading focus:outline-hidden"
        >
          {milestone.title}
        </h1>
        {started && !milestone.archived && (
          <StatusPill text={milestone.statusText} overdue={isTargetOverdue(milestone.facts.target)} />
        )}
        {milestone.paused && <PausedTitlePill paused={milestone.paused} />}
        {(showPauseAct || canWrite) && (
          <span className="ml-auto inline-flex items-center gap-2">
            {showPauseAct && canUnpause && (
              <Button
                ref={actionRef}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => pause.open({ mode: 'unpause' })}
                data-testid="milestone-unpause-button"
              >
                Unpause
              </Button>
            )}
            {showPauseAct && !canUnpause && (
              <Button
                ref={actionRef}
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => pause.open({ mode: 'pause' })}
                data-testid="milestone-pause-button"
              >
                Pause milestone
              </Button>
            )}
            {canWrite && (
              <RowMenu
                label="Milestone actions"
                testId="milestone-header-menu"
                items={[
                  {
                    key: 'archive',
                    text: 'Archive',
                    pick: () => archive.open({ mode: 'archive', milestone: archiveSubject(milestone) }),
                  },
                ]}
              />
            )}
          </span>
        )}
      </div>

      {milestone.paused && (
        <NotPausedLine
          handles={milestone.unpausedSpecs}
          onPauseThem={canPause ? () => pause.open({ mode: 'pause', ticked: milestone.unpausedSpecs }) : null}
        />
      )}

      {error && (
        <p id={ERROR_ID} role="alert" data-testid="milestone-header-error" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}

      {pause.dialog}
      {archive.dialog}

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
