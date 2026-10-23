// spec-591 t-10 — Back to In progress and Reopen (dec-9; Design & UX § Sign-off dialogs,
// "Reopen <name> / Back to In progress"): a required reason, a line saying what happens,
// and the stage move through the REST client.
//
//   ac-21  each is refused without a non-blank reason: a blank (or whitespace) reason is
//          stopped here, before any request, and announced; an overlong one too, at the
//          shared cap. With one, the client is called with the trimmed reason: Back moves
//          Sign off → In progress, Reopen moves Done → Sign off (never to Plan). A server
//          refusal is shown as it said it, role="alert".
//   ac-29  the dialogs say what each move does: Reopen goes back to Sign off, its record
//          kept in history and the time since Done not counted as active time.
// Neither carries a warning, so each confirms with the primary button (severity rule).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { REOPEN_NEEDS_REASON_CODE } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({ changeMilestoneStage: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MILESTONE_MOVE_REASON_MAX } from '../../../../api/milestones';
import { ApiError } from '../../../../api/errors';
import { StageReasonButton, StageReasonDialog, type StageReasonMove } from './StageReasonDialog';

const MILESTONE = { handle: 'ms-4', title: 'Spring launch' };

const moved = (from: string, to: string, reason: string) => ({
  id: 'id-4',
  handle: 'ms-4',
  from,
  to,
  reason,
  doneAt: null,
  doneRecord: null,
});

beforeEach(() => {
  api.changeMilestoneStage.mockReset();
});

function renderDialog(move: StageReasonMove) {
  const onClose = vi.fn();
  const onMoved = vi.fn();
  render(<StageReasonDialog move={move} milestone={MILESTONE} onClose={onClose} onMoved={onMoved} />);
  return { onClose, onMoved };
}

const CASES = [
  {
    move: 'back' as const,
    title: 'Back to In progress',
    confirm: 'Back to In progress',
    to: 'in_progress',
    from: 'sign_off',
    line: 'It goes back to In progress. Its acceptances and the Specs and issues already settled stay as they are.',
  },
  {
    move: 'reopen' as const,
    title: 'Reopen Spring launch',
    confirm: 'Reopen milestone',
    to: 'sign_off',
    from: 'done',
    line: "It goes back to Sign off. Its record is kept in history, and the time since it was marked done doesn't count as active time.",
  },
];

describe.each(CASES)('spec-591 — the $title dialog', ({ move, title, confirm, to, from, line }) => {
  const dialog = () => screen.getByRole('dialog', { name: title });

  it('says what happens, and has a labelled, required reason (ac-29)', () => {
    tagAc(AC(29));
    renderDialog(move);
    expect(within(dialog()).getByText(line)).toBeInTheDocument();
    expect(within(dialog()).getByLabelText('Reason')).toBeInTheDocument();
  });

  it('refuses a blank or whitespace reason before any request, and announces it (ac-21)', async () => {
    tagAc(AC(21));
    const user = userEvent.setup();
    renderDialog(move);
    await user.click(within(dialog()).getByRole('button', { name: confirm }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    await user.type(within(dialog()).getByLabelText('Reason'), '    ');
    await user.click(within(dialog()).getByRole('button', { name: confirm }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Give a reason.');
    expect(within(dialog()).getByLabelText('Reason')).toHaveFocus();
    expect(api.changeMilestoneStage).not.toHaveBeenCalled();
  });

  it('refuses a reason over the shared cap before any request (ac-21)', async () => {
    tagAc(AC(21));
    const user = userEvent.setup();
    renderDialog(move);
    const field = within(dialog()).getByLabelText('Reason');
    await user.click(field);
    await user.paste('x'.repeat(MILESTONE_MOVE_REASON_MAX + 1));
    await user.click(within(dialog()).getByRole('button', { name: confirm }));
    expect(within(dialog()).getByRole('alert')).toHaveTextContent(`at most ${MILESTONE_MOVE_REASON_MAX} characters`);
    expect(api.changeMilestoneStage).not.toHaveBeenCalled();
  });

  it(`moves the milestone to ${to} with the trimmed reason, through the client (ac-21, ac-29)`, async () => {
    tagAc(AC(21));
    tagAc(AC(29));
    const user = userEvent.setup();
    const result = moved(from, to, 'A Spec needs more work');
    api.changeMilestoneStage.mockResolvedValue(result);
    const { onMoved } = renderDialog(move);
    await user.type(within(dialog()).getByLabelText('Reason'), '  A Spec needs more work  ');
    await user.click(within(dialog()).getByRole('button', { name: confirm }));
    expect(api.changeMilestoneStage).toHaveBeenCalledTimes(1);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', to, 'A Spec needs more work');
    expect(api.changeMilestoneStage.mock.calls[0][1]).not.toBe('plan');
    expect(onMoved).toHaveBeenCalledWith(result);
  });

  it("shows the server's refusal as it said it, announced (ac-21)", async () => {
    tagAc(AC(21));
    const user = userEvent.setup();
    api.changeMilestoneStage.mockRejectedValue(
      new ApiError(400, 'A reason is needed to move ms-4 back.', REOPEN_NEEDS_REASON_CODE),
    );
    const { onMoved } = renderDialog(move);
    await user.type(within(dialog()).getByLabelText('Reason'), 'Because');
    await user.click(within(dialog()).getByRole('button', { name: confirm }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('A reason is needed to move ms-4 back.');
    expect(onMoved).not.toHaveBeenCalled();
    expect(within(dialog()).getByRole('button', { name: confirm })).toBeEnabled();
  });

  it('confirms with the primary button, never warning or danger, and Cancel closes it (ac-29)', async () => {
    tagAc(AC(29));
    const user = userEvent.setup();
    const { onClose } = renderDialog(move);
    const button = within(dialog()).getByRole('button', { name: confirm });
    expect(button.className).toContain('bg-btn-primary');
    expect(button.className).not.toMatch(/warning|danger/);
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('spec-591 — StageReasonButton, the trigger t-11 and t-13 place', () => {
  it.each([
    ['back' as const, 'Back to In progress', 'Back to In progress', 'in_progress'],
    ['reopen' as const, 'Reopen milestone', 'Reopen Spring launch', 'sign_off'],
  ])('%s: opens its dialog, moves the milestone, then closes and reloads (ac-29)', async (move, label, title, to) => {
    tagAc(AC(29));
    const user = userEvent.setup();
    api.changeMilestoneStage.mockResolvedValue(moved('x', to, 'Needs more work'));
    const onChanged = vi.fn();
    render(<StageReasonButton move={move} milestone={MILESTONE} onChanged={onChanged} />);
    const trigger = screen.getByRole('button', { name: label });
    expect(trigger.className).toContain('bg-btn-secondary');
    await user.click(trigger);
    const d = screen.getByRole('dialog', { name: title });
    await user.type(within(d).getByLabelText('Reason'), 'Needs more work');
    await user.click(within(d).getAllByRole('button', { name: move === 'back' ? label : 'Reopen milestone' }).at(-1)!);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', to, 'Needs more work');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
