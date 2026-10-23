// spec-591 t-15 (std-35) — `milestone.ac_accepted` {with_exception}: fired once per
// accept that commits, from the single AC's Accept dialog and once per AC from "Review and
// accept n ACs". Never on a refusal, on an AC someone else accepted meanwhile ("already
// accepted", skipped), or on a client-side refusal. Props are the one bool, never a handle,
// the statement, the exception or the note. (Withdraw has no track call at all.)
// No spec-591 AC names the adoption events, so these tests carry no AC tag.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MilestoneAcView } from '../../../../api/milestones';

const api = vi.hoisted(() => ({ acceptMilestoneAc: vi.fn(), addMilestoneAcEvidence: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});
const { trackSpy } = vi.hoisted(() => ({ trackSpy: vi.fn() }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: trackSpy }) }));

import { ApiError } from '../../../../api/errors';
import { AC_ALREADY_ACCEPTED_CODE } from '../../../../api/milestones';
import { AcceptDialog } from './AcceptDialog';
import { ReviewAllDialog } from './ReviewAllDialog';

function mac(seq: number): MilestoneAcView {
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
    evidenceLines: [`From Specs: spec-${10 + seq} Spec title · Done · 3 of 3 ACs verified`],
    exceptionText: null,
  };
}

const ACCEPTED = { acceptance: { by: 'Pat Example' } };
const accepted = () => trackSpy.mock.calls.filter(([name]) => name === 'milestone.ac_accepted');

beforeEach(() => {
  trackSpy.mockReset();
  api.acceptMilestoneAc.mockReset();
});

function renderAccept() {
  const props = { onClose: vi.fn(), onChanged: vi.fn(), onAccepted: vi.fn() };
  render(<AcceptDialog milestoneHandle="ms-4" ac={mac(1)} {...props} />);
  return props;
}

describe('milestone.ac_accepted from the Accept dialog', () => {
  it('fires once with with_exception: false on a plain accept', async () => {
    api.acceptMilestoneAc.mockResolvedValue(ACCEPTED);
    const user = userEvent.setup();
    const props = renderAccept();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(props.onAccepted).toHaveBeenCalled());
    expect(accepted()).toEqual([['milestone.ac_accepted', { with_exception: false }]]);
  });

  it('fires once with with_exception: true, carrying none of the exception or note', async () => {
    api.acceptMilestoneAc.mockResolvedValue(ACCEPTED);
    const user = userEvent.setup();
    const props = renderAccept();
    await user.click(screen.getByRole('radio', { name: 'Accept with an exception' }));
    await user.type(screen.getByLabelText(/^Exception/), 'Cents round half-up for now');
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    await waitFor(() => expect(props.onAccepted).toHaveBeenCalled());
    expect(accepted()).toEqual([['milestone.ac_accepted', { with_exception: true }]]);
  });

  it('does not fire on a server refusal, or on a missing exception refused before sending', async () => {
    api.acceptMilestoneAc.mockRejectedValue(new ApiError(500, 'The server could not save this.'));
    const user = userEvent.setup();
    const props = renderAccept();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not save this.');
    await user.click(screen.getByRole('radio', { name: 'Accept with an exception' }));
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    expect(props.onAccepted).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
  });
});

describe('milestone.ac_accepted from Review and accept n ACs', () => {
  it('fires once per AC accepted, never for one already accepted or one refused', async () => {
    api.acceptMilestoneAc
      .mockResolvedValueOnce(ACCEPTED)
      .mockRejectedValueOnce(new ApiError(409, 'ac-2 on ms-4 is already accepted by Robin Sample.', AC_ALREADY_ACCEPTED_CODE))
      .mockRejectedValueOnce(new ApiError(500, 'The server could not save this.'))
      .mockResolvedValueOnce(ACCEPTED);
    const user = userEvent.setup();
    const onChanged = vi.fn();
    render(<ReviewAllDialog milestoneHandle="ms-4" acs={[mac(1), mac(2), mac(3), mac(4)]} onClose={vi.fn()} onChanged={onChanged} />);
    await user.click(screen.getByRole('button', { name: 'Accept 4 ACs' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.acceptMilestoneAc).toHaveBeenCalledTimes(4);
    expect(accepted()).toEqual([
      ['milestone.ac_accepted', { with_exception: false }],
      ['milestone.ac_accepted', { with_exception: false }],
    ]);
  });
});
