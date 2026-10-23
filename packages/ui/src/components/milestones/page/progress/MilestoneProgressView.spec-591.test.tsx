// spec-591 t-10 — In progress: the way into Sign off (Design & UX § In progress). An
// advance strip above the fact tiles says when to move on and that sign-off is the
// owner's check, with Move to Sign off: a forward move, so no reason is asked.
//
//   ac-13  anyone with write access can press it (dec-5: no owner check here or on the
//          server): it moves the milestone to Sign off through the client, with no reason,
//          then reloads the page; a refusal is shown as the server said it. A read-only
//          visitor sees the strip's words but no button.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail, person } from '../../../../test/milestoneFixtures';

const AC13 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-13';

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

const api = vi.hoisted(() => ({ changeMilestoneStage: vi.fn(), orderMilestoneSpecs: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { MilestoneProgressView } from './MilestoneProgressView';

const STRIP_TEXT = 'In progress. When the work is nearly finished, move the milestone to Sign off to check it is really done.';

function renderView(canWrite: boolean) {
  const onChanged = vi.fn();
  // The owner is someone other than whoever is looking: the button does not care (dec-5).
  const milestone = milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: person('u-someone-else', 'Iris Vale'),
    specs: [memberSpec(11, 'build')],
  });
  render(
    <MemoryRouter>
      <MilestoneProgressView milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={() => () => undefined} />
    </MemoryRouter>,
  );
  return { onChanged };
}

const strip = () => screen.getByTestId('milestone-advance-strip');

beforeEach(() => {
  api.changeMilestoneStage.mockReset();
});

describe('spec-591 — Move to Sign off (ac-13)', () => {
  it("shows the strip above the facts, saying sign-off is the owner's check", () => {
    tagAc(AC13);
    renderView(true);
    expect(within(strip()).getByText(STRIP_TEXT)).toBeInTheDocument();
    expect(within(strip()).getByText("Sign-off is the owner's check that the milestone is really finished.")).toBeInTheDocument();
    const firstFact = screen.getAllByTestId('milestone-fact-value')[0];
    expect(strip().compareDocumentPosition(firstFact) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('moves the milestone to Sign off with no reason, through the client, then reloads', async () => {
    tagAc(AC13);
    const user = userEvent.setup();
    api.changeMilestoneStage.mockResolvedValue({
      id: 'id-4',
      handle: 'ms-4',
      from: 'in_progress',
      to: 'sign_off',
      reason: null,
      doneAt: null,
      doneRecord: null,
    });
    const { onChanged } = renderView(true);
    const button = within(strip()).getByRole('button', { name: 'Move to Sign off' });
    expect(button.className).toContain('bg-btn-primary');
    await user.click(button);
    expect(api.changeMilestoneStage).toHaveBeenCalledTimes(1);
    expect(api.changeMilestoneStage).toHaveBeenCalledWith('ms-4', 'sign_off');
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("shows a refusal as the server said it, and doesn't reload", async () => {
    tagAc(AC13);
    const user = userEvent.setup();
    api.changeMilestoneStage.mockRejectedValue(new ApiError(409, 'ms-4 is not in progress.'));
    const { onChanged } = renderView(true);
    await user.click(within(strip()).getByRole('button', { name: 'Move to Sign off' }));
    expect(await within(strip()).findByRole('alert')).toHaveTextContent('ms-4 is not in progress.');
    expect(onChanged).not.toHaveBeenCalled();
    expect(within(strip()).getByRole('button', { name: 'Move to Sign off' })).toBeEnabled();
  });

  it('offers a read-only visitor the words but no button', () => {
    tagAc(AC13);
    renderView(false);
    expect(within(strip()).getByText(STRIP_TEXT)).toBeInTheDocument();
    expect(within(strip()).queryByRole('button')).toBeNull();
  });
});
