// spec-591 t-12 — the Accept milestone AC dialog (Design & UX § Sign-off dialogs, "Accept
// milestone AC"; dec-5, dec-7):
//
//   ac-4  the owner accepts a milestone AC, with its evidence in view (and "+ Add
//         evidence" there too), or accepts it with an exception that stays on the record:
//         the exception is required and capped by the shared cap, an optional note rides
//         along, and the copy says acceptance is the owner's call. Refusals (already
//         accepted, Done) are the server's words, and reload the stale page.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneAcView } from '../../../../api/milestones';

const AC4 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-4';

const api = vi.hoisted(() => ({ acceptMilestoneAc: vi.fn(), addMilestoneAcEvidence: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { AC_ALREADY_ACCEPTED_CODE, MILESTONE_AC_EXCEPTION_MAX, MILESTONE_DONE_CODE } from '../../../../api/milestones';
import { AcceptDialog } from './AcceptDialog';

const ac: MilestoneAcView = {
  id: 'mac-1',
  seq: 1,
  handle: 'ac-1',
  statement: 'Invoices total to the cent.',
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
  evidenceLines: ['From Specs: spec-11 Spec title 11 · Done · 14 of 14 ACs verified'],
  exceptionText: null,
};

function renderDialog() {
  const props = { onClose: vi.fn(), onChanged: vi.fn(), onAccepted: vi.fn() };
  render(<AcceptDialog milestoneHandle="ms-4" ac={ac} {...props} />);
  return props;
}

beforeEach(() => Object.values(api).forEach((f) => f.mockReset()));

describe('Accept milestone AC', () => {
  it('shows the statement, the evidence, the owner’s responsibility, and Accept as primary (ac-4)', () => {
    tagAc(AC4);
    renderDialog();
    const dialog = screen.getByTestId('milestone-ac-accept-dialog');
    expect(dialog).toHaveTextContent('Invoices total to the cent.');
    expect(dialog).toHaveTextContent('From Specs: spec-11 Spec title 11 · Done · 14 of 14 ACs verified');
    expect(dialog).toHaveTextContent("Acceptance is the owner's call");
    expect(within(dialog).getByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Accept' })).toBeChecked();
    expect(dialog).toHaveTextContent('The exception is shown on the record and the milestone list');
    const confirm = within(dialog).getByRole('button', { name: 'Accept' });
    expect(confirm.className).toContain('bg-btn-primary');
    expect(dialog.innerHTML).not.toMatch(/status-danger-(bg|border)/);
  });

  it('accepts with an optional note (ac-4)', async () => {
    tagAc(AC4);
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    const props = renderDialog();
    await user.type(screen.getByLabelText('Note (optional)'), '  Checked with finance.  ');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', { note: 'Checked with finance.' }));
    expect(props.onAccepted).toHaveBeenCalled();
  });

  it('accepts plainly with no note sent when none is written (ac-4)', async () => {
    tagAc(AC4);
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example' } });
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', {}));
  });

  it('accepts with an exception, which is then required (ac-4)', async () => {
    tagAc(AC4);
    api.acceptMilestoneAc.mockResolvedValue({ acceptance: { by: 'Pat Example', exception: 'Cards only' } });
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Accept with an exception' }));
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Write the exception, or choose Accept.');
    const field = screen.getByLabelText('Exception');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(api.acceptMilestoneAc).not.toHaveBeenCalled();

    await user.type(field, ' Cards only ');
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    await waitFor(() => expect(api.acceptMilestoneAc).toHaveBeenCalledWith('ms-4', 'ac-1', { exception: 'Cards only' }));
    expect(props.onAccepted).toHaveBeenCalled();
  });

  it('caps the exception and the note by the shared cap, before a round trip (ac-4)', async () => {
    tagAc(AC4);
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('radio', { name: 'Accept with an exception' }));
    await user.click(screen.getByLabelText('Exception'));
    await user.paste('x'.repeat(MILESTONE_AC_EXCEPTION_MAX + 1));
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    expect(screen.getByRole('alert')).toHaveTextContent('An exception must be at most 1,000 characters.');
    await user.clear(screen.getByLabelText('Exception'));
    await user.type(screen.getByLabelText('Exception'), 'Short');
    await user.click(screen.getByLabelText('Note (optional)'));
    await user.paste('y'.repeat(MILESTONE_AC_EXCEPTION_MAX + 1));
    await user.click(screen.getByRole('button', { name: 'Accept with exception' }));
    expect(screen.getByRole('alert')).toHaveTextContent('A note must be at most 1,000 characters.');
    expect(api.acceptMilestoneAc).not.toHaveBeenCalled();
  });

  it.each([
    [AC_ALREADY_ACCEPTED_CODE, 'ac-1 on ms-4 is already accepted by Robin Sample. Withdraw that acceptance first to accept it again.'],
    [MILESTONE_DONE_CODE, 'ms-4 is Done. Reopen the milestone to change this.'],
  ])('shows a %s refusal as the server said it, and reloads the stale page (ac-4)', async (code, message) => {
    tagAc(AC4);
    api.acceptMilestoneAc.mockRejectedValue(new ApiError(409, message, code));
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(props.onChanged).toHaveBeenCalled();
    expect(props.onAccepted).not.toHaveBeenCalled();
  });

  it('adds evidence from inside the dialog and reloads the page (ac-4)', async () => {
    tagAc(AC4);
    api.addMilestoneAcEvidence.mockResolvedValue({ added: { id: 'n' } });
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ }));
    await user.type(screen.getByLabelText('Evidence note for ac-1'), 'Demo https://example.test');
    await user.click(screen.getByRole('button', { name: 'Add evidence' }));
    await waitFor(() => expect(api.addMilestoneAcEvidence).toHaveBeenCalledWith('ms-4', 'ac-1', 'Demo https://example.test'));
    expect(props.onChanged).toHaveBeenCalled();
    expect(props.onAccepted).not.toHaveBeenCalled();
  });

  it('closes on Cancel (ac-4)', async () => {
    tagAc(AC4);
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onClose).toHaveBeenCalled();
  });
});
