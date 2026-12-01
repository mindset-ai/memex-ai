// spec-664 (ac-2, ac-3, ac-9) — the Spec page's Draft pill by the title: shown only on a
// Spec marked as draft; for a writer it opens "Mark as ready", which posts the act and
// asks the page to reload; for a reader it is the plain label.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';

const markDocReady = vi.fn();
vi.mock('../api/client', () => ({ markDocReady: (...a: unknown[]) => markDocReady(...a) }));

import { DraftControl } from './DraftControl';

const ac = (n: number) => `mindset-prod/memex-building-itself/specs/spec-664/acs/ac-${n}`;
const DRAFT = { id: 'doc-1', draftAt: '2026-11-30T10:00:00.000Z', draftByName: 'Fixture Person' };

beforeEach(() => {
  markDocReady.mockReset();
});

describe('DraftControl', () => {
  it('renders nothing on a Spec that is not a draft', () => {
    tagAc(ac(3));
    const { container } = render(<DraftControl doc={{ id: 'doc-1', draftAt: null }} canWrite onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('a reader sees the plain Draft label, with no action', () => {
    tagAc(ac(3));
    render(<DraftControl doc={DRAFT} canWrite={false} onChange={vi.fn()} />);
    const pill = screen.getByTestId('spec-draft-pill');
    expect(pill.tagName).toBe('SPAN');
    expect(pill).toHaveTextContent('Draft');
    expect(screen.queryByTestId('spec-mark-ready')).toBeNull();
  });

  it('a writer opens the pill, sees who marked it, and marks it ready', async () => {
    tagAc(ac(2));
    tagAc(ac(9));
    markDocReady.mockResolvedValue(undefined);
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DraftControl doc={DRAFT} canWrite onChange={onChange} />);
    await user.click(screen.getByTestId('spec-draft-pill'));
    expect(screen.getByTestId('spec-draft-popover')).toHaveTextContent('Marked as draft by Fixture Person');
    expect(screen.getByTestId('spec-draft-popover')).toHaveTextContent('Its phase is unchanged');
    await user.click(screen.getByTestId('spec-mark-ready'));
    expect(markDocReady).toHaveBeenCalledWith('doc-1');
    await waitFor(() => expect(onChange).toHaveBeenCalled());
  });

  it('a failed act says so inline and keeps the popover open', async () => {
    tagAc(ac(2));
    markDocReady.mockRejectedValue(new Error('Could not reach the server'));
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DraftControl doc={DRAFT} canWrite onChange={onChange} />);
    await user.click(screen.getByTestId('spec-draft-pill'));
    await user.click(screen.getByTestId('spec-mark-ready'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Escape closes the popover', async () => {
    tagAc(ac(2));
    const user = userEvent.setup();
    render(<DraftControl doc={DRAFT} canWrite onChange={vi.fn()} />);
    await user.click(screen.getByTestId('spec-draft-pill'));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('spec-draft-popover')).toBeNull();
  });
});
