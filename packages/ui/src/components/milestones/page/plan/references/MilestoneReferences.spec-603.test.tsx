// spec-603 t-4 (dec-1, ac-3, ac-7; spec-590 issue-13): the references list is written
// with the revision it was read at. When someone else changed the milestone meanwhile
// (409, milestone_stale_revision), the page re-reads it and re-applies ONLY its own
// edit to the fresh list, so the other person's reference survives.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDetail, MilestoneReference } from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';

const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-3';
const AC_7 = 'mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7';

const api = vi.hoisted(() => ({ updateMilestone: vi.fn(), fetchMilestone: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneReferences } from './MilestoneReferences';

const ref = (label: string): MilestoneReference => ({ kind: 'link', label, url: `https://example.test/${label}` });
const OK = { id: 'm', handle: 'ms-4', title: 't', changed: ['references'], revision: 0 };
const stale = () => new ApiError(409, 'ms-4 has changed since you read it.', 'milestone_stale_revision');

function renderRefs(references: MilestoneReference[], revision: number) {
  const onChanged = vi.fn();
  render(
    <MilestoneReferences handle="ms-4" references={references} revision={revision} canWrite onChanged={onChanged} />,
  );
  return { onChanged };
}

beforeEach(() => {
  api.updateMilestone.mockReset();
  api.fetchMilestone.mockReset();
});

describe('references are written on a revision (spec-603)', () => {
  it('sends the revision it read the list at', async () => {
    tagAc(AC_7);
    api.updateMilestone.mockResolvedValueOnce({ ...OK, revision: 4 });
    const user = userEvent.setup();
    renderRefs([ref('r0')], 3);
    await user.click(screen.getByRole('button', { name: 'Remove reference r0' }));
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { references: [], expectedRevision: 3 }),
    );
  });

  it("on a stale revision, re-reads and re-applies only its own remove: the other person's add survives", async () => {
    tagAc(AC_3);
    tagAc(AC_7);
    api.updateMilestone.mockRejectedValueOnce(stale()).mockResolvedValueOnce({ ...OK, revision: 5 });
    // Meanwhile someone added r1: the fresh read has both, at revision 4.
    api.fetchMilestone.mockResolvedValueOnce({ references: [ref('r0'), ref('r1')], revision: 4 } as MilestoneDetail);
    const user = userEvent.setup();
    const { onChanged } = renderRefs([ref('r0')], 3);
    await user.click(screen.getByRole('button', { name: 'Remove reference r0' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    expect(api.fetchMilestone).toHaveBeenCalledWith('ms-4');
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { references: [ref('r1')], expectedRevision: 4 });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.getByText('r1')).toBeInTheDocument();
    expect(screen.queryByText('r0')).toBeNull();
  });

  it('a second conflict is shown as the refusal, nothing more is tried', async () => {
    tagAc(AC_7);
    api.updateMilestone.mockRejectedValueOnce(stale()).mockRejectedValueOnce(stale());
    api.fetchMilestone.mockResolvedValueOnce({ references: [ref('r0')], revision: 4 } as MilestoneDetail);
    const user = userEvent.setup();
    renderRefs([ref('r0')], 3);
    await user.click(screen.getByRole('button', { name: 'Remove reference r0' }));
    expect(await screen.findByText(/has changed since you read it/)).toBeInTheDocument();
    expect(api.updateMilestone).toHaveBeenCalledTimes(2);
  });
});
