// spec-589 t-7 (ac-11, the dialog part; Design & UX "The reason dialog", c-12) — the
// one reason dialog the card menu (t-8) and the Spec page (t-9) both open.
//
// What is pinned: it borrows ArchiveSpecDialog's STRUCTURE only. A pause is advisory
// and fully reversible, so nothing here may read as destructive — no danger button,
// no warning icon. The reason is required (the button stays disabled while it is
// blank), capped at 280 with a visible counter, and the placeholder warns that the
// reason is public [std-31].
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { PauseReasonDialog, PAUSE_REASON_MAX_LENGTH } from './PauseReasonDialog';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const pauseDoc = vi.fn();
const unpauseDoc = vi.fn();
vi.mock('../api/client', () => ({
  pauseDoc: (...a: unknown[]) => pauseDoc(...a),
  unpauseDoc: (...a: unknown[]) => unpauseDoc(...a),
}));

const PLACEHOLDER = "Visible to anyone who can read this Memex. Don't name people or customers.";

beforeEach(() => {
  pauseDoc.mockReset().mockResolvedValue(undefined);
  unpauseDoc.mockReset().mockResolvedValue(undefined);
});

function renderDialog(mode: 'pause' | 'unpause', extra: Partial<Parameters<typeof PauseReasonDialog>[0]> = {}) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(
    <PauseReasonDialog mode={mode} docId="doc-1" title="Some Spec" onClose={onClose} onDone={onDone} {...extra} />,
  );
  return { onClose, onDone };
}

describe('PauseReasonDialog (spec-589 t-7)', () => {
  it('pause: neutral copy, the std-31 placeholder, a Pause button and nothing destructive', () => {
    tagAc(AC(11));
    renderDialog('pause');
    const dialog = screen.getByRole('dialog', { name: 'Pause Spec' });
    expect(
      screen.getByText('Agents will stop and ask before working on this Spec. You can unpause any time.'),
    ).toBeInTheDocument();
    const reason = screen.getByLabelText(/reason/i);
    expect(reason.tagName).toBe('TEXTAREA');
    expect(reason).toHaveAttribute('placeholder', PLACEHOLDER);
    expect(reason).toBeRequired();
    const submit = screen.getByRole('button', { name: 'Pause' });
    // Neutral: the primary button, never Archive's danger styling or a warning icon.
    expect(submit.className).toMatch(/bg-btn-primary/);
    expect(dialog.innerHTML).not.toMatch(/status-danger|status-warning/);
  });

  it('unpause: an Unpause button, the same placeholder, still neutral', () => {
    tagAc(AC(11));
    renderDialog('unpause');
    expect(screen.getByRole('dialog', { name: 'Unpause Spec' })).toBeInTheDocument();
    expect(screen.getByLabelText(/reason/i)).toHaveAttribute('placeholder', PLACEHOLDER);
    const submit = screen.getByRole('button', { name: 'Unpause' });
    expect(submit.className).toMatch(/bg-btn-primary/);
    expect(screen.queryByText(/Agents will stop and ask/)).not.toBeInTheDocument();
  });

  it('will not submit a blank reason: the button stays disabled until there is text', async () => {
    tagAc(AC(11));
    renderDialog('pause');
    const submit = screen.getByRole('button', { name: 'Pause' });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/reason/i), '    ');
    expect(submit).toBeDisabled();
    await userEvent.click(submit);
    expect(pauseDoc).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText(/reason/i), 'waiting on review');
    expect(submit).toBeEnabled();
  });

  it('caps the reason at 280, matching the server, with a live counter', async () => {
    tagAc(AC(11));
    expect(PAUSE_REASON_MAX_LENGTH).toBe(280);
    renderDialog('pause');
    const reason = screen.getByLabelText(/reason/i);
    expect(reason).toHaveAttribute('maxLength', '280');
    expect(screen.getByText('0/280')).toBeInTheDocument();
    await userEvent.type(reason, 'parked');
    expect(screen.getByText('6/280')).toBeInTheDocument();
  });

  it('pause sends the trimmed reason, then reports it and closes', async () => {
    tagAc(AC(11));
    const { onClose, onDone } = renderDialog('pause');
    await userEvent.type(screen.getByLabelText(/reason/i), '  waiting on review  ');
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(pauseDoc).toHaveBeenCalledWith('doc-1', 'waiting on review'));
    expect(unpauseDoc).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledWith('waiting on review');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('unpause calls unpauseDoc', async () => {
    tagAc(AC(11));
    const { onDone } = renderDialog('unpause');
    await userEvent.type(screen.getByLabelText(/reason/i), 'review done');
    await userEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(unpauseDoc).toHaveBeenCalledWith('doc-1', 'review done'));
    expect(pauseDoc).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledWith('review done');
  });

  it('a refusal shows inline as a neutral error, keeps the typed reason, refocuses it, and does not close', async () => {
    tagAc(AC(11));
    pauseDoc.mockRejectedValueOnce(new Error('Restore it first.'));
    const { onClose, onDone } = renderDialog('pause');
    await userEvent.type(screen.getByLabelText(/reason/i), 'parked');
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Restore it first.');
    // Readable as an error, but no destructive colour (c-12).
    expect(alert.className).not.toMatch(/status-danger/);
    expect(screen.getByLabelText(/reason/i)).toHaveValue('parked');
    await waitFor(() => expect(screen.getByLabelText(/reason/i)).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('while the act is in flight, Escape, the backdrop and the close button do not close it', async () => {
    tagAc(AC(11));
    let settle: () => void = () => {};
    pauseDoc.mockReturnValueOnce(new Promise<void>((resolve) => { settle = resolve; }));
    const { onClose } = renderDialog('pause');
    await userEvent.type(screen.getByLabelText(/reason/i), 'parked');
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(pauseDoc).toHaveBeenCalled());

    await userEvent.keyboard('{Escape}');
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toBeDisabled();
    await userEvent.click(close);
    await userEvent.click(screen.getByRole('dialog').parentElement!);
    expect(onClose).not.toHaveBeenCalled();

    settle();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('Escape and Cancel close without calling the server', async () => {
    tagAc(AC(11));
    const { onClose } = renderDialog('pause');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(pauseDoc).not.toHaveBeenCalled();
  });

  it('renders the reason box empty and focused, and the Spec title as text', () => {
    tagAc(AC(11));
    renderDialog('pause', { title: '<b>Not HTML</b>' });
    expect(screen.getByLabelText(/reason/i)).toHaveFocus();
    expect(screen.getByText(/<b>Not HTML<\/b>/)).toBeInTheDocument();
  });
});
