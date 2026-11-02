// spec-608 t-8 (dec-4) through the real shell: on a started milestone the need is edited
// from the Plan view, opened through the stage bar (t-6, dec-3), not only when the
// milestone sits in Plan.
//
//   ac-6   at In progress and Sign off, Plan opened from the stage bar offers "Edit <title>"
//          on each need section, and the edit opens in place.
//   ac-11  at Done the same view offers no Edit.
//
// Harness as MilestoneShell.spec-608: the Plan view is the real one, the other stage views
// are stubs.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneDone, milestoneSignOff } from '../../../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneStage } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

vi.mock('../../../../../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => undefined }));
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../../../../ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));
vi.mock('../../MilestoneHeader', () => ({ MilestoneHeader: () => <div data-testid="stub-header" /> }));
vi.mock('../../progress/MilestoneProgressView', () => ({
  MilestoneProgressView: () => <div data-testid="stub-progress-view" />,
}));
vi.mock('../../signoff/MilestoneSignOffView', () => ({
  MilestoneSignOffView: () => <div data-testid="stub-signoff-view" />,
}));
vi.mock('../../done/MilestoneDoneView', () => ({ MilestoneDoneView: () => <div data-testid="stub-done-view" /> }));

import { MilestoneShell } from '../../MilestoneShell';

function at(stage: MilestoneStage): MilestoneDetail {
  const done = milestoneDone();
  return milestoneDetail({
    stage,
    startedAt: '2026-10-10T09:00:00.000Z',
    signOff: stage === 'sign_off' ? milestoneSignOff() : null,
    done: stage === 'done' ? done : null,
    doneAt: stage === 'done' ? done.doneAt : null,
    sections: [
      { id: 'sec-1', seq: 1, position: 1, sectionType: 'problem', title: 'Problem space', description: null, content: 'Depot leads lose a morning each week.' },
      { id: 'sec-2', seq: 2, position: 2, sectionType: 'who', title: 'Who it’s for', description: null, content: 'Depot leads.' },
    ],
  } as Partial<MilestoneDetail>);
}

function openPlan(stage: MilestoneStage) {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <MilestoneShell milestone={at(stage)} canWrite onChanged={vi.fn()} hold={() => () => undefined} />
    </MemoryRouter>,
  );
  const plan = within(screen.getByTestId('milestone-stage-bar'))
    .getAllByRole('tab')
    .find((t) => within(t).getByTestId('milestone-stage-name').textContent === 'Plan')!;
  return { user, plan };
}

const editButtons = () =>
  within(screen.getByTestId('milestone-need')).queryAllByRole('button', { name: /^Edit / });

describe('the need is editable from Plan, opened through the stage bar (dec-3, dec-4)', () => {
  it.each(['in_progress', 'sign_off'] as const)('a %s milestone: Edit on each section, opening in place (ac-6)', async (stage) => {
    tagAc(AC(6));
    const { user, plan } = openPlan(stage);
    expect(screen.queryByTestId('milestone-plan-view')).toBeNull();
    await user.click(plan);

    expect(editButtons().map((b) => b.getAttribute('aria-label'))).toEqual(['Edit Problem space', 'Edit Who it’s for']);
    await user.click(screen.getByRole('button', { name: 'Edit Who it’s for' }));
    const form = screen.getByRole('form', { name: 'Edit Who it’s for' });
    expect(within(form).getByRole('textbox', { name: 'Who it’s for' })).toHaveValue('Depot leads.');
  });

  it('a Done milestone: the need reads, with no Edit (ac-11)', async () => {
    tagAc(AC(11));
    const { user, plan } = openPlan('done');
    await user.click(plan);
    expect(screen.getByTestId('milestone-need')).toHaveTextContent('Depot leads lose a morning each week.');
    expect(editButtons()).toHaveLength(0);
  });
});
