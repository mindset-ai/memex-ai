// spec-590 t-34 (issue-5, ac-53) — the target date dialog never asks a person for a
// date FORMAT. `<input type="date">` shows the date in the browser's locale (DD/MM/YYYY
// here) but always submits ISO, so the server's "YYYY-MM-DD" message, written for API
// callers, read as nonsense when it reached the page. The dialog now checks the date
// before saving, in format-free words, and the input carries min/max from the server's
// own year bounds.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_TARGET_YEAR_MAX, MILESTONE_TARGET_YEAR_MIN } from '@memex/shared';
import { ApiError } from '../../../api/errors';
import { TargetDialog } from './TargetDialog';

const AC_53 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-53';
const AC_18 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-18';
// What the server answers a malformed date (services/milestones/input.ts), for API callers.
const SERVER_FORMAT_MESSAGE = 'A target date must be a calendar date, YYYY-MM-DD';

function renderDialog(targetDate: string | null = null) {
  const onSave = vi.fn().mockRejectedValue(new ApiError(400, SERVER_FORMAT_MESSAGE));
  render(<TargetDialog targetDate={targetDate} canClear onClose={vi.fn()} onSave={onSave} />);
  const dialog = screen.getByRole('dialog', { name: 'Target date' });
  return { onSave, dialog, input: within(dialog).getByTestId('milestone-target-input') as HTMLInputElement };
}

const save = (dialog: HTMLElement) => userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

describe('spec-590 t-34: the target date dialog names no date format', () => {
  it('an over-long year is stopped before saving, in words that name no format', async () => {
    tagAc(AC_53);
    tagAc(AC_18);
    const { dialog, input, onSave } = renderDialog();
    fireEvent.change(input, { target: { value: '202020-01-01' } });
    await save(dialog);
    const alert = await within(dialog).findByRole('alert');
    expect(alert).not.toHaveTextContent('YYYY-MM-DD');
    expect(alert).toHaveTextContent(`Choose a date between ${MILESTONE_TARGET_YEAR_MIN} and ${MILESTONE_TARGET_YEAR_MAX}.`);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('a year below the range says the same', async () => {
    tagAc(AC_53);
    const { dialog, input, onSave } = renderDialog();
    fireEvent.change(input, { target: { value: '1969-12-31' } });
    await save(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Choose a date between 1970 and 9999.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('an empty date asks for one to be chosen', async () => {
    tagAc(AC_53);
    const { dialog, onSave } = renderDialog();
    await save(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Choose a date.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('an incomplete date (the browser holds it as bad input) asks for a full date', async () => {
    tagAc(AC_53);
    const { dialog, input, onSave } = renderDialog();
    Object.defineProperty(input, 'validity', { value: { badInput: true } });
    await save(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a full date.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('the input carries min and max from the shared year bounds', () => {
    tagAc(AC_53);
    const { input } = renderDialog();
    expect(input).toHaveAttribute('min', `${MILESTONE_TARGET_YEAR_MIN}-01-01`);
    expect(input).toHaveAttribute('max', `${MILESTONE_TARGET_YEAR_MAX}-12-31`);
  });

  it('a date in range is saved as the ISO date', async () => {
    tagAc(AC_18);
    const { dialog, input, onSave } = renderDialog();
    onSave.mockResolvedValueOnce(undefined);
    fireEvent.change(input, { target: { value: '2026-11-30' } });
    await save(dialog);
    expect(onSave).toHaveBeenCalledWith('2026-11-30');
  });
});
