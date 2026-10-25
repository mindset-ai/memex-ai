// spec-593 (dec-6; Design & UX § Milestone page banner) — the banner on the Sign off view:
//
//   ac-14  shown at the top while the count is above zero; "Show them" opens the Scope
//          changes summary (hidden behind its button in Sign off), focuses the Scope changes
//          heading and turns on its "Needs a reason" filter; gone once the count is zero.
//   ac-2   (scope) at Sign off too, the banner's count takes you to those changes.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MilestoneDetail } from '../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

const api = vi.hoisted(() => ({ fetchMilestoneHistory: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

import { MilestoneSignOffView } from './MilestoneSignOffView';

const signOff = milestoneSignOff();
const atSignOff = (pendingReasonCount: number): MilestoneDetail =>
  milestoneDetail({ stage: 'sign_off', startedAt: '2026-10-10T09:00:00.000Z', signOff, pendingReasonCount });

function renderView(milestone: MilestoneDetail) {
  const ui = (m: MilestoneDetail) => (
    <MemoryRouter>
      <MilestoneSignOffView milestone={m} signOff={signOff} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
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

describe('spec-593: the banner on the Sign off view', () => {
  it('sits at the top of the view, above the callout', () => {
    tagAc(AC(14));
    tagAc(AC(2));
    renderView(atSignOff(1));
    expect(screen.getByTestId('milestone-signoff-view').firstElementChild).toBe(banner());
    expect(banner()).toHaveTextContent('1 change needs a reason.');
  });

  it('"Show them" opens Scope changes, focuses its heading and turns on the filter', async () => {
    tagAc(AC(14));
    tagAc(AC(2));
    const user = userEvent.setup();
    renderView(atSignOff(2));
    expect(screen.queryByTestId('signoff-scope-summary')).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Show them' }));
    expect(screen.getByTestId('signoff-scope-summary')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Scope changes' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Needs a reason (2)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('signoff-scope-toggle')).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() =>
      expect(api.fetchMilestoneHistory).toHaveBeenCalledWith('ms-4', { page: 1, pageSize: 10, needsReason: true }),
    );
  });

  it('is gone when the page reads the milestone again with no change needing a reason', () => {
    tagAc(AC(14));
    const { rerender } = renderView(atSignOff(2));
    rerender(atSignOff(0));
    expect(banner()).toBeNull();
  });
});
