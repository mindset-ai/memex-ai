// spec-591 t-10 — four stages, everywhere (Design & UX § Stages, everywhere): the milestone
// page's stage bar and the Milestones list's pips both read the one stage list from
// @memex/shared, so Sign off and Done appear in both from one place. In Sign off and in
// Done the current segment carries "Current stage" (aria-current="step"), and the pips
// fill up to it. Every spec-590 data-testid is kept. (spec-608 t-6: the stages are tabs
// now, and the line reads "Current stage".)
//
//   ac-29  a milestone can be in Sign off and in Done (and move between them and back to
//          In progress): the bar and the pips show those stages as the current one.

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneListItem, MilestoneStage } from '../../../api/milestones';
import { MilestoneRow } from '../list/MilestoneRow';
import { MilestoneStageBar } from './MilestoneStageBar';

const AC29 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-29';

const NO_SPECS = { draft: 0, specify: 0, build: 0, verify: 0, done: 0, total: 0 };

function item(stage: MilestoneStage): MilestoneListItem {
  return {
    id: 'id-4',
    handle: 'ms-4',
    title: 'Northwind launch',
    position: 1,
    rankKey: 'a4',
    stage,
    targetDate: null,
    targetLabel: 'No date',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: { userId: 'u-o', name: 'Mira Holt', avatarLabel: null, avatarColor: null },
    assignees: [],
    tag: { id: 'tag-4', scope: 'milestone', value: 'northwind' },
    specCounts: NO_SPECS,
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    statusText: 'No Specs yet',
    doneAt: null,
    done: null,
  };
}

const LABELS = ['Plan', 'In progress', 'Sign off', 'Done'];

describe('spec-591 — the four stages in the stage bar and the pips (ac-29)', () => {
  it.each([
    ['sign_off', 'Sign off'],
    ['done', 'Done'],
  ] as const)('the stage bar has four stages and marks %s as the current one', (stage, label) => {
    tagAc(AC29);
    render(<MilestoneStageBar stage={stage} viewed={stage} onView={() => undefined} />);
    const bar = screen.getByTestId('milestone-stage-bar');
    const steps = within(bar).getAllByRole('tab');
    expect(steps.map((s) => within(s).getByTestId('milestone-stage-name').textContent)).toEqual(LABELS);
    const current = steps.filter((s) => s.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(within(current[0]).getByTestId('milestone-stage-name')).toHaveTextContent(label);
    expect(within(current[0]).getByText('Current stage')).toBeInTheDocument();
  });

  it.each([
    ['plan', 'Plan', 1],
    ['in_progress', 'In progress', 2],
    ['sign_off', 'Sign off', 3],
    ['done', 'Done', 4],
  ] as const)('a list row in %s shows four pips, %s, filled up to it', (stage, label, filled) => {
    tagAc(AC29);
    render(
      <MemoryRouter>
        <ol>
          <MilestoneRow item={item(stage)} drag={null} menu={null} />
        </ol>
      </MemoryRouter>,
    );
    const pips = screen.getAllByTestId('milestone-stage-pip');
    expect(pips).toHaveLength(4);
    expect(pips.map((p) => p.getAttribute('data-filled'))).toEqual(
      LABELS.map((_, i) => (i < filled ? 'true' : 'false')),
    );
    expect(screen.getByTestId('milestone-row-stage')).toHaveTextContent(label);
  });
});
