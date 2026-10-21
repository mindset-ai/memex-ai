// spec-590 t-15 — the New milestone dialog (Design & UX § New milestone dialog, ac-2).
//
// Name; owner, accountable for the milestone and its ACs (the current person by
// default); assignees, who build it (optional); target date (optional until Start); and
// the tag: either a new tag in the milestone tag group ("will be created"), or an
// existing tag in the group that no milestone holds. The need and the ACs are written on
// the milestone's page afterwards.
//
// The checks mirror the server's, with the server's own caps from @memex/shared
// (newMilestoneForm.ts), so a bad field is refused here before a round trip. Whatever the
// server still refuses — a tag bound meanwhile, a tag an archived milestone holds (the
// list shows live milestones only, so the client cannot see those) — is shown as sent.
// The roster and the tag catalogue each show loading, or their error, never a silent
// empty list; a submit already on its way is never sent twice.
//
// Built on the focus-trapped TagDialogShell (Escape closes, focus returns to the opener).

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createMilestone, type CreatedMilestone } from '../../api/milestones';
import { fetchMemexTags } from '../../api/docs';
import { listTeamMembersApi, type TeamMemberDto } from '../../api/org';
import type { Tag } from '../../api/types';
import { useAuth } from '../AuthContext';
import { TagDialogShell } from '../TagDialogShell';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { useMilestonesSwitch } from './MilestonesSwitch';
import { type Loadable, NewMilestoneTagChoice } from './NewMilestoneTagChoice';
import { type FieldErrors, type FormValues, sameText, toInput, validate } from './newMilestoneForm';

const memberName = (m: Pick<TeamMemberDto, 'name' | 'email'>) => m.name?.trim() || m.email;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Request failed');

/** Load once per token, as loading / ready / error. */
function useLoadable<T>(load: () => Promise<T>, key: unknown): Loadable<T> {
  const [state, setState] = useState<Loadable<T>>({ status: 'loading' });
  // Reloads only when `key` changes; `load` is a fresh closure every render.
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    load()
      .then((data) => live && setState({ status: 'ready', data }))
      .catch((err: unknown) => live && setState({ status: 'error', message: messageOf(err) }));
    return () => {
      live = false;
    };
  }, [key]);
  return state;
}

export interface NewMilestoneDialogProps {
  /** Tags the listed milestones already hold; never offered as an existing tag. */
  boundTagIds: ReadonlySet<string>;
  onClose: () => void;
  onCreated: (created: CreatedMilestone) => void;
}

export function NewMilestoneDialog({ boundTagIds, onClose, onCreated }: NewMilestoneDialogProps) {
  const { token, user } = useAuth();
  const { tagGroup } = useMilestonesSwitch();
  const roster = useLoadable(() => listTeamMembersApi(token), token);
  const catalogue = useLoadable(fetchMemexTags, token);
  const [values, setValues] = useState<FormValues>({
    title: '',
    ownerUserId: user?.id ?? '',
    assigneeUserIds: [],
    targetDate: '',
    tagMode: 'new',
    newTag: '',
    existingTagId: '',
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  const members = roster.status === 'ready' ? roster.data : [];
  // The group's tags, or null when the group (or the catalogue) is unknown — the
  // duplicate check is then the server's, and the dialog says so.
  const groupTags = useMemo<Tag[] | null>(
    () =>
      tagGroup === null || catalogue.status !== 'ready'
        ? null
        : catalogue.data.filter((t) => t.scope !== null && sameText(t.scope, tagGroup)),
    [catalogue, tagGroup],
  );
  const freeTags = (groupTags ?? []).filter((t) => !boundTagIds.has(t.id));
  // The current person is always offered as owner, even before the roster arrives.
  const owners =
    !user || members.some((m) => m.userId === user.id)
      ? members
      : [{ userId: user.id, email: user.email, name: user.name, role: 'member' as const, joinedAt: '' }, ...members];

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));
  const toggleAssignee = (userId: string) =>
    set(
      'assigneeUserIds',
      values.assigneeUserIds.includes(userId)
        ? values.assigneeUserIds.filter((id) => id !== userId)
        : [...values.assigneeUserIds, userId],
    );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    const found = validate(values, { groupTags, boundTagIds });
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length > 0) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      onCreated(await createMilestone(toInput(values)));
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not create the milestone.');
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const fieldError = (key: keyof FieldErrors) =>
    errors[key] ? (
      <p id={`new-milestone-${key}-error`} className="text-xs text-status-danger-text">
        {errors[key]}
      </p>
    ) : null;
  const described = (key: keyof FieldErrors) => (errors[key] ? `new-milestone-${key}-error` : undefined);
  const inputClass =
    'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

  return (
    <TagDialogShell
      title="New milestone"
      testId="new-milestone-dialog"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" form="new-milestone-form" disabled={submitting}>
            Create milestone
          </Button>
        </>
      }
    >
      <form id="new-milestone-form" noValidate onSubmit={submit} className="space-y-4">
        <div className="space-y-1">
          <label htmlFor="new-milestone-name" className="block text-xs font-medium text-secondary">
            Name
          </label>
          <input
            id="new-milestone-name"
            data-autofocus
            data-testid="new-milestone-name"
            className={inputClass}
            value={values.title}
            onChange={(e) => set('title', e.target.value)}
            aria-invalid={errors.title ? true : undefined}
            aria-describedby={described('title')}
          />
          {fieldError('title')}
        </div>

        <div className="space-y-1">
          <label htmlFor="new-milestone-owner" className="block text-xs font-medium text-secondary">
            Owner
          </label>
          <select
            id="new-milestone-owner"
            data-testid="new-milestone-owner"
            className={inputClass}
            value={values.ownerUserId}
            onChange={(e) => set('ownerUserId', e.target.value)}
            aria-describedby={described('owner')}
          >
            {owners.map((m) => (
              <option key={m.userId} value={m.userId}>
                {memberName(m)}
              </option>
            ))}
          </select>
          {fieldError('owner')}
        </div>

        <fieldset className="space-y-1" aria-describedby={described('assignees')}>
          <legend className="text-xs font-medium text-secondary">Assignees (optional)</legend>
          <div className="max-h-32 overflow-y-auto space-y-1 rounded-md border border-edge-subtle p-2">
            {roster.status === 'loading' && <p className="text-xs text-muted">Loading people…</p>}
            {roster.status === 'error' && (
              <p className="text-xs text-status-danger-text">{`Could not load people: ${roster.message}`}</p>
            )}
            {members.map((m) => (
              <label key={m.userId} className="flex items-center gap-2 text-sm text-primary">
                <input
                  type="checkbox"
                  checked={values.assigneeUserIds.includes(m.userId)}
                  onChange={() => toggleAssignee(m.userId)}
                />
                <Avatar person={m} size="xs" decorative />
                <span>{memberName(m)}</span>
              </label>
            ))}
          </div>
          {fieldError('assignees')}
        </fieldset>

        <div className="space-y-1">
          <label htmlFor="new-milestone-target" className="block text-xs font-medium text-secondary">
            Target date (optional)
          </label>
          <input
            id="new-milestone-target"
            type="date"
            data-testid="new-milestone-target"
            className={inputClass}
            value={values.targetDate}
            onChange={(e) => set('targetDate', e.target.value)}
            aria-describedby={described('target')}
          />
          {fieldError('target')}
        </div>

        <NewMilestoneTagChoice
          group={tagGroup}
          values={values}
          freeTags={freeTags}
          catalogue={catalogue}
          onMode={(mode) => set('tagMode', mode)}
          onNewTag={(v) => set('newTag', v)}
          onExisting={(id) => set('existingTagId', id)}
          error={fieldError('tag')}
          describedBy={described('tag')}
          inputClass={inputClass}
        />

        {serverError && (
          <p role="alert" data-testid="new-milestone-error" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
