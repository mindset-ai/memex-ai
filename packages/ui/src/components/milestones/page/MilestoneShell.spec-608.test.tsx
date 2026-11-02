// spec-608 t-6 — the shell holds the viewed stage (dec-3).
//
//   ac-10  the stage bar switches the shell's viewed stage without any stage-move call;
//          opening Plan on a started milestone renders the Plan view's need, references
//          and ACs; aria-current stays on the current stage.
//   ac-8   (scope) the bar opens any reached stage, so a person can look back at Plan, or
//          at In progress, from a later stage, and it never moves the milestone.
//   ac-3   (scope) the need and references can be read at every stage.
//
// The Plan view is the real one; the other stage views are stubs that record their props.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneDone, milestoneSignOff } from '../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneStage } from '../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

const writes = vi.hoisted(() => ({
  startMilestone: vi.fn(),
  changeMilestoneStage: vi.fn(),
  updateMilestone: vi.fn(),
}));
vi.mock('../../../api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/milestones')>()),
  ...writes,
}));

vi.mock('../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
async function stub(name: string, testId: string) {
  const { createElement } = await import('react');
  return (props: unknown) => {
    seen.props[name] = props;
    return createElement('div', { 'data-testid': testId });
  };
}
vi.mock('./MilestoneHeader', () => ({ MilestoneHeader: () => <div data-testid="stub-header" /> }));
vi.mock('./progress/MilestoneProgressView', async () => ({
  MilestoneProgressView: await stub('progress', 'stub-progress-view'),
}));
vi.mock('./signoff/MilestoneSignOffView', async () => ({
  MilestoneSignOffView: await stub('signoff', 'stub-signoff-view'),
}));
vi.mock('./done/MilestoneDoneView', async () => ({ MilestoneDoneView: await stub('done', 'stub-done-view') }));

import { MilestoneShell } from './MilestoneShell';

const NEED_TEXT = 'Depot leads lose a morning each week hunting for lanterns.';
const AC_TEXT = 'Depot leads see every lantern in one place.';

function at(stage: MilestoneStage, overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  const signOff = milestoneSignOff();
  const done = milestoneDone();
  return milestoneDetail({
    stage,
    startedAt: stage === 'plan' ? null : '2026-10-10T09:00:00.000Z',
    signOff: stage === 'sign_off' ? signOff : null,
    done: stage === 'done' ? done : null,
    doneAt: stage === 'done' ? done.doneAt : null,
    sections: [
      {
        id: 'sec-1',
        seq: 1,
        position: 1,
        sectionType: 'problem',
        title: 'Problem',
        description: null,
        content: NEED_TEXT,
      },
    ],
    references: [{ kind: 'document', label: 'Depot interviews', url: 'https://example.com/interviews' }],
    acs: [
      {
        id: 'mac-1',
        seq: 1,
        handle: 'ac-1',
        statement: AC_TEXT,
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
        evidenceLines: [],
        exceptionText: null,
      },
    ],
    ...overrides,
  } as Partial<MilestoneDetail>);
}

function shell(milestone: MilestoneDetail, canWrite = true) {
  return (
    <MemoryRouter>
      <MilestoneShell milestone={milestone} canWrite={canWrite} onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>
  );
}

function tab(name: string): HTMLElement {
  return within(screen.getByTestId('milestone-stage-bar'))
    .getAllByRole('tab')
    .find((t) => within(t).getByTestId('milestone-stage-name').textContent === name)!;
}

function expectPlanContent() {
  const plan = screen.getByTestId('milestone-plan-view');
  expect(within(plan).getByTestId('milestone-need')).toHaveTextContent(NEED_TEXT);
  expect(within(plan).getByTestId('milestone-references')).toHaveTextContent('Depot interviews');
  expect(within(plan).getByTestId('milestone-acs')).toHaveTextContent(AC_TEXT);
}

beforeEach(() => {
  seen.props = {};
  for (const fn of Object.values(writes)) fn.mockReset();
});

describe('spec-608 — the shell shows the viewed stage (ac-10, ac-8, ac-3)', () => {
  it.each([
    ['in_progress', 'stub-progress-view', 'In progress'],
    ['sign_off', 'stub-signoff-view', 'Sign off'],
    ['done', 'stub-done-view', 'Done'],
  ] as const)(
    'a %s milestone opens on its own view; Plan opens the need, references and ACs, and back',
    async (stage, ownView, ownLabel) => {
      tagAc(AC(10));
      tagAc(AC(8));
      tagAc(AC(3));
      const user = userEvent.setup();
      render(shell(at(stage)));
      expect(screen.getByTestId(ownView)).toBeInTheDocument();
      expect(screen.queryByTestId('milestone-plan-view')).toBeNull();

      await user.click(tab('Plan'));
      expectPlanContent();
      expect(screen.queryByTestId(ownView)).toBeNull();
      // Start belongs to Plan as the milestone's stage, never to a look back at it.
      expect(screen.queryByTestId('milestone-start-box')).toBeNull();
      // The current stage keeps aria-current; Plan is the viewed one.
      expect(tab(ownLabel)).toHaveAttribute('aria-current', 'step');
      expect(tab('Plan')).not.toHaveAttribute('aria-current');
      expect(tab('Plan')).toHaveAttribute('aria-selected', 'true');
      expect(within(tab('Plan')).getByText('Viewing')).toBeInTheDocument();

      await user.click(tab(ownLabel));
      expect(screen.getByTestId(ownView)).toBeInTheDocument();
      for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
    },
  );

  it.each(['sign_off', 'done'] as const)('a %s milestone opens In progress', async (stage) => {
    tagAc(AC(10));
    tagAc(AC(8));
    const user = userEvent.setup();
    const milestone = at(stage);
    render(shell(milestone, false));
    await user.click(tab('In progress'));
    expect(screen.getByTestId('stub-progress-view')).toBeInTheDocument();
    // One edit gate: the same canWrite reaches whichever view is shown.
    expect(seen.props.progress).toMatchObject({ milestone, canWrite: false });
    expect(tab('In progress')).not.toHaveAttribute('aria-current');
    for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
  });

  it('a Plan milestone offers the coding-agent box to a writer only', () => {
    tagAc(AC(10));
    const { rerender } = render(shell(at('plan'), true));
    expect(screen.getByTestId('milestone-agent-handoff')).toBeInTheDocument();
    rerender(shell(at('plan'), false));
    expect(screen.getByTestId('milestone-plan-view')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-agent-handoff')).toBeNull();
  });

  it.each(['in_progress', 'sign_off', 'done'] as const)(
    'Plan viewed on a %s milestone offers no coding-agent prompt, even to a writer (spec-598)',
    async (stage) => {
      tagAc(AC(10));
      const user = userEvent.setup();
      render(shell(at(stage), true));
      await user.click(tab('Plan'));
      expectPlanContent();
      expect(screen.queryByTestId('milestone-agent-handoff')).toBeNull();
    },
  );

  it('a Plan milestone still shows the Start box in its Plan view', () => {
    tagAc(AC(10));
    render(shell(at('plan')));
    expectPlanContent();
    expect(screen.getByTestId('milestone-start-box')).toBeInTheDocument();
  });

  it('later stages cannot be opened', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    render(shell(at('in_progress')));
    expect(tab('Sign off')).toBeDisabled();
    await user.click(tab('Sign off'));
    expect(screen.getByTestId('stub-progress-view')).toBeInTheDocument();
  });

  it('the viewed stage resets to the current one when the milestone moves', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    const { rerender } = render(shell(at('in_progress')));
    await user.click(tab('Plan'));
    expect(screen.getByTestId('milestone-plan-view')).toBeInTheDocument();
    // A reload at the same stage keeps the view; a stage change resets it.
    rerender(shell(at('in_progress')));
    expect(screen.getByTestId('milestone-plan-view')).toBeInTheDocument();
    rerender(shell(at('sign_off')));
    expect(screen.getByTestId('stub-signoff-view')).toBeInTheDocument();
    expect(tab('Sign off')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('Viewing')).toBeNull();
  });

  it('a choice made before a stage change does not come back when the stage returns (A, B, A)', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    const { rerender } = render(shell(at('sign_off')));
    await user.click(tab('Plan'));
    expect(screen.getByTestId('milestone-plan-view')).toBeInTheDocument();
    rerender(shell(at('in_progress')));
    expect(screen.getByTestId('stub-progress-view')).toBeInTheDocument();
    rerender(shell(at('sign_off')));
    expect(screen.getByTestId('stub-signoff-view')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-plan-view')).toBeNull();
    expect(tab('Sign off')).toHaveAttribute('aria-selected', 'true');
  });

  it('a Done milestone opens Sign off as a pointer to its record: no sign-off acts, no load error', async () => {
    tagAc(AC(10));
    tagAc(AC(8));
    const user = userEvent.setup();
    render(shell(at('done')));
    await user.click(tab('Sign off'));
    expect(screen.queryByTestId('stub-signoff-view')).toBeNull();
    expect(screen.queryByTestId('milestone-stage-view-missing')).toBeNull();
    const note = screen.getByTestId('milestone-signoff-after-done');
    expect(note).not.toHaveAttribute('role');
    await user.click(within(note).getByRole('button', { name: 'Open Done' }));
    expect(screen.getByTestId('stub-done-view')).toBeInTheDocument();
    // Focus lands on the Done tab, not on the page.
    expect(tab('Done')).toHaveFocus();
    for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
  });

  it('a Done milestone shows the note for Sign off even if a Sign off view came with the read', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    render(shell(at('done', { signOff: milestoneSignOff() })));
    await user.click(tab('Sign off'));
    expect(screen.getByTestId('milestone-signoff-after-done')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-signoff-view')).toBeNull();
  });

  it('the viewed stage is a tab panel labelled by its tab', async () => {
    tagAc(AC(10));
    const user = userEvent.setup();
    render(shell(at('done')));
    await user.click(tab('Plan'));
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', tab('Plan').id);
    expect(panel).toHaveAttribute('id', 'milestone-stage-panel');
    expect(panel).toHaveAttribute('tabindex', '0');
    expect(tab('Plan')).toHaveAttribute('aria-controls', panel.id);
    expect(within(panel).getByTestId('milestone-plan-view')).toBeInTheDocument();
  });
});
