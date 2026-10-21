// spec-590 t-15 — the New milestone dialog (Design & UX § New milestone dialog, ac-2):
// name; owner (the current person by default); assignees (optional); target (optional
// until Start); and the tag — a new one in the milestone tag group ("will be created"),
// or an existing tag in the group that no milestone holds. The client checks what the
// server checks, so a bad field is refused before a round trip; anything the server
// still refuses (a tag bound meanwhile, an archived milestone's tag) is shown as sent.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';

const AC_2 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-2';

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
  { id: 'tag-free', memexId: 'mx', scope: 'milestone', value: 'harbour', createdAt: '' },
  { id: 'tag-held', memexId: 'mx', scope: 'milestone', value: 'northwind', createdAt: '' },
  { id: 'tag-caps', memexId: 'mx', scope: 'Milestone', value: 'quarry', createdAt: '' },
  { id: 'tag-other', memexId: 'mx', scope: 'priority', value: 'high', createdAt: '' },
  { id: 'tag-flat', memexId: 'mx', scope: null, value: 'bug', createdAt: '' },
]);
const fetchMemexTags = vi.hoisted(() => vi.fn());
vi.mock('../../api/docs', () => ({ fetchMemexTags }));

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

beforeEach(() => {
  vi.clearAllMocks();
  switchValue.tagGroup = 'milestone';
  listTeamMembersApi.mockResolvedValue(members);
  fetchMemexTags.mockResolvedValue(catalogue);
});

describe('spec-590 t-15: New milestone dialog — the fields', () => {
  it('has name, owner (the current person by default), assignees, target and the tag', async () => {
    tagAc(AC_2);
    const { dialog } = renderDialog();
    expect(within(dialog).getByLabelText('Name')).toHaveFocus();
    const owner = within(dialog).getByLabelText('Owner') as HTMLSelectElement;
    await within(dialog).findByRole('option', { name: 'Ada Quill' });
    expect(owner.value).toBe('u-bo');
    expect(within(dialog).getByRole('group', { name: 'Assignees (optional)' })).toBeInTheDocument();
    expect(await within(dialog).findByRole('checkbox', { name: 'Cy Marlowe' })).not.toBeChecked();
    expect(within(dialog).getByLabelText('Target date (optional)')).toHaveAttribute('type', 'date');
    expect(within(dialog).getByRole('radio', { name: /New tag/ })).toBeChecked();
    expect(within(dialog).getByText(/will be created/)).toBeInTheDocument();
  });

  it('offers as existing tags only the unbound tags in the group, matched case-insensitively', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    const select = await within(dialog).findByLabelText('Existing tag in milestone');
    const options = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose a tag…', 'milestone::harbour', 'Milestone::quarry']);
  });

  it('says so when the group has no unbound tag to choose', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    switchValue.tagGroup = 'release';
    const { dialog } = renderDialog();
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    expect(await within(dialog).findByText('No tag in release is free to bind.')).toBeInTheDocument();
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

describe('spec-590 t-15: New milestone dialog — validation mirrors the server', () => {
  it('refuses an empty name and a missing new tag without calling the server', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(submit(dialog));
    expect(within(dialog).getByText('Give the milestone a name.')).toBeInTheDocument();
    expect(within(dialog).getByText('Name the new tag.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('refuses a name over 500 characters and a tag value over 128', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.click(within(dialog).getByLabelText('Name'));
    await user.paste('x'.repeat(501));
    await user.click(within(dialog).getByLabelText('New tag in milestone'));
    await user.paste('y'.repeat(129));
    await user.click(submit(dialog));
    expect(within(dialog).getByText('A name is at most 500 characters.')).toBeInTheDocument();
    expect(within(dialog).getByText('A tag is at most 128 characters.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('refuses a new tag the group already has, pointing at the existing one', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), 'Harbour billing');
    await within(dialog).findByRole('option', { name: 'Ada Quill' }); // the catalogue has loaded
    await user.type(within(dialog).getByLabelText('New tag in milestone'), 'HARBOUR');
    await user.click(submit(dialog));
    expect(
      within(dialog).getByText('milestone::harbour already exists. Choose it as an existing tag instead.'),
    ).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('refuses an existing-tag choice with no tag chosen', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), 'Harbour billing');
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    await within(dialog).findByLabelText('Existing tag in milestone');
    await user.click(submit(dialog));
    expect(within(dialog).getByText('Choose a tag.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });
});

describe('spec-590 t-15: New milestone dialog — creating', () => {
  it('creates with a new tag, sending only the fields given', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog, onCreated } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), '  Lantern rollout ');
    await user.type(within(dialog).getByLabelText('New tag in milestone'), ' lantern');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Lantern rollout',
      ownerUserId: 'u-bo',
      tag: { kind: 'new', value: 'lantern' },
    });
    expect(onCreated).toHaveBeenCalledWith(CREATED);
  });

  it('creates with an existing tag, another owner, assignees and a target', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), 'Harbour billing');
    await within(dialog).findByRole('option', { name: 'Ada Quill' });
    await user.selectOptions(within(dialog).getByLabelText('Owner'), 'u-ada');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cy Marlowe' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Bo Lindqvist' }));
    await user.type(within(dialog).getByLabelText('Target date (optional)'), '2026-11-30');
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    await user.selectOptions(await within(dialog).findByLabelText('Existing tag in milestone'), 'tag-free');
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Harbour billing',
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
    await user.type(within(dialog).getByLabelText('Name'), 'Harbour billing');
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    await user.selectOptions(await within(dialog).findByLabelText('Existing tag in milestone'), 'tag-free');
    await user.click(submit(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(refusal);
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'New milestone' })).toBeInTheDocument();
  });
});

describe('spec-590 t-15 review: the tag group, the roster and the catalogue can be missing', () => {
  it("when the tag group cannot be read, says so, disables Existing, and says the duplicate check is the server's", async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    switchValue.tagGroup = null;
    createMilestone.mockResolvedValueOnce(CREATED);
    const { dialog } = renderDialog();
    expect(within(dialog).getByText('The milestone tag group could not be read.')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Existing tag/ })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Name'), 'Lantern rollout');
    await user.type(within(dialog).getByLabelText('New tag in the milestone tag group'), 'harbour');
    expect(
      within(dialog).getByText('Whether this tag already exists is checked when you create the milestone.'),
    ).toBeInTheDocument();
    await user.click(submit(dialog));
    expect(createMilestone).toHaveBeenCalledWith({
      title: 'Lantern rollout',
      ownerUserId: 'u-bo',
      tag: { kind: 'new', value: 'harbour' },
    });
  });

  it('shows a roster that failed to load as an error, not as loading', async () => {
    tagAc(AC_2);
    listTeamMembersApi.mockRejectedValueOnce(new Error('Members are unavailable'));
    const { dialog } = renderDialog();
    expect(await within(dialog).findByText('Could not load people: Members are unavailable')).toBeInTheDocument();
    expect(within(dialog).queryByText('Loading people…')).not.toBeInTheDocument();
  });

  it('shows a catalogue that failed to load as an error, not as "no free tags"', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    fetchMemexTags.mockRejectedValueOnce(new Error('Tags are unavailable'));
    const { dialog } = renderDialog();
    await user.click(within(dialog).getByRole('radio', { name: /Existing tag/ }));
    expect(await within(dialog).findByText('Could not load tags: Tags are unavailable')).toBeInTheDocument();
    expect(within(dialog).queryByText(/is free to bind/)).not.toBeInTheDocument();
  });

  it('a new tag that a milestone already holds says it belongs to another milestone', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { dialog } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), 'Northwind launch');
    await within(dialog).findByRole('option', { name: 'Ada Quill' });
    await user.type(within(dialog).getByLabelText('New tag in milestone'), 'Northwind');
    await user.click(submit(dialog));
    expect(within(dialog).getByText('milestone::northwind already belongs to another milestone.')).toBeInTheDocument();
    expect(createMilestone).not.toHaveBeenCalled();
  });

  it('a double submit creates once', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    createMilestone.mockReturnValueOnce(new Promise(() => {}));
    const { dialog } = renderDialog();
    await user.type(within(dialog).getByLabelText('Name'), 'Lantern rollout');
    await user.type(within(dialog).getByLabelText('New tag in milestone'), 'lantern');
    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await user.dblClick(submit(dialog));
    expect(createMilestone).toHaveBeenCalledTimes(1);
  });
});
