// spec-590 t-15, t-28 — the New milestone dialog's form: its values, the checks that
// mirror the server's, and the request body it sends.
//
// Every cap is read from @memex/shared, the numbers the server enforces (std-50):
// services/milestones/input.ts (title, target year), routes/milestones.ts (assignees) and
// services/tags.ts (a tag's value). Whatever the server still refuses is shown as sent.
// The target date is checked by targetDateInput.ts, shared with the Target date dialog,
// in words that name no date format (t-34).
//
// THE TAG (t-28 item 12, Will 2026-10-22). One value in the milestone tag group. It
// starts as a slug of the Name and follows the Name until the person edits the tag
// itself; the dialog always shows it as its pill, so nothing is defaulted in silence
// (std-50). The server contract is unchanged: the request sends either a new tag value
// or an existing tag's id. A value that matches a free tag in the group, case-
// insensitively as the server compares, binds that tag (the server refuses a "new" tag
// whose value already exists); a value that matches a tag another milestone holds is
// refused here.

import { MILESTONE_ASSIGNEES_MAX, MILESTONE_TITLE_MAX, TAG_PART_MAX_LENGTH } from '@memex/shared';
import type { CreateMilestoneInput, MilestoneTagChoice } from '../../api/milestones';
import type { Tag } from '../../api/types';
import { formatTagString } from '../TagDialogShell';
import { targetDateError } from './targetDateInput';

export interface FormValues {
  title: string;
  ownerUserId: string;
  assigneeUserIds: readonly string[];
  targetDate: string;
  /** The tag's value in the group (the group prefix is fixed). */
  tagValue: string;
  /** True once the person edits the tag; until then it follows the Name. */
  tagEdited: boolean;
}

export type FieldErrors = Partial<Record<'title' | 'owner' | 'assignees' | 'target' | 'tag', string>>;

/** What the dialog knows about the tag group: its tags, or null when the group could not be read. */
export interface GroupKnowledge {
  groupTags: readonly Tag[] | null;
  boundTagIds: ReadonlySet<string>;
}

/**
 * What the tag value names: a tag to create, a free tag to bind, a tag another milestone
 * holds, or unknown while the group's tags are not loaded (loading, failed, or the group
 * unread), when the server makes the check and nothing here may claim either (std-50).
 */
export type TagResolution =
  | { kind: 'new' }
  | { kind: 'existing'; tag: Tag }
  | { kind: 'held'; tag: Tag }
  | { kind: 'unknown' };

// input.ts refuses C0 controls in a title; tags.ts refuses every C0 control in a tag.
const CONTROL = /[\u0000-\u001F\u007F]/;

export const sameText = (a: string | null, b: string | null) =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** A Name as a tag value: lower case, each run of anything but letters and digits one hyphen. */
function slugOf(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, TAG_PART_MAX_LENGTH).replace(/-+$/, '');
}

/** The Name changed: the tag follows it until the person has edited the tag. */
export function withTitle(v: FormValues, title: string): FormValues {
  return { ...v, title, tagValue: v.tagEdited ? v.tagValue : slugOf(title) };
}

/** The person edited the tag: it stops following the Name. */
export function withTag(v: FormValues, tagValue: string): FormValues {
  return { ...v, tagValue, tagEdited: true };
}

export function resolveTag(value: string, group: GroupKnowledge): TagResolution {
  if (group.groupTags === null) return { kind: 'unknown' };
  const match = group.groupTags.find((t) => sameText(t.value, value.trim()));
  if (!match) return { kind: 'new' };
  return group.boundTagIds.has(match.id) ? { kind: 'held', tag: match } : { kind: 'existing', tag: match };
}

function titleError(raw: string): string | undefined {
  const title = raw.trim();
  if (title === '') return 'Give the milestone a name.';
  if (title.length > MILESTONE_TITLE_MAX) return `A name is at most ${MILESTONE_TITLE_MAX} characters.`;
  if (CONTROL.test(title)) return 'A name is one line of plain text.';
  return undefined;
}

function tagError(raw: string, group: GroupKnowledge): string | undefined {
  const value = raw.trim();
  if (value === '') return 'Name the tag.';
  if (value.length > TAG_PART_MAX_LENGTH) return `A tag is at most ${TAG_PART_MAX_LENGTH} characters.`;
  if (CONTROL.test(value)) return 'A tag cannot contain control characters.';
  // With the group unread, nothing matches: the dialog says the server will check.
  const resolved = resolveTag(value, group);
  return resolved.kind === 'held' ? `${formatTagString(resolved.tag)} is already on another milestone.` : undefined;
}

/**
 * Every field's error, or none. `targetIncomplete` is the date input's `validity.badInput`:
 * a part-typed date reaches the page as an empty value, so only the input knows (t-34).
 */
export function validate(v: FormValues, group: GroupKnowledge, { targetIncomplete = false } = {}): FieldErrors {
  const errors: FieldErrors = {
    title: titleError(v.title),
    owner: v.ownerUserId === '' ? 'Choose an owner.' : undefined,
    assignees:
      v.assigneeUserIds.length > MILESTONE_ASSIGNEES_MAX ? `At most ${MILESTONE_ASSIGNEES_MAX} assignees.` : undefined,
    target: targetDateError(v.targetDate, { required: false, incomplete: targetIncomplete }),
    tag: tagError(v.tagValue, group),
  };
  return Object.fromEntries(Object.entries(errors).filter(([, msg]) => msg !== undefined)) as FieldErrors;
}

/** The request body: only the fields given (assignees and target are optional). */
export function toInput(v: FormValues, group: GroupKnowledge): CreateMilestoneInput {
  const resolved = resolveTag(v.tagValue, group);
  const tag: MilestoneTagChoice =
    resolved.kind === 'existing' ? { kind: 'existing', tagId: resolved.tag.id } : { kind: 'new', value: v.tagValue.trim() };
  return {
    title: v.title.trim(),
    ownerUserId: v.ownerUserId,
    ...(v.assigneeUserIds.length > 0 ? { assigneeUserIds: [...v.assigneeUserIds].sort() } : {}),
    ...(v.targetDate !== '' ? { targetDate: v.targetDate } : {}),
    tag,
  };
}
