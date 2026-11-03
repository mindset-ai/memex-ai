// spec-599 t-1 (review follow-up): the New milestone dialog builds its "free tags to bind"
// list from the tag catalogue, which lists archived tags too (for Manage tags). An archived
// tag is never offered to bind: the server refuses it (restore it first), because a
// milestone bound to an archived tag could be neither restored on its own nor joined.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';

const AC_12 = 'mindset-prod/memex-building-itself/specs/spec-599/acs/ac-12';

vi.mock('../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/milestones')>();
  return { ...actual, createMilestone: vi.fn() };
});
vi.mock('../../api/org', () => ({
  listTeamMembersApi: vi.fn().mockResolvedValue([
    { userId: 'u-bo', email: 'bo@example.test', name: 'Bo Lindqvist', role: 'member', joinedAt: '2026-01-02' },
  ]),
}));
const catalogue = vi.hoisted(() => [
  { id: 'tag-free', memexId: 'mx', scope: 'milestone', value: 'harbour', createdAt: '', archivedAt: null, assignedCount: 0, milestone: null },
  {
    id: 'tag-archived',
    memexId: 'mx',
    scope: 'milestone',
    value: 'quarry',
    createdAt: '',
    archivedAt: '2026-10-30T09:00:00.000Z',
    assignedCount: 2,
    milestone: null,
  },
]);
vi.mock('../../api/docs', () => ({
  fetchMemexTags: vi.fn().mockResolvedValue([]),
  fetchMemexTagsWithCounts: vi.fn().mockResolvedValue(catalogue),
}));
vi.mock('../AuthContext', () => ({
  useAuth: () => ({ token: 't', user: { id: 'u-bo', name: 'Bo Lindqvist', email: 'bo@example.test' } }),
}));
vi.mock('./MilestonesSwitch', () => ({
  useMilestonesSwitch: () => ({ status: 'ready', enabled: true, tagGroup: 'milestone', update: () => {} }),
}));

import { NewMilestoneDialog } from './NewMilestoneDialog';

beforeEach(() => vi.clearAllMocks());

describe('an archived tag is not offered to bind in the New milestone dialog (spec-599)', () => {
  it('the free-tag list leaves the archived tag out and keeps the live one', async () => {
    tagAc(AC_12);
    const user = userEvent.setup();
    render(<NewMilestoneDialog boundTagIds={new Set()} onClose={vi.fn()} onCreated={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'New milestone' });
    await waitFor(() => expect(dialog.querySelector('form')).toHaveAttribute('aria-busy', 'false'));
    await user.type(within(dialog).getByLabelText('Name'), 'Something new');
    await user.click(within(dialog).getByTestId('new-milestone-tag-field'));
    await user.clear(within(dialog).getByTestId('new-milestone-new-tag'));
    const free = within(dialog).getByTestId('new-milestone-existing-tag');
    expect(within(free).getAllByRole('option').map((o) => o.getAttribute('data-tag'))).toEqual(['milestone::harbour']);
  });
});
