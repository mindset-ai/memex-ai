// spec-592 t-7 — the burn-up on the In progress view (Design & UX § Burn-up).
//
//   ac-1   the In progress view shows the burn-up, below the fact tiles and above Order of
//          work, read from the milestone's own burn-up route.
//   ac-15  (UI half) the view fetches the burn-up through fetchMilestoneBurnup only when
//          the chart is shown, and again whenever the page reads the milestone afresh (the
//          milestone's bus events, as the rest of the page).
// Untagged: loading and failure states, Try again, a failed refetch keeping the chart.
// The other stages and the Milestones list never read it: MilestoneBurnup.reads.spec-592.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ComponentProps } from 'react';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneBurnup, MilestoneDetail } from '../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

vi.mock('../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));
vi.mock('@nivo/line', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nivo/line')>();
  return {
    ...actual,
    ResponsiveLine: (props: ComponentProps<typeof actual.ResponsiveLine>) => (
      <actual.Line {...props} width={720} height={280} animate={false} />
    ),
  };
});

const api = vi.hoisted(() => ({ fetchMilestoneBurnup: vi.fn(), orderMilestoneSpecs: vi.fn() }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ApiError } from '../../../../api/errors';
import { MilestoneProgressView } from './MilestoneProgressView';

function burnup(current: { inScope: number; reachedVerify: number; done: number }): MilestoneBurnup {
  return {
    handle: 'ms-4',
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    doneAt: null,
    until: '2026-10-12T12:00:00.000Z',
    range: { start: '2026-10-10', end: '2026-10-30', today: '2026-10-12' },
    originalPlan: { date: '2026-10-10', specCount: 2, targetDate: '2026-10-30' },
    target: { date: '2026-10-30', daysToTarget: 18 },
    points: [
      { date: '2026-10-10', inScope: 2, reachedVerify: 0, done: 0 },
      { date: '2026-10-11', inScope: 2, reachedVerify: 1, done: 0 },
      { date: '2026-10-12', ...current },
    ],
    current,
    empty: false,
    drops: [],
    pauses: [],
  };
}

function inProgress(overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    specs: [memberSpec(11, 'build'), memberSpec(12, 'verify')],
    ...overrides,
  });
}

function renderView(milestone: MilestoneDetail) {
  const view = (m: MilestoneDetail) => (
    <MemoryRouter>
      <MilestoneProgressView milestone={m} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>
  );
  const utils = render(view(milestone));
  return { ...utils, rerenderWith: (m: MilestoneDetail) => utils.rerender(view(m)) };
}

const panel = () => screen.getByTestId('milestone-burnup');

beforeEach(() => {
  api.fetchMilestoneBurnup.mockReset();
  api.orderMilestoneSpecs.mockReset();
});

describe('the burn-up on the In progress view', () => {
  it('reads the burn-up from its own route and shows it below the facts, above Order of work (ac-1, ac-15)', async () => {
    tagAc(AC(1));
    tagAc(AC(15));
    api.fetchMilestoneBurnup.mockResolvedValue(burnup({ inScope: 2, reachedVerify: 1, done: 1 }));
    renderView(inProgress());

    expect(within(panel()).getByRole('heading', { name: 'Burn-up' })).toBeInTheDocument();
    const chart = await within(panel()).findByRole('figure', {
      name: '2 Specs in scope, 1 reached Verify, 1 Done, target 30 Oct',
    });
    expect(chart).toBeInTheDocument();
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(1);
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledWith('ms-4');

    const lastFact = screen.getAllByTestId('milestone-fact-value').at(-1) as HTMLElement;
    const order = screen.getByTestId('milestone-order-of-work');
    expect(lastFact.compareDocumentPosition(panel()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel().compareDocumentPosition(order) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads it again when the page reads the milestone afresh, keeping the chart meanwhile (ac-15)', async () => {
    tagAc(AC(15));
    api.fetchMilestoneBurnup.mockResolvedValueOnce(burnup({ inScope: 2, reachedVerify: 1, done: 0 }));
    const { rerenderWith } = renderView(inProgress());
    await within(panel()).findByRole('figure', { name: '2 Specs in scope, 1 reached Verify, 0 Done, target 30 Oct' });

    let resolve: (b: MilestoneBurnup) => void = () => undefined;
    api.fetchMilestoneBurnup.mockReturnValueOnce(new Promise<MilestoneBurnup>((r) => (resolve = r)));
    // A member Spec moved to Verify: the page's refetch hands the view a new milestone.
    rerenderWith(inProgress({ specs: [memberSpec(11, 'verify'), memberSpec(12, 'verify')] }));
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(2);
    expect(within(panel()).getByRole('figure')).toBeInTheDocument();

    await act(async () => resolve(burnup({ inScope: 2, reachedVerify: 2, done: 0 })));
    expect(within(panel()).getByRole('figure')).toHaveAttribute(
      'aria-label',
      '2 Specs in scope, 2 reached Verify, 0 Done, target 30 Oct',
    );
  });

  it('does not read it again for the same milestone read', async () => {
    tagAc(AC(15));
    api.fetchMilestoneBurnup.mockResolvedValue(burnup({ inScope: 2, reachedVerify: 1, done: 0 }));
    const milestone = inProgress();
    const { rerenderWith } = renderView(milestone);
    await within(panel()).findByRole('figure');
    rerenderWith(milestone);
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(1);
  });

  it('shows a loading line, then the chart', async () => {
    let resolve: (b: MilestoneBurnup) => void = () => undefined;
    api.fetchMilestoneBurnup.mockReturnValue(new Promise<MilestoneBurnup>((r) => (resolve = r)));
    renderView(inProgress());
    expect(within(panel()).getByTestId('milestone-burnup-loading')).toHaveTextContent('Loading the burn-up');
    await act(async () => resolve(burnup({ inScope: 2, reachedVerify: 1, done: 0 })));
    expect(within(panel()).queryByTestId('milestone-burnup-loading')).toBeNull();
    expect(within(panel()).getByRole('figure')).toBeInTheDocument();
  });

  it('says when it could not load, with Try again', async () => {
    const user = userEvent.setup();
    api.fetchMilestoneBurnup.mockRejectedValueOnce(new ApiError(500, 'Database unavailable'));
    renderView(inProgress());
    const error = await within(panel()).findByTestId('milestone-burnup-error');
    expect(error).toHaveTextContent("Couldn't load the burn-up.");
    expect(error).toHaveTextContent('Database unavailable');

    api.fetchMilestoneBurnup.mockResolvedValueOnce(burnup({ inScope: 2, reachedVerify: 1, done: 0 }));
    await user.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(await within(panel()).findByRole('figure')).toBeInTheDocument();
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(2);
  });

  it('keeps the chart when a later read fails', async () => {
    api.fetchMilestoneBurnup.mockResolvedValueOnce(burnup({ inScope: 2, reachedVerify: 1, done: 0 }));
    const { rerenderWith } = renderView(inProgress());
    await within(panel()).findByRole('figure');
    api.fetchMilestoneBurnup.mockRejectedValueOnce(new ApiError(503, 'Unavailable'));
    rerenderWith(inProgress());
    await waitFor(() => expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    expect(within(panel()).getByRole('figure')).toBeInTheDocument();
    expect(within(panel()).queryByTestId('milestone-burnup-error')).toBeNull();
  });

  it('shows the empty state when no Spec was in scope on any day (ac-30)', async () => {
    tagAc(AC(30));
    api.fetchMilestoneBurnup.mockResolvedValue({
      ...burnup({ inScope: 0, reachedVerify: 0, done: 0 }),
      points: [{ date: '2026-10-10', inScope: 0, reachedVerify: 0, done: 0 }],
      empty: true,
    });
    renderView(inProgress());
    expect(await within(panel()).findByTestId('milestone-burnup-empty')).toHaveTextContent(
      'No Specs in scope. The burn-up fills in as Specs join this milestone and move to Verify and Done.',
    );
    expect(within(panel()).queryByRole('figure')).toBeNull();
  });
});
