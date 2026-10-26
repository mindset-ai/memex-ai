// spec-603 t-4 (dec-1, ac-3, ac-7; spec-590 issue-13): the header's people are written
// with the revision they were read at. On a conflict (409, milestone_stale_revision) the
// page re-reads the milestone and re-applies ONLY its own edit to the fresh assignees, so
// an assignee someone else just added survives.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, person } from '../../../test/milestoneFixtures';
import type { MilestoneDetail } from '../../../api/milestones';
import { ApiError } from '../../../api/errors';

const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-3';
const AC_7 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7';

vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: null }) }));
vi.mock('../../../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));
const api = vi.hoisted(() => ({ updateMilestone: vi.fn(), fetchMilestone: vi.fn() }));
vi.mock('../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneHeader } from './MilestoneHeader';

const ada = person('u-ada', 'Ada Quill');
const bo = person('u-bo', 'Bo Tamsin');
const cy = person('u-cy', 'Cy Rowan');
const OK = { id: 'm', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'] };
const stale = () => new ApiError(409, 'ms-4 has changed since you read it.', 'milestone_stale_revision');

function renderHeader(m: MilestoneDetail) {
  const onChanged = vi.fn();
  render(<MilestoneHeader milestone={m} canWrite onChanged={onChanged} />);
  return { onChanged };
}

beforeEach(() => {
  api.updateMilestone.mockReset();
  api.fetchMilestone.mockReset();
});

describe('the header writes people on a revision (spec-603)', () => {
  it('sends the revision it read the assignees at', async () => {
    tagAc(AC_7);
    api.updateMilestone.mockResolvedValueOnce({ ...OK, revision: 4 });
    const user = userEvent.setup();
    renderHeader(milestoneDetail({ owner: ada, assignees: [ada, bo], revision: 3 }));
    await user.click(screen.getByRole('button', { name: 'Remove Bo Tamsin' }));
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: ['u-ada'], expectedRevision: 3 }),
    );
  });

  it("on a stale revision, re-reads and re-applies only its own removal: the other person's add survives", async () => {
    tagAc(AC_3);
    tagAc(AC_7);
    api.updateMilestone.mockRejectedValueOnce(stale()).mockResolvedValueOnce({ ...OK, revision: 5 });
    // Meanwhile someone assigned Cy: the fresh read has three, at revision 4.
    api.fetchMilestone.mockResolvedValueOnce(milestoneDetail({ owner: ada, assignees: [ada, bo, cy], revision: 4 }));
    const user = userEvent.setup();
    const { onChanged } = renderHeader(milestoneDetail({ owner: ada, assignees: [ada, bo], revision: 3 }));
    await user.click(screen.getByRole('button', { name: 'Remove Bo Tamsin' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { assigneeUserIds: ['u-ada', 'u-cy'], expectedRevision: 4 });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Remove Cy Rowan' })).toBeInTheDocument();
  });
});
