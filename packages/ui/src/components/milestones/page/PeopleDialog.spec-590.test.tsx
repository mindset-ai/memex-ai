// spec-590 t-16 — the header's people picker.
//
//   ac-2  a milestone has one owner and any number of assignees, edited from the
//         header. An assignee who has left the org is still listed, checked, as "no
//         longer a member", so they can be unchecked: the server refuses a list naming
//         a non-member, and a picker that hid them would make the list unsaveable.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { person } from '../../../test/milestoneFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada' } }) }));
vi.mock('../../../api/org', () => ({
  listTeamMembersApi: vi.fn().mockResolvedValue([
    { userId: 'u-ada', email: 'ada@example.test', name: 'Ada Quill', role: 'member', joinedAt: '2026-01-01' },
    { userId: 'u-bo', email: 'bo@example.test', name: 'Bo Tamsin', role: 'member', joinedAt: '2026-01-01' },
  ]),
}));

import { PeopleDialog } from './PeopleDialog';

describe('Edit assignees', () => {
  it('lists a departed assignee, checked, as no longer a member, and lets them be unchecked (ac-2)', async () => {
    tagAc(AC(2));
    const onSave = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <PeopleDialog
        mode="assignees"
        selected={[person('u-bo', 'Bo Tamsin'), person('u-gone', 'Dee Former')]}
        onClose={() => {}}
        onSave={onSave}
      />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Edit assignees' });
    const gone = await within(dialog).findByRole('checkbox', { name: 'Dee Former (no longer a member)' });
    expect(gone).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Bo Tamsin' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Ada Quill' })).not.toBeChecked();

    await user.click(gone);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(['u-bo']));
  });

  it('keeps a departed assignee that stays checked, so the server can say why it refuses (ac-2)', async () => {
    tagAc(AC(2));
    const onSave = vi.fn().mockRejectedValue(new Error('u-gone is not a member of this org'));
    const user = userEvent.setup();
    render(
      <PeopleDialog mode="assignees" selected={[person('u-gone', 'Dee Former')]} onClose={() => {}} onSave={onSave} />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Edit assignees' });
    await within(dialog).findByRole('checkbox', { name: 'Dee Former (no longer a member)' });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('u-gone is not a member of this org');
    expect(onSave).toHaveBeenCalledWith(['u-gone']);
  });
});
