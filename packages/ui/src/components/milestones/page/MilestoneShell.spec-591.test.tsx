// spec-591 t-10 — the milestone page's shell, four stages wide (s-3 § Page structure): the
// header, the stage bar with the "How milestones work" button beside it, then one view
// per stage.
//
//   ac-29  view routing per stage: Plan → the Plan view, In progress → the In progress
//          view, Sign off → the Sign off view (fed `milestone.signOff`), Done → the Done
//          view (fed `milestone.done`). The two new views are the seams t-11 and t-13
//          fill by replacing one file each; here they are stubbed to assert the seam.
//   ac-11  a first visit to a milestone page, at any stage, opens no dialog and touches
//          no browser storage; the guide button sits beside the stage bar and opens the
//          guide on the milestone's current stage.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneDoneView, MilestoneSignOffView, MilestoneStage } from '../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

// Each stage view is a stub that records the props the shell hands it.
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
async function stub(name: string, testId: string) {
  const { createElement } = await import('react');
  return (props: unknown) => {
    seen.props[name] = props;
    return createElement('div', { 'data-testid': testId });
  };
}
vi.mock('./MilestoneHeader', () => ({ MilestoneHeader: () => <div data-testid="stub-header" /> }));
vi.mock('./plan/MilestonePlanView', async () => ({ MilestonePlanView: await stub('plan', 'stub-plan-view') }));
vi.mock('./progress/MilestoneProgressView', async () => ({
  MilestoneProgressView: await stub('progress', 'stub-progress-view'),
}));
vi.mock('./signoff/MilestoneSignOffView', async () => ({
  MilestoneSignOffView: await stub('signoff', 'stub-signoff-view'),
}));
vi.mock('./done/MilestoneDoneView', async () => ({ MilestoneDoneView: await stub('done', 'stub-done-view') }));

import { MilestoneShell } from './MilestoneShell';

const SIGN_OFF: MilestoneSignOffView = {
  leftovers: [],
  outOfScope: [],
  issues: [],
  nothingLeftText: 'All Specs are Done.',
  markDone: { ready: true, specsNotDone: 0, acsNotAccepted: 0, openIssues: 0, blockers: [] },
  callout: { title: 'Ready.', body: 'Every Spec is Done and every milestone AC is accepted.', advisory: null },
};

const DONE = {
  doneAt: '2026-10-24T09:00:00.000Z',
  headline: 'Spring launch delivered 24 Oct 2026, 6 days before target',
  subline: 'Original plan 2 · added 0 · delivered 2 · 0 won’t do · 0 moved',
} as unknown as MilestoneDoneView;

function at(stage: MilestoneStage): MilestoneDetail {
  const started = stage === 'plan' ? null : '2026-10-10T09:00:00.000Z';
  return milestoneDetail({
    stage,
    startedAt: started,
    signOff: stage === 'sign_off' ? SIGN_OFF : null,
    done: stage === 'done' ? DONE : null,
    doneAt: stage === 'done' ? DONE.doneAt : null,
  });
}

function renderShell(milestone: MilestoneDetail, canWrite = true) {
  const onChanged = vi.fn();
  const hold = vi.fn(() => () => undefined);
  render(
    <MemoryRouter>
      <MilestoneShell milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={hold} />
    </MemoryRouter>,
  );
  return { onChanged, hold };
}

const VIEWS = ['stub-plan-view', 'stub-progress-view', 'stub-signoff-view', 'stub-done-view'];

function expectOnly(testId: string) {
  for (const id of VIEWS) {
    if (id === testId) expect(screen.getByTestId(id)).toBeInTheDocument();
    else expect(screen.queryByTestId(id)).toBeNull();
  }
}

beforeEach(() => {
  seen.props = {};
});

describe('spec-591 — one view per stage (ac-29)', () => {
  it('Plan → the Plan view', () => {
    tagAc(AC(29));
    renderShell(at('plan'));
    expectOnly('stub-plan-view');
  });

  it('In progress → the In progress view, with hold', () => {
    tagAc(AC(29));
    const { hold, onChanged } = renderShell(at('in_progress'));
    expectOnly('stub-progress-view');
    expect(seen.props.progress).toMatchObject({ canWrite: true, onChanged, hold });
  });

  it('Sign off → the Sign off view, fed milestone.signOff', () => {
    tagAc(AC(29));
    const milestone = at('sign_off');
    const { hold, onChanged } = renderShell(milestone, false);
    expectOnly('stub-signoff-view');
    expect(seen.props.signoff).toMatchObject({ milestone, signOff: SIGN_OFF, canWrite: false, onChanged, hold });
  });

  it('Done → the Done view, fed milestone.done', () => {
    tagAc(AC(29));
    const milestone = at('done');
    const { onChanged } = renderShell(milestone);
    expectOnly('stub-done-view');
    expect(seen.props.done).toMatchObject({ milestone, done: DONE, canWrite: true, onChanged });
  });

  it.each(['sign_off', 'done'] as const)(
    'a %s milestone whose stage view did not come back says so, with Try again, and renders no other view',
    async (stage) => {
      tagAc(AC(29));
      const user = userEvent.setup();
      const { onChanged } = renderShell(milestoneDetail({ stage, startedAt: '2026-10-10T09:00:00.000Z' }));
      expectOnly('none');
      const note = screen.getByTestId('milestone-stage-view-missing');
      await user.click(within(note).getByRole('button', { name: 'Try again' }));
      expect(onChanged).toHaveBeenCalledTimes(1);
    },
  );
});

describe('spec-591 — the guide beside the stage bar opens only on click (ac-11)', () => {
  let storageSpies: Array<ReturnType<typeof vi.spyOn>> = [];
  beforeEach(() => {
    storageSpies = (['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const).map((m) =>
      vi.spyOn(Storage.prototype, m),
    );
  });
  afterEach(() => {
    for (const spy of storageSpies) spy.mockRestore();
  });

  it.each(['plan', 'in_progress', 'sign_off', 'done'] as const)(
    'a first visit to a %s milestone opens no dialog and touches no storage',
    (stage) => {
      tagAc(AC(11));
      renderShell(at(stage));
      expect(screen.queryByRole('dialog')).toBeNull();
      for (const spy of storageSpies) expect(spy).not.toHaveBeenCalled();
    },
  );

  it('the button sits beside the stage bar and opens the guide on the current stage', async () => {
    tagAc(AC(11));
    const user = userEvent.setup();
    renderShell(at('done'));
    const row = screen.getByTestId('milestone-stage-row');
    expect(within(row).getByTestId('milestone-stage-bar')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'How milestones work' }));
    const dialog = screen.getByRole('dialog', { name: 'How milestones work' });
    expect(within(dialog).getByRole('tab', { selected: true })).toHaveTextContent('Done');
    for (const spy of storageSpies) expect(spy).not.toHaveBeenCalled();
  });
});
