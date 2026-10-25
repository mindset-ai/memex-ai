// spec-593 (dec-6; Design & UX § Milestone page banner) — the banner on the In progress view:
//
//   ac-14  shown at the top while the count is above zero; "Show them" scrolls to Scope
//          changes, focuses its heading and turns on its "Needs a reason" filter; gone after
//          the last reason, without a reload (the page's std-8 refetch hands a new read).
//   ac-2   (scope) the banner's count takes you to those changes on the Scope changes list.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneDetail } from '../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

const api = vi.hoisted(() => ({
  fetchMilestoneHistory: vi.fn(),
  changeMilestoneStage: vi.fn(),
  orderMilestoneSpecs: vi.fn(),
  // spec-592's burn-up panel reads its own data; it never answers here.
  fetchMilestoneBurnup: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneProgressView } from './MilestoneProgressView';

const inProgress = (pendingReasonCount: number): MilestoneDetail =>
  milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    specs: [memberSpec(11, 'build')],
    pendingReasonCount,
  });

function renderView(milestone: MilestoneDetail) {
  const ui = (m: MilestoneDetail) => (
    <MemoryRouter>
      <MilestoneProgressView milestone={m} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>
  );
  const view = render(ui(milestone));
  return { rerender: (m: MilestoneDetail) => view.rerender(ui(m)) };
}

const banner = () => screen.queryByTestId('milestone-reasons-banner');

beforeEach(() => {
  api.fetchMilestoneHistory.mockReset();
  api.fetchMilestoneHistory.mockResolvedValue({ events: [], page: 1, pageSize: 10, total: 0, pageCount: 0, hasMore: false });
});

describe('spec-593: the banner on the In progress view', () => {
  it('sits at the top of the view, above the advance strip and the facts', () => {
    tagAc(AC(14));
    tagAc(AC(2));
    renderView(inProgress(2));
    const view = screen.getByTestId('milestone-progress-view');
    expect(view.firstElementChild).toBe(banner());
    expect(banner()).toHaveTextContent('2 changes need a reason.');
  });

  it('shows nothing with no change needing a reason', () => {
    tagAc(AC(14));
    renderView(inProgress(0));
    expect(banner()).toBeNull();
  });

  it('"Show them" scrolls to Scope changes, focuses its heading and turns on the filter', async () => {
    tagAc(AC(14));
    tagAc(AC(2));
    const user = userEvent.setup();
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      renderView(inProgress(2));
      await user.click(screen.getByRole('link', { name: 'Show them' }));
      const heading = screen.getByRole('heading', { name: 'Scope changes' });
      expect(heading).toHaveFocus();
      expect(scrolled.mock.contexts).toContain(heading);
      expect(screen.getByRole('button', { name: 'Needs a reason (2)' })).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() =>
        expect(api.fetchMilestoneHistory).toHaveBeenCalledWith('ms-4', { page: 1, pageSize: 10, needsReason: true }),
      );
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('is gone when the page reads the milestone again with no change needing a reason', () => {
    tagAc(AC(14));
    const { rerender } = renderView(inProgress(1));
    expect(banner()).not.toBeNull();
    rerender(inProgress(0));
    expect(banner()).toBeNull();
  });
});
