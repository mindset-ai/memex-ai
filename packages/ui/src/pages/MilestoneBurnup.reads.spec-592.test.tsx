// spec-592 t-7 — who reads the burn-up route (ac-15, UI half; Design & UX § Burn-up).
//
//   ac-15  the page fetches the burn-up only where the chart is shown — the In progress
//          view — and the Plan, Sign off and Done views and the Milestones list never
//          read it.
//
// The real stage views render inside the real shell (only the network is stubbed), so a
// view that grew a burn-up read would fail here, not slip past a stub.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDetail, MilestoneListItem, MilestoneStage } from '../api/milestones';
import { memberSpec, milestoneDetail, milestoneDone, milestoneSignOff, person } from '../test/milestoneFixtures';

const AC15 = 'mindset-prod/memex-building-itself/specs/spec-592/acs/ac-15';

const api = vi.hoisted(() => ({
  fetchMilestoneBurnup: vi.fn(),
  fetchMilestoneList: vi.fn(),
  fetchMarkDoneCheck: vi.fn(),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
  searchSpecsForMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    user: { id: 'u-ada', name: 'Ada Quill', email: 'ada@example.test' },
    session: { memberships: [] },
  }),
}));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('../components/milestones/MilestonesSwitch', () => ({
  useMilestonesSwitch: () => ({ status: 'ready', enabled: true, tagGroup: 'milestone', update: () => {} }),
}));
vi.mock('../components/milestones/useMemexAdmin', () => ({
  useMemexAdmin: () => ({ isOrgAdmin: false, settingsHref: null }),
}));
vi.mock('../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));
vi.mock('../api/docs', () => ({ fetchMemexTags: vi.fn().mockResolvedValue([]) }));

import { MilestoneShell } from '../components/milestones/page/MilestoneShell';
import { Milestones } from './Milestones';

const SIGN_OFF = milestoneSignOff();
const DONE = milestoneDone();

function at(stage: MilestoneStage): MilestoneDetail {
  return milestoneDetail({
    stage,
    startedAt: stage === 'plan' ? null : '2026-10-10T09:00:00.000Z',
    specs: [memberSpec(11, stage === 'done' ? 'done' : 'build')],
    signOff: stage === 'sign_off' ? SIGN_OFF : null,
    done: stage === 'done' ? DONE : null,
    doneAt: stage === 'done' ? DONE.doneAt : null,
  });
}

function renderShell(milestone: MilestoneDetail) {
  return render(
    <MemoryRouter>
      <MilestoneShell milestone={milestone} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>,
  );
}

function listItem(n: number, stage: MilestoneListItem['stage']): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Milestone ${n}`,
    position: n,
    rankKey: `a${n}`,
    stage,
    targetDate: '2026-10-30',
    targetLabel: 'Due 30 Oct',
    startedAt: stage === 'plan' ? null : '2026-10-10T09:00:00.000Z',
    owner: person(`u-${n}`, `Owner ${n}`),
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 1, verify: 1, done: 1, total: 3 },
    specsDone: { done: 1, total: 3, doneEarlier: 0 },
    statusText: '9 days to target',
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.fetchMilestoneBurnup.mockReturnValue(new Promise(() => undefined));
  api.fetchMarkDoneCheck.mockReturnValue(new Promise(() => undefined));
  api.searchSpecsForMilestone.mockResolvedValue([]);
});

describe('the burn-up is read only by the In progress view (ac-15)', () => {
  it('In progress reads it, once, for its milestone', () => {
    tagAc(AC15);
    renderShell(at('in_progress'));
    expect(screen.getByTestId('milestone-burnup')).toBeInTheDocument();
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(1);
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledWith('ms-4');
  });

  for (const stage of ['plan', 'sign_off', 'done'] as const) {
    it(`${stage} shows no burn-up and never reads it`, async () => {
      tagAc(AC15);
      renderShell(at(stage));
      await screen.findByTestId('milestone-header');
      expect(screen.queryByTestId('milestone-burnup')).toBeNull();
      expect(api.fetchMilestoneBurnup).not.toHaveBeenCalled();
    });
  }

  it('the Milestones list never reads it, In progress rows included', async () => {
    tagAc(AC15);
    api.fetchMilestoneList.mockResolvedValue({
      stage: null,
      items: [listItem(1, 'in_progress'), listItem(2, 'sign_off'), listItem(3, 'plan')],
      doneCount: 0,
    });
    render(
      <MemoryRouter initialEntries={['/milestones']}>
        <Routes>
          <Route path="/milestones" element={<Milestones />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByTestId('milestone-row')).toHaveLength(3));
    expect(api.fetchMilestoneBurnup).not.toHaveBeenCalled();
    expect(screen.queryByTestId('milestone-burnup')).toBeNull();
  });
});
