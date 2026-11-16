// spec-591 t-15 — the Sign off view's two t-15 duties:
//   - its Milestone acceptance rows are t-12's sign-off rows (stage="sign_off", the
//     milestone's Specs, the signed-in person): Review and accept per AC and for all, and
//     the evidence actions (ac-4, ac-30);
//   - std-35: each committed settle is tracked as milestone.leftover_settled {kind}, on
//     success only, with the kind and nothing else. (No spec-591 AC names the adoption
//     events, so those tests carry no AC tag.)

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneSignOff } from '../../../../test/milestoneFixtures';
import type { MilestoneAcView, MilestoneDetail } from '../../../../api/milestones';
import { leftover, signOffIssue } from '../../../../test/signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  settleLeftoverSpec: vi.fn(),
  settleMilestoneIssue: vi.fn(),
}));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-pat', name: 'Pat Example' } }) }));
const { trackSpy } = vi.hoisted(() => ({ trackSpy: vi.fn() }));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: trackSpy }) }));

import { ApiError } from '../../../../api/errors';
import { MilestoneSignOffView } from './MilestoneSignOffView';

function mac(seq: number): MilestoneAcView {
  return {
    id: `mac-${seq}`,
    seq,
    handle: `ac-${seq}`,
    statement: `Statement ${seq}`,
    status: 'active',
    acceptedBy: null,
    acceptedAt: null,
    note: null,
    exception: null,
    acceptance: 'open',
    acceptanceLabel: 'Open',
    coveringSpecs: [],
    evidence: [],
    evidenceHidden: 0,
    evidenceLines: ['No evidence yet. The owner accepts it.'],
    exceptionText: null,
  };
}

function renderView(overrides: Partial<MilestoneDetail> = {}) {
  const signOff = milestoneSignOff({
    leftovers: [leftover(12, 'build')],
    issues: [signOffIssue(2, 'spec-11', 'build', { title: 'Retry banner flickers' })],
    nothingLeftText: null,
    markDone: { ready: false, specsNotDone: 1, acsNotAccepted: 2, openIssues: 1, blockers: ['1 Spec is not Done'] },
  });
  const milestone = milestoneDetail({ stage: 'sign_off', signOff, acs: [mac(1), mac(2)], ...overrides });
  render(
    <MemoryRouter>
      <MilestoneSignOffView milestone={milestone} signOff={signOff} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>,
  );
}

const settleCalls = () => trackSpy.mock.calls.filter(([name]) => name === 'milestone.leftover_settled');

beforeEach(() => {
  trackSpy.mockReset();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.fetchMilestoneList.mockResolvedValue({ stage: null, items: [], doneCount: 0 });
});

describe('spec-591 — Sign off shows the acceptance rows', () => {
  it('offers each AC its actions menu, Review and accept for all, and the evidence actions (ac-4, ac-30)', () => {
    tagAc(AC(4));
    tagAc(AC(30));
    renderView();
    // spec-608 t-1: each AC's Accept is on its row's ⋯ menu.
    expect(screen.getByRole('button', { name: 'Actions for ac-1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for ac-2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review and accept 2 ACs' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Covered by · Edit \(ac-\d+\)$/ })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /^\+ Add evidence: a note, links welcome \(ac-\d+\)$/ })).toHaveLength(2);
    expect(screen.getAllByTestId('milestone-ac-evidence-line')[0]).toHaveTextContent('No evidence yet. The owner accepts it.');
  });
});

describe('spec-591 — milestone.leftover_settled (std-35)', () => {
  it("tracks a committed won't do as kind wont_do, and nothing else", async () => {
    api.settleLeftoverSpec.mockResolvedValue({
      outcome: 'wont_do',
      milestone: 'ms-4',
      spec: { handle: 'spec-12', title: 'Spec title' },
      movedTo: null,
    });
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole('button', { name: "Won't do: spec-12" }));
    const dialog = screen.getByRole('dialog', { name: "Won't do: spec-12" });
    await user.type(within(dialog).getByLabelText('Reason'), 'Not needed for launch');
    await user.click(within(dialog).getByRole('button', { name: "Mark won't do" }));
    expect(settleCalls()).toEqual([['milestone.leftover_settled', { kind: 'wont_do' }]]);
  });

  it("tracks a committed won't fix as kind wont_fix", async () => {
    api.settleMilestoneIssue.mockResolvedValue({
      outcome: 'wont_fix',
      milestone: 'ms-4',
      issue: 'issue-2',
      onSpec: { handle: 'spec-11', phase: 'build', paused: false },
      task: null,
      ac: null,
      spec: null,
      reopened: false,
      notes: [],
    });
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole('button', { name: "Won't fix: issue-2" }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Cosmetic only');
    await user.click(within(dialog).getByRole('button', { name: "Won't fix" }));
    expect(settleCalls()).toEqual([['milestone.leftover_settled', { kind: 'wont_fix' }]]);
  });

  it('tracks nothing when the server refuses, or the dialog refuses before sending', async () => {
    api.settleLeftoverSpec.mockRejectedValue(new ApiError(400, "spec-12 is Done, so it isn't a leftover of ms-4."));
    const user = userEvent.setup();
    renderView();
    await user.click(screen.getByRole('button', { name: "Won't do: spec-12" }));
    const dialog = screen.getByRole('dialog', { name: "Won't do: spec-12" });
    await user.click(within(dialog).getByRole('button', { name: "Mark won't do" }));
    await user.type(within(dialog).getByLabelText('Reason'), 'Because');
    await user.click(within(dialog).getByRole('button', { name: "Mark won't do" }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("spec-12 is Done, so it isn't a leftover of ms-4.");
    expect(trackSpy).not.toHaveBeenCalled();
  });
});
