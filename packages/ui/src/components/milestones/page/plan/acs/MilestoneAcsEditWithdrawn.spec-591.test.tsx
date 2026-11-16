// spec-591 t-19 (dec-14, ac-38) — saving a changed statement on an accepted milestone AC
// withdraws its acceptance on the server; the page says so where the edit was saved, in
// the warning style (never danger), and refetches so the pill reads Open. The note stands
// only while the AC is open: accepted again, it goes. An edit that withdrew nothing shows
// no note.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView } from '../../../../../api/milestones';

const AC38 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-38';

const api = vi.hoisted(() => ({ addMilestoneAc: vi.fn(), editMilestoneAc: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { acceptanceWithdrawnByEditText } from '../../acceptance/acceptanceText';
import { MilestoneAcs } from './MilestoneAcs';

const accepted: MilestoneAcView = {
  id: 'mac-1',
  seq: 1,
  handle: 'ac-1',
  statement: 'Customers can pay by card',
  status: 'active',
  acceptedBy: 'Pat Example',
  acceptedAt: '2026-10-22T10:00:00.000Z',
  note: null,
  exception: null,
  acceptance: 'accepted',
  acceptanceLabel: 'Accepted',
  coveringSpecs: [],
  evidence: [],
  evidenceHidden: 0,
  evidenceLines: ['No evidence yet. The owner accepts it.'],
  exceptionText: null,
};

/** The same AC as the refetch returns it after the withdrawing edit. */
const reopened: MilestoneAcView = {
  ...accepted,
  statement: 'Customers can pay by card or bank',
  acceptedBy: null,
  acceptedAt: null,
  acceptance: 'open',
  acceptanceLabel: 'Open',
};

const written = (acceptanceWithdrawn: boolean) => ({
  id: 'mac-1',
  milestoneId: 'ms-id',
  seq: 1,
  handle: 'ac-1',
  statement: 'Customers can pay by card or bank',
  acceptanceWithdrawn,
});

async function editTo(statement: string) {
  const user = userEvent.setup();
  // spec-608 t-1: Edit is on the row's ⋯ menu.
  await user.click(screen.getByRole('button', { name: 'Actions for ac-1' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
  const box = screen.getByLabelText('Edit ac-1');
  await user.clear(box);
  await user.type(box, statement);
  await user.click(screen.getByRole('button', { name: 'Save' }));
}

describe('MilestoneAcs: an edit that withdrew the acceptance (dec-14)', () => {
  beforeEach(() => {
    api.editMilestoneAc.mockReset();
  });

  it('shows a warning note naming the AC, and the refetched AC reads Open', async () => {
    tagAc(AC38);
    api.editMilestoneAc.mockResolvedValue(written(true));
    const onChanged = vi.fn();
    const props = { handle: 'ms-4', canWrite: true, onChanged, stage: 'sign_off' as const };
    const { rerender } = render(<MilestoneAcs {...props} acs={[accepted]} />);
    expect(screen.getByTestId('milestone-ac-accepted')).toHaveTextContent('Accepted');

    await editTo('Customers can pay by card or bank');

    const note = await screen.findByText(acceptanceWithdrawnByEditText('ac-1'));
    expect(note.closest('[role="status"]')).not.toBeNull();
    expect(note.closest('[role="status"]')!.className).toContain('status-warning');
    expect(note.closest('[role="status"]')!.className).not.toContain('danger');
    expect(onChanged).toHaveBeenCalledTimes(1);

    // The page refetches (onChanged): the AC comes back open, and its pill reads Open.
    rerender(<MilestoneAcs {...props} acs={[reopened]} />);
    expect(screen.getByTestId('milestone-ac-open')).toHaveTextContent('Open');
    expect(screen.queryByTestId('milestone-ac-accepted')).toBeNull();
    expect(screen.getByText(acceptanceWithdrawnByEditText('ac-1'))).toBeInTheDocument();
  });

  it('drops the note once the AC is accepted again', async () => {
    tagAc(AC38);
    api.editMilestoneAc.mockResolvedValue(written(true));
    const props = { handle: 'ms-4', canWrite: true, onChanged: vi.fn(), stage: 'sign_off' as const };
    const { rerender } = render(<MilestoneAcs {...props} acs={[accepted]} />);

    await editTo('Customers can pay by card or bank');
    await screen.findByText(acceptanceWithdrawnByEditText('ac-1'));
    rerender(<MilestoneAcs {...props} acs={[reopened]} />);
    expect(screen.getByText(acceptanceWithdrawnByEditText('ac-1'))).toBeInTheDocument();

    // Someone re-accepts the new words: the note would now be stale.
    const reaccepted = { ...accepted, statement: 'Customers can pay by card or bank', acceptedAt: '2026-10-23T09:00:00.000Z' };
    rerender(<MilestoneAcs {...props} acs={[reaccepted]} />);
    expect(screen.queryByText(acceptanceWithdrawnByEditText('ac-1'))).toBeNull();
  });

  it('shows no note when the edit withdrew nothing', async () => {
    tagAc(AC38);
    api.editMilestoneAc.mockResolvedValue(written(false));
    const onChanged = vi.fn();
    render(<MilestoneAcs handle="ms-4" acs={[accepted]} canWrite onChanged={onChanged} stage="sign_off" />);

    await editTo('Customers can pay by card');

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(acceptanceWithdrawnByEditText('ac-1'))).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
