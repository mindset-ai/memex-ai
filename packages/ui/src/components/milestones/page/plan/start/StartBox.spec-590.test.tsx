// spec-590 t-16 — the Start box (S11).
//
//   ac-12  Start milestone carries "Records the plan as it stands. Nothing is built or run."
//   ac-18  Start needs a Spec and a target; while it cannot start, the button is disabled
//          and each missing condition is its own line, Spec first, both when both are
//          missing; the server's refusal is shown as returned.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../../../test/milestoneFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ startMilestone: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { StartBox } from './StartBox';
import { ApiError } from '../../../../../api/errors';

const EXPLAINER = 'Records the plan as it stands. Nothing is built or run.';

function renderBox(overrides: Parameters<typeof milestoneDetail>[0] = {}, canWrite = true) {
  const onStarted = vi.fn();
  render(<StartBox milestone={milestoneDetail(overrides)} canWrite={canWrite} onStarted={onStarted} />);
  return { onStarted };
}

beforeEach(() => api.startMilestone.mockReset());

describe('the Start box', () => {
  it('reads "Ready to start · N Specs to deliver · target · days to target" with the explainer (ac-12)', () => {
    tagAc(AC(12));
    renderBox();
    const box = screen.getByTestId('milestone-start-box');
    expect(within(box).getByTestId('milestone-start-ready')).toHaveTextContent(
      'Ready to start · 2 Specs to deliver · Due 30 Oct · 9 days to target',
    );
    expect(within(box).getByRole('button', { name: 'Start milestone' })).toBeEnabled();
    expect(box).toHaveTextContent(EXPLAINER);
  });

  it('says "1 Spec to deliver" for one', () => {
    tagAc(AC(12));
    renderBox({
      facts: {
        ...milestoneDetail().facts,
        specsDone: { ...milestoneDetail().facts.specsDone, total: 1 },
      },
    });
    expect(screen.getByTestId('milestone-start-ready')).toHaveTextContent('1 Spec to deliver');
  });

  it('disables Start and shows both missing conditions, Spec first, when both are missing (ac-18)', () => {
    tagAc(AC(18));
    renderBox({ specs: [], targetDate: null, statusText: 'No Specs yet', startBlockers: ['Add at least one Spec', 'Set a target date'] });
    const box = screen.getByTestId('milestone-start-box');
    expect(within(box).getByRole('button', { name: 'Start milestone' })).toBeDisabled();
    const lines = within(box).getAllByTestId('milestone-start-blocker').map((l) => l.textContent);
    expect(lines).toEqual(['Add at least one Spec', 'Set a target date']);
    expect(box).not.toHaveTextContent(/and\/or/);
    expect(within(box).queryByTestId('milestone-start-ready')).toBeNull();
    expect(box).toHaveTextContent(EXPLAINER);
  });

  it('shows one line when only the target is missing (ac-18)', () => {
    tagAc(AC(18));
    renderBox({ targetDate: null, statusText: 'Needs a target date', startBlockers: ['Set a target date'] });
    const lines = screen.getAllByTestId('milestone-start-blocker').map((l) => l.textContent);
    expect(lines).toEqual(['Set a target date']);
    expect(screen.getByRole('button', { name: 'Start milestone' })).toBeDisabled();
  });

  it('starts through startMilestone, and shows a refusal as returned (ac-18)', async () => {
    tagAc(AC(18));
    tagAc(AC(12));
    api.startMilestone
      .mockRejectedValueOnce(new ApiError(400, 'Start needs: Add at least one Spec'))
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', startedAt: '2026-10-21T10:00:00.000Z', originalPlan: { targetDate: '2026-10-30', specs: [], acs: [] } });
    const user = userEvent.setup();
    const { onStarted } = renderBox();

    await user.click(screen.getByRole('button', { name: 'Start milestone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Start needs: Add at least one Spec');
    await user.click(screen.getByRole('button', { name: 'Start milestone' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(api.startMilestone).toHaveBeenCalledWith('ms-4');
    // Started: the button stays disabled until the page reloads into In progress.
    expect(screen.getByRole('button', { name: 'Start milestone' })).toBeDisabled();
  });

  it('shows the state but no Start button to a read-only visitor', () => {
    tagAc(AC(12));
    renderBox({}, false);
    expect(screen.queryByRole('button', { name: 'Start milestone' })).toBeNull();
    expect(screen.getByTestId('milestone-start-ready')).toBeInTheDocument();
  });
});
