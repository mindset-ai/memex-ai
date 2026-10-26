// spec-603 t-9 (spec-591 issue-13): the New milestone dialog must know every tag a
// milestone holds — a Done or archived one included — not only those of the milestones
// listed on the Priorities page (Done ones are listed on their own tab, and archived ones
// nowhere). It reads the binding from the tag catalogue (TagWithCount.milestone), so a
// Done milestone's tag is shown as held, never offered as an existing tag to bind.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';

const AC_6 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6';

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
  { id: 'tag-free', memexId: 'mx', scope: 'milestone', value: 'harbour', createdAt: '', assignedCount: 0, milestone: null },
  {
    id: 'tag-done',
    memexId: 'mx',
    scope: 'milestone',
    value: 'checkout-v2',
    createdAt: '',
    assignedCount: 3,
    milestone: { handle: 'ms-3', title: 'Checkout v2', archived: false },
  },
]);
vi.mock('../../api/docs', () => ({
  fetchMemexTags: vi.fn().mockResolvedValue(catalogue.map(({ assignedCount: _a, milestone: _m, ...t }) => t)),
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

describe('a Done milestone holds its tag in the New milestone dialog (spec-603)', () => {
  it('the auto-slugged tag of a Done milestone reads as held, not as an existing tag to bind', async () => {
    tagAc(AC_6);
    const user = userEvent.setup();
    // The Priorities page lists no Done milestone, so it passes no bound ids for it.
    render(<NewMilestoneDialog boundTagIds={new Set()} onClose={vi.fn()} onCreated={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'New milestone' });
    await waitFor(() => expect(dialog.querySelector('form')).toHaveAttribute('aria-busy', 'false'));
    await user.type(within(dialog).getByLabelText('Name'), 'Checkout v2');
    expect(within(dialog).getByTestId('new-milestone-tag-field')).toHaveTextContent('· already on another milestone');
  });
});
