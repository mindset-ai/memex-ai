// spec-590 t-15 — the New milestone dialog (Design & UX § New milestone dialog, ac-2).
//
// Name; owner, accountable for the milestone and its ACs (the current person by
// default); assignees, who build it (optional); target date (optional until Start); and
// the tag: either a new tag in the milestone tag group ("will be created"), or an
// existing tag in the group that no milestone holds. The need and the ACs are written on
// the milestone's page afterwards.
//
// VALIDATION mirrors the server's (services/milestones/input.ts, create.ts and tags.ts's
// validateTagInput), so a bad field is refused here before a round trip. The caps below
// are the server's own numbers; they are not exported from @memex/shared yet (see the
// t-15 report), so each one names where it is enforced. Whatever the server still
// refuses — a tag bound meanwhile, a tag an archived milestone holds (the list shows
// live milestones only, so the client cannot see those) — is shown exactly as sent.
//
// Built on the focus-trapped TagDialogShell (Escape closes, focus returns to the opener).

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  createMilestone,
  type CreatedMilestone,
  type CreateMilestoneInput,
  type MilestoneTagChoice,
} from '../../api/milestones';
import { fetchMemexTags } from '../../api/docs';
import { listTeamMembersApi, type TeamMemberDto } from '../../api/org';
import type { Tag } from '../../api/types';
import { useAuth } from '../AuthContext';
import { formatTagString, TagDialogShell } from '../TagDialogShell';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { useMilestonesSwitch } from './MilestonesSwitch';

/** services/milestones/input.ts TITLE_MAX. */
const TITLE_MAX = 500;
/** services/tags.ts MAX_TAG_PART_LENGTH. */
const TAG_VALUE_MAX = 128;
/** routes/milestones.ts ASSIGNEES_MAX. */
const ASSIGNEES_MAX = 100;
/** services/milestones/input.ts TARGET_YEAR_MIN / TARGET_YEAR_MAX. */
const TARGET_YEAR_MIN = 1970;
const TARGET_YEAR_MAX = 9999;
// input.ts refuses C0 controls in a title; tags.ts refuses every C0 control in a tag.
const TITLE_CONTROL = /[\u0000-\u001F\u007F]/;
const TAG_CONTROL = /[\u0000-\u001F\u007F]/;

type TagMode = 'new' | 'existing';

interface FormValues {
  title: string;
  ownerUserId: string;
  assigneeUserIds: readonly string[];
  targetDate: string;
  tagMode: TagMode;
  newTag: string;
  existingTagId: string;
}

type FieldErrors = Partial<Record<'title' | 'owner' | 'assignees' | 'target' | 'tag', string>>;

const sameText = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

function targetError(raw: string): string | undefined {
  if (raw === '') return undefined;
  const day = new Date(`${raw}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw) {
    return 'A target date is a calendar date.';
  }
  const year = Number(raw.slice(0, 4));
  if (year < TARGET_YEAR_MIN || year > TARGET_YEAR_MAX) {
    return `A target date's year is between ${TARGET_YEAR_MIN} and ${TARGET_YEAR_MAX}.`;
  }
  return undefined;
}

function titleError(raw: string): string | undefined {
  const title = raw.trim();
  if (title === '') return 'Give the milestone a name.';
  if (title.length > TITLE_MAX) return `A name is at most ${TITLE_MAX} characters.`;
  if (TITLE_CONTROL.test(title)) return 'A name is one line of plain text.';
  return undefined;
}

function newTagError(raw: string, groupTags: readonly Tag[]): string | undefined {
  const value = raw.trim();
  if (value === '') return 'Name the new tag.';
  if (value.length > TAG_VALUE_MAX) return `A tag is at most ${TAG_VALUE_MAX} characters.`;
  if (TAG_CONTROL.test(value)) return 'A tag cannot contain control characters.';
  const taken = groupTags.find((t) => sameText(t.value, value));
  if (taken) return `${formatTagString(taken)} already exists. Choose it as an existing tag instead.`;
  return undefined;
}

function validate(v: FormValues, groupTags: readonly Tag[]): FieldErrors {
  const errors: FieldErrors = {
    title: titleError(v.title),
    owner: v.ownerUserId === '' ? 'Choose an owner.' : undefined,
    assignees: v.assigneeUserIds.length > ASSIGNEES_MAX ? `At most ${ASSIGNEES_MAX} assignees.` : undefined,
    target: targetError(v.targetDate),
    tag:
      v.tagMode === 'new'
        ? newTagError(v.newTag, groupTags)
        : v.existingTagId === ''
          ? 'Choose a tag.'
          : undefined,
  };
  return Object.fromEntries(Object.entries(errors).filter(([, msg]) => msg !== undefined)) as FieldErrors;
}

/** The request body: only the fields given (assignees and target are optional). */
function toInput(v: FormValues): CreateMilestoneInput {
  const tag: MilestoneTagChoice =
    v.tagMode === 'new' ? { kind: 'new', value: v.newTag.trim() } : { kind: 'existing', tagId: v.existingTagId };
  return {
    title: v.title.trim(),
    ownerUserId: v.ownerUserId,
    ...(v.assigneeUserIds.length > 0 ? { assigneeUserIds: [...v.assigneeUserIds].sort() } : {}),
    ...(v.targetDate !== '' ? { targetDate: v.targetDate } : {}),
    tag,
  };
}

const memberName = (m: Pick<TeamMemberDto, 'name' | 'email'>) => m.name?.trim() || m.email;

export interface NewMilestoneDialogProps {
  /** Tags the listed milestones already hold; never offered as an existing tag. */
  boundTagIds: ReadonlySet<string>;
  onClose: () => void;
  onCreated: (created: CreatedMilestone) => void;
}

export function NewMilestoneDialog({ boundTagIds, onClose, onCreated }: NewMilestoneDialogProps) {
  const { token, user } = useAuth();
  const { tagGroup } = useMilestonesSwitch();
  const group = tagGroup ?? '';
  const [members, setMembers] = useState<TeamMemberDto[]>([]);
  const [catalogue, setCatalogue] = useState<Tag[]>([]);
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

  useEffect(() => {
    let live = true;
    listTeamMembersApi(token)
      .then((list) => live && setMembers(list))
      .catch(() => live && setMembers([]));
    fetchMemexTags()
      .then((tags) => live && setCatalogue(tags))
      .catch(() => live && setCatalogue([]));
    return () => {
      live = false;
    };
  }, [token]);

  const groupTags = useMemo(
    () => (group === '' ? [] : catalogue.filter((t) => t.scope !== null && sameText(t.scope, group))),
    [catalogue, group],
  );
  const freeTags = groupTags.filter((t) => !boundTagIds.has(t.id));
  // The current person is always offered as owner, even before the roster arrives.
  const owners = members.some((m) => m.userId === user?.id) || !user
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
    if (submitting) return;
    const found = validate(values, groupTags);
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length > 0) return;
    setSubmitting(true);
    try {
      onCreated(await createMilestone(toInput(values)));
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not create the milestone.');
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
            {members.length === 0 && <p className="text-xs text-muted">Loading people…</p>}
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

        <TagChoice
          group={group}
          values={values}
          freeTags={freeTags}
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

function TagChoice({
  group,
  values,
  freeTags,
  onMode,
  onNewTag,
  onExisting,
  error,
  describedBy,
  inputClass,
}: {
  group: string;
  values: FormValues;
  freeTags: readonly Tag[];
  onMode: (mode: TagMode) => void;
  onNewTag: (value: string) => void;
  onExisting: (tagId: string) => void;
  error: React.ReactNode;
  describedBy: string | undefined;
  inputClass: string;
}) {
  const shownGroup = group || 'the milestone tag group';
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-medium text-secondary">Tag</legend>
      <p className="text-xs text-muted">A Spec is in this milestone when it carries this tag.</p>
      <label className="flex items-center gap-2 text-sm text-primary">
        <input
          type="radio"
          name="new-milestone-tag-mode"
          checked={values.tagMode === 'new'}
          onChange={() => onMode('new')}
        />
        New tag
      </label>
      {values.tagMode === 'new' && (
        <div className="pl-6 space-y-1">
          <div className="flex items-center gap-1 text-sm">
            <span className="text-muted" aria-hidden="true">
              {group ? `${group}::` : ''}
            </span>
            <input
              aria-label={`New tag in ${shownGroup}`}
              data-testid="new-milestone-new-tag"
              className={inputClass}
              value={values.newTag}
              onChange={(e) => onNewTag(e.target.value)}
              aria-describedby={describedBy}
            />
          </div>
          <p className="text-xs text-muted">The tag will be created.</p>
        </div>
      )}
      <label className="flex items-center gap-2 text-sm text-primary">
        <input
          type="radio"
          name="new-milestone-tag-mode"
          checked={values.tagMode === 'existing'}
          onChange={() => onMode('existing')}
        />
        Existing tag
      </label>
      {values.tagMode === 'existing' && (
        <div className="pl-6 space-y-1">
          {freeTags.length === 0 ? (
            <p className="text-xs text-muted">{`No tag in ${shownGroup} is free to bind.`}</p>
          ) : (
            <select
                aria-label={`Existing tag in ${shownGroup}`}
                data-testid="new-milestone-existing-tag"
                className={inputClass}
                value={values.existingTagId}
                onChange={(e) => onExisting(e.target.value)}
                aria-describedby={describedBy}
              >
                <option value="">Choose a tag…</option>
                {freeTags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {formatTagString(t)}
                  </option>
                ))}
              </select>
          )}
        </div>
      )}
      {error}
    </fieldset>
  );
}
