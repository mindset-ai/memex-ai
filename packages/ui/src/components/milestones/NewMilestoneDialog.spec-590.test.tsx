// spec-590 t-15, t-28 — the New milestone dialog (Design & UX § New milestone dialog,
// ac-2): name; owner (the current person by default); assignees (optional); target
// (optional until Start); and the tag — a new one in the milestone tag group ("will be
// created"), or an existing tag in the group that no milestone holds (ac-29). The client
// checks what the server checks, so a bad field is refused before a round trip; anything
// the server still refuses (a tag bound meanwhile, an archived milestone's tag) is shown
// as sent.
//
// t-28 (Will's visual review, 2026-10-22): a wide two-column dialog with the prototype's
// subtitle and hinted labels; owner and assignees chosen with the shared people picker;
// the tag shown as its pill, defaulting to a slug of the Name, filtering the group's free
// tags as you type; default-size footer buttons.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';

const AC_2 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-2';
const AC_29 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-29';

const createMilestone = vi.hoisted(() => vi.fn());
vi.mock('../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/milestones')>();
  return { ...actual, createMilestone };
});

// Made-up people (std-31).
const members = vi.hoisted(() => [
  { userId: 'u-ada', email: 'ada@example.test', name: 'Ada Quill', role: 'member', joinedAt: '2026-01-01' },
  { userId: 'u-bo', email: 'bo@example.test', name: 'Bo Lindqvist', role: 'member', joinedAt: '2026-01-02' },
  { userId: 'u-cy', email: 'cy@example.test', name: 'Cy Marlowe', role: 'administrator', joinedAt: '2026-01-03' },
]);
const listTeamMembersApi = vi.hoisted(() => vi.fn());
vi.mock('../../api/org', () => ({ listTeamMembersApi }));

const catalogue = vi.hoisted(() => [
  { id: 'tag-free', memexId: 'mx', scope: 'milestone', value: 'harbour', createdAt: '', assignedCount: 0, milestone: null },
  { id: 'tag-held', memexId: 'mx', scope: 'milestone', value: 'northwind', createdAt: '', assignedCount: 0, milestone: null },
  { id: 'tag-caps', memexId: 'mx', scope: 'Milestone', value: 'quarry', createdAt: '', assignedCount: 0, milestone: null },
  { id: 'tag-other', memexId: 'mx', scope: 'priority', value: 'high', createdAt: '', assignedCount: 0, milestone: null },
  { id: 'tag-flat', memexId: 'mx', scope: null, value: 'bug', createdAt: '', assignedCount: 0, milestone: null },
]);
const fetchMemexTags = vi.hoisted(() => vi.fn());
// spec-603 t-9: the dialog reads the catalogue WITH bindings; same mock, same rows.
vi.mock('../../api/docs', () => ({ fetchMemexTags, fetchMemexTagsWithCounts: fetchMemexTags }));

vi.mock('../AuthContext', () => ({
  useAuth: () => ({ token: 't', user: { id: 'u-bo', name: 'Bo Lindqvist', email: 'bo@example.test' } }),
}));

const switchValue = vi.hoisted(() => ({ tagGroup: 'milestone' as string | null }));
vi.mock('./MilestonesSwitch', () => ({
  useMilestonesSwitch: () => ({ status: 'ready', enabled: true, tagGroup: switchValue.tagGroup, update: () => {} }),
}));

import { NewMilestoneDialog } from './NewMilestoneDialog';
import { ApiError } from '../../api/errors';

const CREATED = {
  id: 'id-7',
  memexId: 'mx',
  handle: 'ms-7',
  title: 'Lantern rollout',
  tag: { id: 'tag-new', scope: 'milestone', value: 'lantern' },
  rankKey: 'a7',
  joinedSpecHandles: [],
};

type User = ReturnType<typeof userEvent.setup>;

function renderDialog() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <div>
      <button type="button">opener</button>
      <NewMilestoneDialog boundTagIds={new Set(['tag-held'])} onClose={onClose} onCreated={onCreated} />
    </div>,
  );
  return { onClose, onCreated, dialog: screen.getByRole('dialog', { name: 'New milestone' }) };
}

const submit = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Create milestone' });
const ownerGroup = (dialog: HTMLElement) => within(dialog).getByRole('group', { name: /^Owner/ });
const assigneesGroup = (dialog: HTMLElement) => within(dialog).getByRole('group', { name: /^Assignees/ });
const tagField = (dialog: HTMLElement) => within(dialog).getByTestId('new-milestone-tag-field');
/** Wait until the roster and the catalogue have arrived (the form is busy until then). */
const loaded = (dialog: HTMLElement) =>
  waitFor(() => expect(dialog.querySelector('form')).toHaveAttribute('aria-busy', 'false'));
async function typeName(user: User, dialog: HTMLElement, name: string) {
  await user.type(within(dialog).getByLabelText('Name'), name);
}
/** Open the tag field and replace its value with `text`. */
async function typeTag(user: User, dialog: HTMLElement, text: string) {
  await user.click(tagField(dialog));
  const input = within(dialog).getByTestId('new-milestone-new-tag');
  await user.clear(input);
  if (text !== '') await user.type(input, text);
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  switchValue.tagGroup = 'milestone';
  listTeamMembersApi.mockResolvedValue(members);
  fetchMemexTags.mockResolvedValue(catalogue);
});

describe('spec-590 t-28: New milestone dialog — the layout', () => {
  it("carries the prototype's subtitle and hinted labels; Target date stays (optional)", async () => {
    tagAc(AC_2);
    const { dialog } = renderDialog();
    await loaded(dialog);
    expect(
      within(dialog).getByText('You write the need and its acceptance criteria on the milestone page next.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveFocus();
    expect(ownerGroup(dialog)).toHaveAccessibleName('Owner · accountable for the milestone and its ACs');
    expect(assigneesGroup(dialog)).toHaveAccessibleName('Assignees · who builds them (optional)');
    expect(within(dialog).getByRole('group', { name: 'Tag · Specs join by carrying it' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Target date (optional)')).toHaveAttribute('type', 'date');
  });

  it('is wide, pairs Owner with Assignees and Target date with Tag, and collapses to one column when narrow', () => {
    tagAc(AC_2);
    const { dialog } = renderDialog();
    expect(dialog).toHaveClass('max-w-2xl');
    const people = within(dialog).getByTestId('new-milestone-people-row');
    expect(people).toHaveClass('grid', 'grid-cols-1', 'sm:grid-cols-2');
    expect(people).toContainElement(ownerGroup(dialog));
    expect(people).toContainElement(assigneesGroup(dialog));
    const when = within(dialog).getByTestId('new-milestone-target-tag-row');
    expect(when).toHaveClass('grid', 'grid-cols-1', 'sm:grid-cols-2');
    expect(when).toContainElement(within(dialog).getByLabelText('Target date (optional)'));
    expect(when).toContainElement(tagField(dialog));
  });

  it('the footer buttons use the default md size', () => {
    tagAc(AC_2);
    const { dialog } = renderDialog();
    for (const name of ['Cancel', 'Create milestone']) {
      const button = within(dialog).getByRole('button', { name });
      expect(button).toHaveClass('text-sm');
      expect(button).not.toHaveClass('text-xs');
    }
  });

  it('is focus-trapped and closes on Escape', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog, onClose } = renderDialog();
    for (let i = 0; i < 25; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('spec-590 t-28: New milestone dialog — owner and assignees by the people picker', () => {
  it('the owner is the current person by default, and is one person: picking another replaces them', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    expect(within(ownerGroup(dialog)).getByText('Bo Lindqvist')).toBeInTheDocument();
    await user.click(within(ownerGroup(dialog)).getByRole('button', { name: 'Change' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Filter people' }), 'ada');
    await user.click(await within(dialog).findByRole('option', { name: 'Ada Quill' }));
    expect(within(ownerGroup(dialog)).getByText('Ada Quill')).toBeInTheDocument();
    expect(within(ownerGroup(dialog)).queryByText('Bo Lindqvist')).not.toBeInTheDocument();
  });

  it('assignees: filter, pick, "Assign me", and × removes', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await loaded(dialog);
    expect(within(assigneesGroup(dialog)).queryByTestId('avatar')).not.toBeInTheDocument();
    await user.click(within(assigneesGroup(dialog)).getByRole('button', { name: '+ Assign' }));
    expect(within(dialog).getAllByRole('option')[0]).toHaveTextContent('Assign me');
    await user.type(within(dialog).getByRole('textbox', { name: 'Filter people' }), 'mar');
    const options = within(dialog).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveAccessibleName('Cy Marlowe');
    await user.click(within(dialog).getByRole('option', { name: 'Cy Marlowe' }));
    // A pick closes the dropdown; the pill opens it again.
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();
    await user.click(within(assigneesGroup(dialog)).getByRole('button', { name: '+ Assign' }));
    await user.click(within(dialog).getByTestId('new-milestone-assign-me'));
    expect(within(assigneesGroup(dialog)).getByText('Cy Marlowe')).toBeInTheDocument();
    expect(within(assigneesGroup(dialog)).getByText('Bo Lindqvist')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remove Cy Marlowe' }));
    expect(within(dialog).queryByRole('button', { name: 'Remove Cy Marlowe' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Remove Bo Lindqvist' })).toBeInTheDocument();
  });

  it('shows a roster that failed to load as an error, not as loading', async () => {
    tagAc(AC_2);
    listTeamMembersApi.mockRejectedValueOnce(new Error('Members are unavailable'));
    const { dialog } = renderDialog();
    expect(await within(dialog).findByText('Could not load people: Members are unavailable')).toBeInTheDocument();
    expect(within(dialog).queryByText('Loading people…')).not.toBeInTheDocument();
  });
});

describe('spec-590 t-28: New milestone dialog — the tag pill field', () => {
  it('defaults to a slug of the Name, shown as the pill, and follows the Name until the tag is edited', async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await loaded(dialog);
    await user.click(within(dialog).getByLabelText('Name'));
    await user.paste('Lantern Rollout: Phase 2!');
    expect(within(tagField(dialog)).getByTestId('tag-chip')).toHaveAttribute('title', 'milestone::lantern-rollout-phase-2');
    expect(tagField(dialog)).toHaveTextContent('· will be created');

    await typeTag(user, dialog, 'beacon');
    await user.keyboard('{Enter}');
    expect(within(tagField(dialog)).getByTestId('tag-chip')).toHaveAttribute('title', 'milestone::beacon');
    await user.click(within(dialog).getByLabelText('Name'));
    await user.paste(' and more');
    expect(within(tagField(dialog)).getByTestId('tag-chip')).toHaveAttribute('title', 'milestone::beacon');
  });

  it('the group prefix is fixed: only the value is typed', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(tagField(dialog));
    const input = within(dialog).getByTestId('new-milestone-new-tag');
    expect(input).toHaveAccessibleName('Filter or name a tag in milestone');
    expect(within(dialog).getByTestId('new-milestone-tag-prefix')).toHaveTextContent('milestone::');
  });

  it("typing filters the group's free tags, matched case-insensitively; choosing one binds it", async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Quarry search');
    await typeTag(user, dialog, '');
    const free = () => within(dialog).getByTestId('new-milestone-existing-tag');
    expect(within(free()).getAllByRole('option').map((o) => o.getAttribute('data-tag'))).toEqual([
      'milestone::harbour',
      'Milestone::quarry',
    ]);
    await user.type(within(dialog).getByTestId('new-milestone-new-tag'), 'QU');
    expect(within(free()).getAllByRole('option').map((o) => o.getAttribute('data-tag'))).toEqual(['Milestone::quarry']);
    await user.click(within(free()).getByRole('option'));
    expect(tagField(dialog)).toHaveTextContent('· existing tag');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Quarry search',
      ownerUserId: 'u-bo',
      tag: { kind: 'existing', tagId: 'tag-caps' },
    });
  });

  it('a value that exactly matches a free tag binds it, never a duplicate', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'HARBOUR');
    expect(tagField(dialog)).toHaveTextContent('· existing tag');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'HARBOUR',
      ownerUserId: 'u-bo',
      tag: { kind: 'existing', tagId: 'tag-free' },
    });
  });

  it('a new value offers to create it, and creates it', async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Rollout');
    await typeTag(user, dialog, 'lantern');
    const create = within(dialog).getByTestId('new-milestone-tag-create');
    expect(create).toHaveTextContent('Create');
    expect(within(create).getByTestId('tag-chip')).toHaveAttribute('title', 'milestone::lantern');
    await user.click(create);
    expect(tagField(dialog)).toHaveTextContent('· will be created');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Rollout',
      ownerUserId: 'u-bo',
      tag: { kind: 'new', value: 'lantern' },
    });
  });

  it('a tag another milestone holds is never offered, and says so when typed', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Northwind launch');
    await typeTag(user, dialog, 'Northwind');
    expect(within(dialog).queryByTestId('new-milestone-tag-create')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(tagField(dialog)).toHaveTextContent('· already on another milestone');
    await user.click(submit(dialog));
    expect(within(dialog).getByText('milestone::northwind is already on another milestone.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('says so when the group has no free tag to choose', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    switchValue.tagGroup = 'release';
    const { dialog } = renderDialog();
    await loaded(dialog);
    await user.click(tagField(dialog));
    expect(await within(dialog).findByText('No tag in release is free to bind.')).toBeInTheDocument();
  });

  it('Escape closes the tag list without closing the dialog', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog, onClose } = renderDialog();
    await user.click(tagField(dialog));
    await user.keyboard('{Escape}');
    expect(within(dialog).queryByTestId('new-milestone-new-tag')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(tagField(dialog)).toHaveFocus();
  });
});

describe('spec-590 t-15: New milestone dialog — validation mirrors the server', () => {
  it('refuses an empty name and an empty tag without calling the server', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(submit(dialog));
    expect(within(dialog).getByText('Give the milestone a name.')).toBeInTheDocument();
    expect(within(dialog).getByText('Name the tag.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('refuses a name over 500 characters and a tag value over 128', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(within(dialog).getByLabelText('Name'));
    await user.paste('x'.repeat(501));
    const input = await typeTag(user, dialog, '');
    await user.click(input);
    await user.paste('y'.repeat(129));
    await user.keyboard('{Enter}');
    await user.click(submit(dialog));
    expect(within(dialog).getByText('A name is at most 500 characters.')).toBeInTheDocument();
    expect(within(dialog).getByText('A tag is at most 128 characters.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });
});

describe('spec-590 t-15: New milestone dialog — creating', () => {
  it('creates with the default tag, sending only the fields given', async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog, onCreated } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, '  Lantern rollout ');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Lantern rollout',
      ownerUserId: 'u-bo',
      tag: { kind: 'new', value: 'lantern-rollout' },
    });
    expect(onCreated).toHaveBeenCalledWith(CREATED);
  });

  it('creates with an existing tag, another owner, assignees and a target', async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Billing');
    await user.click(within(ownerGroup(dialog)).getByRole('button', { name: 'Change' }));
    await user.click(await within(dialog).findByRole('option', { name: 'Ada Quill' }));
    await user.click(within(assigneesGroup(dialog)).getByRole('button', { name: '+ Assign' }));
    await user.click(within(dialog).getByRole('option', { name: 'Cy Marlowe' }));
    await user.click(within(assigneesGroup(dialog)).getByRole('button', { name: '+ Assign' }));
    await user.click(within(dialog).getByTestId('new-milestone-assign-me'));
    await user.type(within(dialog).getByLabelText('Target date (optional)'), '2026-11-30');
    await typeTag(user, dialog, 'harb');
    await user.click(within(within(dialog).getByTestId('new-milestone-existing-tag')).getByRole('option'));
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Billing',
      ownerUserId: 'u-ada',
      assigneeUserIds: ['u-bo', 'u-cy'],
      targetDate: '2026-11-30',
      tag: { kind: 'existing', tagId: 'tag-free' },
    });
  });

  it("shows the server's refusal as it was sent and keeps the dialog open", async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const refusal = 'The tag "milestone::harbour" is already bound to ms-4.';
    createMilestone.mockRejectedValueOnce(new ApiError(400, refusal));
    const { dialog, onCreated } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Harbour');
    await user.click(submit(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(refusal);
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'New milestone' })).toBeInTheDocument();
  });

  it('a double submit creates once', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    createMilestone.mockReturnValueOnce(new Promise(() => {}));
    const { dialog } = renderDialog();
    await typeName(user, dialog, 'Lantern rollout');
    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await user.dblClick(submit(dialog));
    expect(createMilestone).toHaveBeenCalledTimes(1);
  });
});

describe('spec-590 t-15 review: the tag group and the catalogue can be missing', () => {
  it("when the tag group cannot be read, says so, offers no existing tags, and says the duplicate check is the server's", async () => {
    tagAc(AC_2);
    tagAc(AC_29);
    const user = userEvent.setup();
    switchValue.tagGroup = null;
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    expect(within(dialog).getByText('The milestone tag group could not be read.')).toBeInTheDocument();
    await typeName(user, dialog, 'Lantern rollout');
    // It cannot know whether the tag exists, so it never claims "will be created" (std-50).
    expect(tagField(dialog)).toHaveTextContent('· checked when you create it');
    expect(tagField(dialog)).not.toHaveTextContent('will be created');
    await typeTag(user, dialog, 'harbour');
    expect(within(dialog).getByTestId('new-milestone-new-tag')).toHaveAccessibleName(
      'Filter or name a tag in the milestone tag group',
    );
    expect(within(dialog).queryByTestId('new-milestone-existing-tag')).not.toBeInTheDocument();
    expect(
      within(dialog).getByText('Whether this tag already exists is checked when you create the milestone.'),
    ).toBeInTheDocument();
    await user.keyboard('{Enter}');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Lantern rollout',
      ownerUserId: 'u-bo',
      tag: { kind: 'new', value: 'harbour' },
    });
  });

  it('shows a catalogue that failed to load as an error, not as "no free tags"', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    fetchMemexTags.mockRejectedValueOnce(new Error('Tags are unavailable'));
    const { dialog } = renderDialog();
    await user.click(tagField(dialog));
    expect(await within(dialog).findByText('Could not load tags: Tags are unavailable')).toBeInTheDocument();
    expect(within(dialog).queryByText(/is free to bind/)).not.toBeInTheDocument();
  });
});

describe('spec-590 t-34: the target date names no date format (issue-5)', () => {
  const AC_53 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-53';
  const AC_18 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-18';
  const target = (dialog: HTMLElement) => within(dialog).getByLabelText('Target date (optional)') as HTMLInputElement;

  it('the input carries min and max from the shared year bounds', () => {
    tagAc(AC_53);
    const { dialog } = renderDialog();
    expect(target(dialog)).toHaveAttribute('min', '1970-01-01');
    expect(target(dialog)).toHaveAttribute('max', '9999-12-31');
  });

  it('an over-long year is refused as out of range, never with a format', async () => {
    tagAc(AC_53);
    tagAc(AC_18);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await typeName(user, dialog, 'Lantern');
    fireEvent.change(target(dialog), { target: { value: '202020-01-01' } });
    await user.click(submit(dialog));
    expect(within(dialog).getByText('Choose a date between 1970 and 9999.')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/YYYY|DD\/MM/);
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('an incomplete date asks for a full date; an empty one is fine (the target is optional)', async () => {
    tagAc(AC_53);
    tagAc(AC_18);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Lantern');
    Object.defineProperty(target(dialog), 'validity', { configurable: true, value: { badInput: true } });
    await user.click(submit(dialog));
    expect(within(dialog).getByText('Enter a full date.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
    Object.defineProperty(target(dialog), 'validity', { configurable: true, value: { badInput: false } });
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({ title: 'Lantern', ownerUserId: 'u-bo', tag: { kind: 'new', value: 'lantern' } });
  });
});

describe('spec-590 t-28 review: the tag pill claims only what it knows', () => {
  it('while the catalogue loads, the pill says it is checking, not "will be created"', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    fetchMemexTags.mockReturnValueOnce(new Promise(() => {}));
    const { dialog } = renderDialog();
    await typeName(user, dialog, 'Harbour');
    expect(tagField(dialog)).toHaveTextContent('· checking…');
    expect(tagField(dialog)).not.toHaveTextContent('will be created');
  });

  it('when the catalogue failed, the pill says the check happens on create', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    fetchMemexTags.mockRejectedValueOnce(new Error('Tags are unavailable'));
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Harbour');
    expect(tagField(dialog)).toHaveTextContent('· checked when you create it');
    expect(tagField(dialog)).not.toHaveTextContent('will be created');
  });

  it('opened on the defaulted slug, the field lists every free tag, selects the slug, and ArrowDown reaches the tags', async () => {
    tagAc(AC_29);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await loaded(dialog);
    await typeName(user, dialog, 'Quarry search');
    await user.click(tagField(dialog));
    const input = within(dialog).getByTestId('new-milestone-new-tag') as HTMLInputElement;
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'quarry-search'.length]);
    const free = within(dialog).getByTestId('new-milestone-existing-tag');
    expect(within(free).getAllByRole('option').map((o) => o.getAttribute('data-tag'))).toEqual([
      'milestone::harbour',
      'Milestone::quarry',
    ]);
    await user.keyboard('{ArrowDown}');
    expect(within(free).getAllByRole('option')[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(free).getAllByRole('option')[1]).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(input).toHaveFocus();
  });
});
