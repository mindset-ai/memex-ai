// spec-590 t-16 — Milestone acceptance on the Plan view.
//
//   ac-2  a milestone has its own ACs: listed with "Business acceptance, signed off by the
//         owner", added with "+ Add milestone AC" and edited, through the milestone's
//         own AC routes (never a Spec's).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_AC_STATEMENT_MAX, type MilestoneAcView } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ addMilestoneAc: vi.fn(), editMilestoneAc: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneAcs } from './MilestoneAcs';
import { ApiError } from '../../../../../api/errors';

const ac = (seq: number, statement: string): MilestoneAcView => ({
  id: `mac-${seq}`,
  seq,
  handle: `ac-${seq}`,
  statement,
  status: 'open',
  acceptedBy: null,
  acceptedAt: null,
  note: null,
});

function renderAcs(acs: MilestoneAcView[] = [], canWrite = true) {
  const onChanged = vi.fn();
  render(<MilestoneAcs handle="ms-4" acs={acs} canWrite={canWrite} onChanged={onChanged} />);
  return { onChanged };
}

beforeEach(() => Object.values(api).forEach((f) => f.mockReset()));

describe('Milestone acceptance', () => {
  it('lists the ACs with the owner line (ac-2)', () => {
    tagAc(AC(2));
    renderAcs([ac(1, 'A launch lead sees every Spec in one place.'), ac(2, 'The plan is recorded at Start.')]);
    const box = screen.getByTestId('milestone-acs');
    expect(box).toHaveTextContent('Business acceptance, signed off by the owner');
    const rows = within(box).getAllByTestId('milestone-ac');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('ac-1A launch lead sees every Spec in one place.'),
      expect.stringContaining('ac-2The plan is recorded at Start.'),
    ]);
  });

  it('"+ Add milestone AC" adds through addMilestoneAc (ac-2)', async () => {
    tagAc(AC(2));
    api.addMilestoneAc.mockResolvedValue({ id: 'mac-1', milestoneId: 'id-4', seq: 1, handle: 'ac-1', statement: 'S' });
    const user = userEvent.setup();
    const { onChanged } = renderAcs();

    await user.click(screen.getByRole('button', { name: '+ Add milestone AC' }));
    await user.type(screen.getByLabelText('New milestone AC'), 'Launch leads stop copying numbers by hand.');
    await user.click(screen.getByRole('button', { name: 'Add AC' }));
    await waitFor(() =>
      expect(api.addMilestoneAc).toHaveBeenCalledWith('ms-4', 'Launch leads stop copying numbers by hand.'),
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it('edits an AC through editMilestoneAc, and shows a refusal as returned (ac-2)', async () => {
    tagAc(AC(2));
    api.editMilestoneAc
      .mockRejectedValueOnce(new ApiError(400, "A milestone AC's statement must be at most 2,000 characters"))
      .mockResolvedValueOnce({ id: 'mac-1', milestoneId: 'id-4', seq: 1, handle: 'ac-1', statement: 'New' });
    const user = userEvent.setup();
    const { onChanged } = renderAcs([ac(1, 'Old wording.')]);

    await user.click(screen.getByRole('button', { name: 'Edit ac-1' }));
    const box = screen.getByLabelText('Edit ac-1');
    await user.clear(box);
    await user.type(box, 'New wording.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("A milestone AC's statement must be at most 2,000 characters");
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.editMilestoneAc).toHaveBeenLastCalledWith('ms-4', 'ac-1', 'New wording.'));
    expect(onChanged).toHaveBeenCalled();
  });

  it('refuses a blank statement before a round trip, announced and tied to the field', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderAcs();
    await user.click(screen.getByRole('button', { name: '+ Add milestone AC' }));
    await user.type(screen.getByLabelText('New milestone AC'), '   ');
    await user.click(screen.getByRole('button', { name: 'Add AC' }));
    const message = screen.getByRole('alert');
    expect(message).toHaveTextContent('Write the AC first.');
    const box = screen.getByLabelText('New milestone AC');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box.getAttribute('aria-describedby')).toBe(message.id);
    expect(api.addMilestoneAc).not.toHaveBeenCalled();
  });

  it('refuses a statement over the shared cap before a round trip', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    renderAcs();
    await user.click(screen.getByRole('button', { name: '+ Add milestone AC' }));
    const box = screen.getByLabelText('New milestone AC');
    // Paste rather than type: 2,001 keystrokes is slow and says nothing more.
    await user.click(box);
    await user.paste('x'.repeat(MILESTONE_AC_STATEMENT_MAX + 1));
    await user.click(screen.getByRole('button', { name: 'Add AC' }));
    expect(screen.getByRole('alert')).toHaveTextContent('An AC must be at most 2,000 characters.');
    expect(api.addMilestoneAc).not.toHaveBeenCalled();
  });

  it('offers a read-only visitor no add or edit', () => {
    tagAc(AC(2));
    renderAcs([ac(1, 'Old wording.')], false);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
