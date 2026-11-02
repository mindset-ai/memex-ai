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
  // spec-591: an open AC with no exception, covering Specs or evidence yet.
  exception: null,
  acceptance: 'open',
  acceptanceLabel: 'Open',
  coveringSpecs: [],
  evidence: [],
  evidenceHidden: 0,
  evidenceLines: [],
  exceptionText: null,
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
    expect(rows.map((r) => within(r).getByTestId('milestone-ac-statement').textContent)).toEqual([
      'A launch lead sees every Spec in one place.',
      'The plan is recorded at Start.',
    ]);
    expect(within(rows[0]!).getByTestId('milestone-ac-sub')).toHaveTextContent('ac-1 · The owner accepts it at sign-off');
    expect(box).not.toHaveTextContent(/evidence/i);
  });

  it('shows an open AC as a row: a pending circle glyph and an "Open" pill (t-30 item 20, ac-2)', () => {
    tagAc(AC(2));
    renderAcs([ac(1, 'A launch lead sees every Spec in one place.')]);
    const row = screen.getByTestId('milestone-ac');
    const glyph = row.querySelector('svg[data-glyph]');
    expect(glyph).toHaveAttribute('data-shape', 'circle');
    expect(glyph?.querySelector('[data-fill]')).toHaveAttribute('data-fill', 'pending');
    expect(within(row).getByTestId('milestone-ac-open')).toHaveTextContent('Open');
  });

  it('shows no "Open" pill once an AC is accepted, and a settled glyph', () => {
    tagAc(AC(2));
    renderAcs([{ ...ac(1, 'Accepted wording.'), acceptedAt: '2026-10-20T10:00:00.000Z', acceptedBy: 'u-ada' }]);
    const row = screen.getByTestId('milestone-ac');
    expect(within(row).queryByTestId('milestone-ac-open')).toBeNull();
    expect(row.querySelector('svg[data-glyph] [data-fill]')).toHaveAttribute('data-fill', 'settled');
  });

  it('says what milestone ACs are when there are none (t-30 item 17, ac-2)', () => {
    tagAc(AC(2));
    renderAcs([]);
    expect(screen.getByTestId('milestone-acs')).toHaveTextContent(
      'No acceptance criteria yet. These are business acceptance, signed off by the owner.',
    );
    expect(screen.getByRole('heading', { name: 'Milestone acceptance' })).toBeInTheDocument();
    // "+ Add milestone AC" is a default-size button (t-28 item 10).
    expect(screen.getByRole('button', { name: '+ Add milestone AC' }).className).not.toContain('text-xs');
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

    // spec-608 t-1: Edit is on the row's ⋯ menu.
    await user.click(screen.getByRole('button', { name: 'Actions for ac-1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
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
