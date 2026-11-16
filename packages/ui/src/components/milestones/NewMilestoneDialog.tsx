// spec-590 t-15, t-28 — the New milestone dialog (Design & UX § New milestone dialog, ac-2).
//
// Name; owner, accountable for the milestone and its ACs (the current person by
// default); assignees, who build it (optional); target date (optional until Start); and
// the tag: either a new tag in the milestone tag group ("will be created"), or an
// existing tag in the group that no milestone holds. The need and the ACs are written on
// the milestone's page afterwards.
//
// Layout (t-28, Will's visual review 2026-10-22): a wide dialog in two columns, Name at
// full width, Owner beside Assignees, Target date beside Tag, collapsing to one column
// when narrow, under the prototype's subtitle. Owner (single) and assignees (multi) are
// chosen with the shared PeoplePicker; the tag is NewMilestoneTagChoice's pill field.
//
// The checks mirror the server's, with the server's own caps from @memex/shared
// (newMilestoneForm.ts), so a bad field is refused here before a round trip. Whatever the
// server still refuses — a tag bound meanwhile, a tag an archived milestone holds (the
// list shows live milestones only, so the client cannot see those) — is shown as sent.
// The roster and the tag catalogue each show loading, or their error, never a silent
// empty list (the form is aria-busy until both arrive); a submit already on its way is
// never sent twice.
//
// Built on the focus-trapped TagDialogShell (Escape closes, focus returns to the opener).

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createMilestone, type CreatedMilestone } from '../../api/milestones';
import { fetchMemexTagsWithCounts } from '../../api/docs';
import { listTeamMembersApi } from '../../api/org';
import type { Tag } from '../../api/types';
import { useAuth } from '../AuthContext';
import { PeoplePicker, type PeopleRoster, type PickerPerson } from '../PeoplePicker';
import { TagDialogShell } from '../TagDialogShell';
import { Button } from '../ui/Button';
import { useMilestonesSwitch } from './MilestonesSwitch';
import { type Loadable, NewMilestoneTagChoice } from './NewMilestoneTagChoice';
import { TARGET_DATE_BOUNDS } from './targetDateInput';
import {
  type FieldErrors,
  type FormValues,
  resolveTag,
  sameText,
  toInput,
  validate,
  withTag,
  withTitle,
} from './newMilestoneForm';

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

/** A visible field label with its hint after a middle dot, naming the field by id. */
function HintedLabel({ id, label, hint }: { id: string; label: string; hint: string }) {
  return (
    <span id={id} className="block text-xs font-medium text-secondary">
      {label} <span className="font-normal text-muted">{`· ${hint}`}</span>
    </span>
  );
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
  // spec-603 t-9 (spec-591 issue-13): the catalogue WITH each tag's milestone binding, so a
  // tag a Done or archived milestone holds — neither is on the Priorities list that
  // `boundTagIds` comes from — reads as held, never as an existing tag to bind.
  const catalogue = useLoadable(fetchMemexTagsWithCounts, token);
  const [values, setValues] = useState<FormValues>({
    title: '',
    ownerUserId: user?.id ?? '',
    assigneeUserIds: [],
    targetDate: '',
    tagValue: '',
    tagEdited: false,
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const targetRef = useRef<HTMLInputElement>(null);

  // The group's tags, or null when the group (or the catalogue) is unknown — the
  // duplicate check is then the server's, and the dialog says so.
  const groupTags = useMemo<Tag[] | null>(
    () =>
      tagGroup === null || catalogue.status !== 'ready'
        ? null
        : catalogue.data.filter((t) => t.scope !== null && sameText(t.scope, tagGroup)),
    [catalogue, tagGroup],
  );
  const held = useMemo<ReadonlySet<string>>(
    () =>
      new Set([
        ...boundTagIds,
        ...(catalogue.status === 'ready' ? catalogue.data.filter((t) => t.milestone !== null).map((t) => t.id) : []),
      ]),
    [boundTagIds, catalogue],
  );
  const group = { groupTags, boundTagIds: held };
  // spec-599: an archived tag is never offered to bind (the server refuses it: restore first).
  const archived = useMemo<ReadonlySet<string>>(
    () => new Set(catalogue.status === 'ready' ? catalogue.data.filter((t) => t.archivedAt).map((t) => t.id) : []),
    [catalogue],
  );
  const freeTags = (groupTags ?? []).filter((t) => !held.has(t.id) && !archived.has(t.id));

  // The people offered: the roster, plus the current person, who is always offered as
  // owner even before the roster arrives.
  const me: PickerPerson | null = user
    ? { userId: user.id, name: user.name, email: user.email, avatarLabel: user.avatarLabel, avatarColor: user.avatarColor }
    : null;
  const members: PickerPerson[] = roster.status === 'ready' ? roster.data : [];
  const people = !me || members.some((m) => m.userId === me.userId) ? members : [me, ...members];
  const byId = new Map(people.map((p) => [p.userId, p]));
  const pick = (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  const pickerRoster: PeopleRoster = roster.status === 'ready' ? { status: 'ready', people } : roster;

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    const found = validate(values, group, { targetIncomplete: targetRef.current?.validity.badInput ?? false });
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length > 0) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      onCreated(await createMilestone(toInput(values, group)));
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
      width="wide"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-milestone-form" disabled={submitting}>
            Create milestone
          </Button>
        </>
      }
    >
      <form
        id="new-milestone-form"
        noValidate
        onSubmit={submit}
        aria-busy={roster.status === 'loading' || catalogue.status === 'loading'}
        className="space-y-4"
      >
        <p className="text-sm text-secondary">You write the need and its acceptance criteria on the milestone page next.</p>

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
            onChange={(e) => {
              const title = e.target.value;
              setValues((prev) => withTitle(prev, title));
            }}
            aria-invalid={errors.title ? true : undefined}
            aria-describedby={described('title')}
          />
          {fieldError('title')}
        </div>

        <div className="space-y-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="new-milestone-people-row">
            <div className="space-y-1.5">
              <HintedLabel
                id="new-milestone-owner-label"
                label="Owner"
                hint="accountable for the milestone and its ACs"
              />
              <PeoplePicker
                mode="single"
                value={pick(values.ownerUserId === '' ? [] : [values.ownerUserId])}
                onChange={(next) => set('ownerUserId', next[0]?.userId ?? '')}
                roster={pickerRoster}
                addLabel={values.ownerUserId === '' ? '+ Choose' : 'Change'}
                labelledBy="new-milestone-owner-label"
                describedBy={described('owner')}
                invalid={errors.owner !== undefined}
                testId="new-milestone-owner"
              />
              {fieldError('owner')}
            </div>
            <div className="space-y-1.5">
              <HintedLabel id="new-milestone-assignees-label" label="Assignees" hint="who builds them (optional)" />
              <PeoplePicker
                mode="multi"
                value={pick(values.assigneeUserIds)}
                onChange={(next) => set('assigneeUserIds', next.map((p) => p.userId))}
                roster={pickerRoster}
                assignMe={me ? { person: me, testId: 'new-milestone-assign-me' } : undefined}
                labelledBy="new-milestone-assignees-label"
                describedBy={described('assignees')}
                invalid={errors.assignees !== undefined}
                testId="new-milestone-assignees"
              />
              {fieldError('assignees')}
            </div>
          </div>
          {roster.status === 'error' && (
            <p className="text-xs text-status-danger-text">{`Could not load people: ${roster.message}`}</p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="new-milestone-target-tag-row">
          <div className="space-y-1">
            <label htmlFor="new-milestone-target" className="block text-xs font-medium text-secondary">
              Target date (optional)
            </label>
            <input
              ref={targetRef}
              id="new-milestone-target"
              type="date"
              min={TARGET_DATE_BOUNDS.min}
              max={TARGET_DATE_BOUNDS.max}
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
            value={values.tagValue}
            edited={values.tagEdited}
            resolution={resolveTag(values.tagValue, group)}
            freeTags={freeTags}
            catalogue={catalogue}
            onValue={(v) => setValues((prev) => withTag(prev, v))}
            error={fieldError('tag')}
            describedBy={described('tag')}
          />
        </div>

        {serverError && (
          <p role="alert" data-testid="new-milestone-error" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
