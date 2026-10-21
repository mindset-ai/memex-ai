// spec-590 t-15 — the New milestone dialog's form: its values, the checks that mirror
// the server's, and the request body it sends.
//
// Every cap is read from @memex/shared, the numbers the server enforces (std-50):
// services/milestones/input.ts (title, target year), routes/milestones.ts (assignees) and
// services/tags.ts (a tag's value). Whatever the server still refuses is shown as sent.

import {
  MILESTONE_ASSIGNEES_MAX,
  MILESTONE_TARGET_YEAR_MAX,
  MILESTONE_TARGET_YEAR_MIN,
  MILESTONE_TITLE_MAX,
  TAG_PART_MAX_LENGTH,
} from '@memex/shared';
import type { CreateMilestoneInput, MilestoneTagChoice } from '../../api/milestones';
import type { Tag } from '../../api/types';
import { formatTagString } from '../TagDialogShell';

export type TagMode = 'new' | 'existing';

export interface FormValues {
  title: string;
  ownerUserId: string;
  assigneeUserIds: readonly string[];
  targetDate: string;
  tagMode: TagMode;
  newTag: string;
  existingTagId: string;
}

export type FieldErrors = Partial<Record<'title' | 'owner' | 'assignees' | 'target' | 'tag', string>>;

/** What the dialog knows about the tag group: its tags, or null when the group could not be read. */
export interface GroupKnowledge {
  groupTags: readonly Tag[] | null;
  boundTagIds: ReadonlySet<string>;
}

// input.ts refuses C0 controls in a title; tags.ts refuses every C0 control in a tag.
const CONTROL = /[\u0000-\u001F\u007F]/;

export const sameText = (a: string | null, b: string | null) =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

function targetError(raw: string): string | undefined {
  if (raw === '') return undefined;
  const day = new Date(`${raw}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw) {
    return 'A target date is a calendar date.';
  }
  const year = Number(raw.slice(0, 4));
  if (year < MILESTONE_TARGET_YEAR_MIN || year > MILESTONE_TARGET_YEAR_MAX) {
    return `A target date's year is between ${MILESTONE_TARGET_YEAR_MIN} and ${MILESTONE_TARGET_YEAR_MAX}.`;
  }
  return undefined;
}

function titleError(raw: string): string | undefined {
  const title = raw.trim();
  if (title === '') return 'Give the milestone a name.';
  if (title.length > MILESTONE_TITLE_MAX) return `A name is at most ${MILESTONE_TITLE_MAX} characters.`;
  if (CONTROL.test(title)) return 'A name is one line of plain text.';
  return undefined;
}

/** The group tag a new value would collide with (case-insensitively), or null. */
function collidingTag(value: string, groupTags: readonly Tag[] | null): Tag | null {
  return groupTags?.find((t) => sameText(t.value, value.trim())) ?? null;
}

function newTagError(raw: string, group: GroupKnowledge): string | undefined {
  const value = raw.trim();
  if (value === '') return 'Name the new tag.';
  if (value.length > TAG_PART_MAX_LENGTH) return `A tag is at most ${TAG_PART_MAX_LENGTH} characters.`;
  if (CONTROL.test(value)) return 'A tag cannot contain control characters.';
  // With the group unread, the dialog says the server will check (never a silent pass).
  const taken = collidingTag(value, group.groupTags);
  if (!taken) return undefined;
  return group.boundTagIds.has(taken.id)
    ? `${formatTagString(taken)} already belongs to another milestone.`
    : `${formatTagString(taken)} already exists. Choose it as an existing tag instead.`;
}

export function validate(v: FormValues, group: GroupKnowledge): FieldErrors {
  const errors: FieldErrors = {
    title: titleError(v.title),
    owner: v.ownerUserId === '' ? 'Choose an owner.' : undefined,
    assignees:
      v.assigneeUserIds.length > MILESTONE_ASSIGNEES_MAX ? `At most ${MILESTONE_ASSIGNEES_MAX} assignees.` : undefined,
    target: targetError(v.targetDate),
    tag: v.tagMode === 'new' ? newTagError(v.newTag, group) : v.existingTagId === '' ? 'Choose a tag.' : undefined,
  };
  return Object.fromEntries(Object.entries(errors).filter(([, msg]) => msg !== undefined)) as FieldErrors;
}

/** The request body: only the fields given (assignees and target are optional). */
export function toInput(v: FormValues): CreateMilestoneInput {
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
