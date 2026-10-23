// spec-591 t-12 — "Review and accept n ACs" (Design & UX § Milestone acceptance; dec-5):
//
//   ac-4  one dialog lists each open AC with its evidence; each is accepted as its own
//         write, one after another; ACs already accepted are left out; a refusal is
//         reported against its own AC and never undoes or hides the ones that went
//         through, which can then be retried alone.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView } from '../../../../api/milestones';

const AC4 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-4';

const api = vi.hoisted(() => ({ acceptMilestoneAc: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { AC_ALREADY_ACCEPTED_CODE, MILESTONE_DONE_CODE } from '../../../../api/milestones';
import { ReviewAllDialog } from './ReviewAllDialog';

function mac(seq: number, overrides: Partial<MilestoneAcView> = {}): MilestoneAcView {
  return {
    id: `mac-${seq}`,
    seq,
    handle: `ac-${seq}`,
    statement: `Statement ${seq}`,
    status: 'active',
    acceptedBy: null,
    acceptedAt: null,
    note: null,
    exception: null,
    acceptance: 'open',
    acceptanceLabel: 'Open',
    coveringSpecs: [],
    evidence: [],
    evidenceHidden: 0,
    evidenceLines: [`From Specs: spec-${10 + seq} Spec title ${10 + seq} · Done · 3 of 3 ACs verified`],
    exceptionText: null,
    ...overrides,
  };
}

const ACS = [
  mac(1),
  mac(2, { acceptedAt: '2026-10-22T10:00:00.000Z', acceptance: 'accepted', acceptanceLabel: 'Accepted' }),
  mac(3),
  mac(4),
];

function renderDialog(acs = ACS) {
  const props = { onClose: vi.fn(), onChanged: vi.fn() };
  render(<ReviewAllDialog milestoneHandle="ms-4" acs={acs} {...props} />);
  return props;
}

const itemOf = (handle: string) =>
  screen.getAllByTestId('milestone-ac-review-item').find((i) => i.getAttribute('data-ac') === handle)!;

beforeEach(() => api.acceptMilestoneAc.mockReset());

describe('Review and accept n ACs', () => {
  it('lists each open AC with its evidence, leaving out the accepted ones (ac-4)', () => {
    tagAc(AC4);
    renderDialog();
    const dialog = screen.getByTestId('milestone-ac-review-dialog');
    expect(within(dialog).getByRole('heading', { name: 'Review and accept 3 ACs' })).toBeInTheDocument();
    expect(screen.getAllByTestId('milestone-ac-review-item').map((i) => i.getAttribute('data-ac'))).toEqual(['ac-1', 'ac-3', 'ac-4']);
    expect(itemOf('ac-3')).toHaveTextContent('Statement 3');
    expect(itemOf('ac-3')).toHaveTextContent('From Specs: spec-13 Spec title 13 · Done · 3 of 3 ACs verified');
    expect(dialog).toHaveTextContent("Acceptance is the owner's call");
    expect(within(dialog).getByRole('button', { name: 'Accept 3 ACs' }).className).toContain('bg-btn-primary');
  });

  it('accepts each ticked AC as its own write, in order (ac-4)', async () => {
    tagAc(AC4);
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('checkbox', { name: 'Accept ac-3' }));
    await user.click(screen.getByRole('button', { name: 'Accept 2 ACs' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(2));
    expect(api.acceptMilestoneAc.mock.calls).toEqual([
      ['ms-4', 'ac-1', {}],
      ['ms-4', 'ac-4', {}],
    ]);
    expect(await screen.findByTestId('milestone-ac-review-summary')).toHaveTextContent('Accepted 2.');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it('reports a failure on its own AC and keeps the successes (ac-4)', async () => {
    tagAc(AC4);
    api.acceptMilestoneAc
      .mockResolvedValueOnce({ acceptance: { by: 'Pat Example' } })
      .mockRejectedValueOnce(new ApiError(409, 'ac-3 on ms-4 is already accepted by Robin Sample.', AC_ALREADY_ACCEPTED_CODE))
      .mockRejectedValueOnce(new ApiError(500, 'The server could not save this.'))
      .mockResolvedValueOnce({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Accept 3 ACs' }));
    const summary = await screen.findByTestId('milestone-ac-review-summary');
    expect(summary).toHaveTextContent('Accepted 1. Already accepted 1. Could not accept 1.');
    expect(within(itemOf('ac-1')).getByTestId('milestone-ac-review-result')).toHaveTextContent('Accepted');
    // A skipped AC shows the server's words on their own.
    expect(within(itemOf('ac-3')).getByTestId('milestone-ac-review-result').textContent).toBe(
      'ac-3 on ms-4 is already accepted by Robin Sample.',
    );
    expect(within(itemOf('ac-4')).getByRole('alert')).toHaveTextContent('The server could not save this.');
    expect(props.onChanged).toHaveBeenCalledTimes(1);

    // Only the failed AC is still offered; retrying sends that one write alone.
    expect(screen.getByRole('checkbox', { name: 'Accept ac-1' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Accept ac-3' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Accept 1 AC' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(4));
    expect(api.acceptMilestoneAc).toHaveBeenLastCalledWith('ms-4', 'ac-4', {});
    expect(await screen.findByTestId('milestone-ac-review-summary')).toHaveTextContent('Accepted 2. Already accepted 1.');
  });

  it('stops at a refusal saying the page is behind, and reloads it, even with nothing accepted (ac-4)', async () => {
    tagAc(AC4);
    const done = new ApiError(409, 'ms-4 is Done. Reopen the milestone to change this.', MILESTONE_DONE_CODE);
    api.acceptMilestoneAc.mockRejectedValueOnce(done);
    const user = userEvent.setup();
    const props = renderDialog([mac(1), mac(3)]);
    await user.click(screen.getByRole('button', { name: 'Accept 2 ACs' }));
    expect(await screen.findByTestId('milestone-ac-review-summary')).toHaveTextContent('Accepted 0. Could not accept 1.');
    // The rest would be refused too: nothing more is sent.
    expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(1);
    expect(within(itemOf('ac-3')).queryByTestId('milestone-ac-review-result')).toBeNull();
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it('stops the run when the dialog is closed: no AC after the one in flight is sent (ac-4)', async () => {
    tagAc(AC4);
    let release: (v: unknown) => void = () => undefined;
    api.acceptMilestoneAc.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Accept 3 ACs' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onClose).toHaveBeenCalled();
    release({ acceptance: { by: 'Pat Example' } });
    // The in-flight write went through, so the page still reloads; nothing more is sent.
    await waitFor(() => expect(props.onChanged).toHaveBeenCalledTimes(1));
    expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(1);
  });

  it('sends nothing with no AC ticked (ac-4)', async () => {
    tagAc(AC4);
    const user = userEvent.setup();
    renderDialog([mac(1), mac(3)]);
    await user.click(screen.getByRole('checkbox', { name: 'Accept ac-1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Accept ac-3' }));
    expect(screen.getByRole('button', { name: 'Accept 0 ACs' })).toBeDisabled();
    expect(api.acceptMilestoneAc).not.toHaveBeenCalled();
  });
});
