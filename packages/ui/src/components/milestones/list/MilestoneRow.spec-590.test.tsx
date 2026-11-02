// spec-590 t-28 — the Milestones list row, aligned with the prototype (Will's visual
// review, 2026-10-22; Design & UX § Milestones page):
//   item 4  the title on its own line; below it `ms-N · owner [avatar] · [avatars]`, or
//           "no assignees", as visible words so owner and assignees can be told apart;
//   item 5  one stage pip per stage, filled up to the current one, read from the same
//           stage list as the milestone page's stage bar;
//   item 6  the phase bar reads its count per phase out on hover and on keyboard focus;
//   item 7  "No Specs yet", "N Specs, none started" in Plan, "n/N done" in progress.

import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_STAGES, type MilestoneListItem, type MilestonePerson } from '../../../api/milestones';
import { MilestoneStageBar } from '../page/MilestoneStageBar';
import { MilestoneRow } from './MilestoneRow';

const AC_7 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-7';
const AC_43 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-43';

// Made-up people (std-31).
const person = (userId: string, name: string): MilestonePerson => ({
  userId,
  name,
  avatarLabel: null,
  avatarColor: null,
});

const NO_SPECS = { draft: 0, specify: 0, build: 0, verify: 0, done: 0, total: 0 };

function item(overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: 'id-4',
    handle: 'ms-4',
    title: 'Northwind launch',
    position: 1,
    rankKey: 'a4',
    stage: 'plan',
    targetDate: null,
    targetLabel: 'No date',
    startedAt: null,
    owner: person('u-o', 'Mira Holt'),
    assignees: [],
    tag: { id: 'tag-4', scope: 'milestone', value: 'northwind' },
    specCounts: NO_SPECS,
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    statusText: 'No Specs yet',
    // spec-591: not Done, so no completion and no Done tab summary.
    doneAt: null,
    done: null,
    ...overrides,
  };
}

function renderRow(overrides: Partial<MilestoneListItem> = {}) {
  render(
    <MemoryRouter>
      <ol>
        <MilestoneRow item={item(overrides)} drag={null} menu={null} />
      </ol>
    </MemoryRouter>,
  );
  return screen.getByTestId('milestone-row');
}

describe('spec-590 t-28: the name cell is two lines, with the people named', () => {
  it('puts the title on its own line, then ms-N, "owner" and the owner avatar, then the assignee avatars', () => {
    tagAc(AC_7);
    tagAc(AC_43);
    const row = renderRow({ assignees: [person('u-a', 'Tobin Vale'), person('u-b', 'Ines Okafor')] });
    const meta = within(row).getByTestId('milestone-row-meta');
    expect(within(row).getByTestId('milestone-row-title')).toHaveTextContent('Northwind launch');
    expect(meta).not.toContainElement(within(row).getByTestId('milestone-row-title'));
    expect(within(meta).getByText('ms-4')).toBeInTheDocument();
    const owner = within(meta).getByTestId('milestone-owner');
    expect(owner).toHaveTextContent('owner');
    expect(within(owner).getByText('owner')).not.toHaveClass('sr-only');
    expect(within(owner).getByRole('img', { name: 'Mira Holt' })).toBeInTheDocument();
    const assignees = within(meta).getByTestId('milestone-assignees');
    expect(within(assignees).getByRole('img', { name: 'Tobin Vale' })).toBeInTheDocument();
    expect(within(assignees).getByRole('img', { name: 'Ines Okafor' })).toBeInTheDocument();
    expect(meta).not.toHaveTextContent('no assignees');
  });

  it('says "no assignees", in visible words, when there are none', () => {
    tagAc(AC_7);
    const row = renderRow({ assignees: [] });
    const text = within(row).getByText('no assignees');
    expect(text).not.toHaveClass('sr-only');
  });
});

describe('spec-590 t-28: stage pips', () => {
  it('shows one pip per stage, filled up to the current stage', () => {
    tagAc(AC_7);
    const plan = renderRow({ stage: 'plan' });
    const pips = within(plan).getAllByTestId('milestone-stage-pip');
    expect(pips).toHaveLength(MILESTONE_STAGES.length);
    // spec-591 grew the shared list to Sign off and Done: Plan fills the first of four.
    expect(pips.map((p) => p.dataset.filled)).toEqual(['true', 'false', 'false', 'false']);
    expect(within(plan).getByTestId('milestone-row-stage')).toHaveTextContent('Plan');
  });

  it('fills every pip up to In progress', () => {
    tagAc(AC_7);
    const row = renderRow({ stage: 'in_progress', statusText: '9 days to target' });
    const pips = within(row).getAllByTestId('milestone-stage-pip');
    expect(pips.map((p) => p.dataset.filled)).toEqual(['true', 'true', 'false', 'false']);
    expect(within(row).getByTestId('milestone-row-stage')).toHaveTextContent('In progress');
  });

  it('the pips and the milestone page stage bar read the same stage list', () => {
    tagAc(AC_7);
    renderRow();
    render(<MilestoneStageBar stage="plan" viewed="plan" onView={() => undefined} />);
    const bar = screen.getByTestId('milestone-stage-bar');
    expect(within(bar).getAllByRole('tab').map((li) => within(li).getByTestId('milestone-stage-name').textContent)).toEqual(
      MILESTONE_STAGES.map((s) => s.label),
    );
    expect(screen.getAllByTestId('milestone-stage-pip')).toHaveLength(MILESTONE_STAGES.length);
  });
});

describe('spec-590 t-28: the Specs column', () => {
  it('says "No Specs yet" instead of 0/0 done', () => {
    tagAc(AC_7);
    tagAc(AC_43);
    const row = renderRow();
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('No Specs yet');
    expect(within(row).getByTestId('milestone-row-specs')).not.toHaveTextContent('0/0 done');
  });

  it('in Plan with Specs but none done, says "N Specs, none started"', () => {
    tagAc(AC_7);
    tagAc(AC_43);
    const row = renderRow({
      stage: 'plan',
      specCounts: { draft: 1, specify: 1, build: 0, verify: 0, done: 0, total: 2 },
      specsDone: { done: 0, total: 2, doneEarlier: 0 },
    });
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('2 Specs, none started');
  });

  it('a single Spec reads "1 Spec, none started"', () => {
    tagAc(AC_7);
    const row = renderRow({
      specCounts: { draft: 1, specify: 0, build: 0, verify: 0, done: 0, total: 1 },
      specsDone: { done: 0, total: 1, doneEarlier: 0 },
    });
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('1 Spec, none started');
  });

  it('in progress keeps "n/N done"', () => {
    tagAc(AC_7);
    tagAc(AC_43);
    const row = renderRow({
      stage: 'in_progress',
      specCounts: { draft: 0, specify: 0, build: 2, verify: 0, done: 0, total: 2 },
      specsDone: { done: 0, total: 2, doneEarlier: 0 },
    });
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('0/2 done');
  });
});

describe('spec-590 t-28: the Specs bar tooltip', () => {
  const counts = { draft: 0, specify: 2, build: 1, verify: 0, done: 3, total: 6 };
  const tooltipText = 'Specify 2 · Build 1 · Done 3';

  it('reads out the count per phase, by display name, on hover', async () => {
    tagAc(AC_7);
    const user = userEvent.setup();
    const row = renderRow({ stage: 'in_progress', specCounts: counts, specsDone: { done: 3, total: 6, doneEarlier: 0 } });
    const bar = within(row).getByRole('img', { name: /Specs by phase/ });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.hover(bar);
    expect(screen.getByRole('tooltip')).toHaveTextContent(tooltipText);
    expect(bar).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id);
    await user.unhover(bar);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows on keyboard focus, hides on Escape, and keeps the aria-label', () => {
    tagAc(AC_7);
    const row = renderRow({ stage: 'in_progress', specCounts: counts, specsDone: { done: 3, total: 6, doneEarlier: 0 } });
    const bar = within(row).getByRole('img', { name: 'Specs by phase: 2 specify, 1 build, 3 done' });
    expect(bar).toHaveAttribute('tabindex', '0');
    fireEvent.focus(bar);
    expect(screen.getByRole('tooltip')).toHaveTextContent(tooltipText);
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('a milestone with no Specs has no tooltip and no extra tab stop', () => {
    tagAc(AC_7);
    const row = renderRow();
    const bar = within(row).getByRole('img', { name: 'No Specs' });
    expect(bar).not.toHaveAttribute('tabindex');
  });
});

describe('spec-590 t-28: rank and status styling', () => {
  it('the rank is large and tabular, the status semibold', () => {
    tagAc(AC_7);
    const row = renderRow();
    expect(within(row).getByTestId('milestone-row-rank')).toHaveClass('text-lg', 'tabular-nums');
    expect(within(row).getByTestId('milestone-row-status')).toHaveClass('font-semibold');
  });

  it('each milestone is its own card', () => {
    tagAc(AC_7);
    const row = renderRow();
    expect(row).toHaveClass('rounded-lg', 'border');
  });
});

describe('spec-590 t-28 review: what the row claims', () => {
  it('a milestone with no owner says "no owner"', () => {
    tagAc(AC_7);
    const row = renderRow({ owner: null });
    expect(within(row).getByTestId('milestone-owner')).toHaveTextContent('no owner');
  });

  it('in Plan, Specs already in Build or Verify are not "none started": the row counts done instead', () => {
    tagAc(AC_7);
    tagAc(AC_43);
    const row = renderRow({
      stage: 'plan',
      specCounts: { draft: 1, specify: 0, build: 1, verify: 0, done: 0, total: 2 },
      specsDone: { done: 0, total: 2, doneEarlier: 0 },
    });
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('0/2 done');
    expect(within(row).getByTestId('milestone-row-specs')).not.toHaveTextContent('none started');
  });

  it('in Plan, a Spec already Done is counted as done', () => {
    tagAc(AC_7);
    const row = renderRow({
      stage: 'plan',
      specCounts: { draft: 1, specify: 0, build: 0, verify: 0, done: 1, total: 2 },
      specsDone: { done: 1, total: 2, doneEarlier: 0 },
    });
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('1/2 done');
  });

  it('hovering anywhere on the Specs cell shows the tooltip, label included', async () => {
    tagAc(AC_7);
    const user = userEvent.setup();
    const row = renderRow({
      stage: 'in_progress',
      specCounts: { draft: 0, specify: 2, build: 1, verify: 0, done: 3, total: 6 },
      specsDone: { done: 3, total: 6, doneEarlier: 0 },
    });
    await user.hover(within(row).getByText('3/6 done'));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Specify 2 · Build 1 · Done 3');
    await user.unhover(within(row).getByText('3/6 done'));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
