// spec-591 t-25 (issue-7) — the Done tab row's time line (dec-9: "the record and the Done
// tab show both", elapsed and active days, plus the reopens).
//
//   ac-45  each Done-tab row shows the same time line the Done record's timeline row
//          shows — the server's `milestoneTimeText`, sent on the row as `done.timeText`:
//          "14 days, 11 active", with "· paused 3 days" only when the milestone was
//          paused (spec-592 dec-3) and "· reopened once" only when it was reopened. The
//          line is shown as sent; the client writes none of its words, so the reopens
//          appear once, on the time line, not again beside the exceptions.

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDoneSummary, MilestoneListItem } from '../../../api/milestones';
import { DoneList } from './DoneList';

const AC_45 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-45';

function summary(overrides: Partial<MilestoneDoneSummary> = {}): MilestoneDoneSummary {
  return {
    doneDateText: '24 Oct 2026',
    planned: 4,
    delivered: 4,
    wontDo: 0,
    moved: 0,
    removed: 0,
    archivedElsewhere: 0,
    exceptions: 0,
    reopenCount: 0,
    elapsedDays: 14,
    activeDays: 14,
    pausedDays: 0,
    daysEarly: 2,
    targetText: '2 days early',
    targetLine: 'Target 26 Oct 2026 · 2 days early',
    summaryText: "Planned 4 · delivered 4 · 0 won't do · 0 moved",
    exceptionsText: null,
    reopenedText: null,
    timeText: '14 days, 14 active',
    ...overrides,
  };
}

function doneItem(n: number, done: MilestoneDoneSummary): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Done milestone ${n}`,
    position: n,
    rankKey: `a${n}`,
    stage: 'done',
    targetDate: '2026-10-26',
    targetLabel: 'Due 26 Oct',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: null,
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 4, total: 4 },
    specsDone: { done: 4, total: 4, doneEarlier: 0 },
    statusText: `Done ${done.doneDateText}`,
    doneAt: '2026-10-24T09:00:00.000Z',
    done,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
  };
}

function rows(items: MilestoneListItem[]) {
  render(
    <MemoryRouter>
      <DoneList items={items} />
    </MemoryRouter>,
  );
  return screen.getAllByTestId('done-milestone-row');
}

describe('spec-591 t-25: a Done-tab row shows the Done record’s time line (issue-7, dec-9)', () => {
  it('shows elapsed and active days, with paused days and reopens when the record has them', () => {
    tagAc(AC_45);
    const [row] = rows([
      doneItem(
        7,
        summary({
          elapsedDays: 14,
          activeDays: 11,
          pausedDays: 3,
          reopenCount: 1,
          reopenedText: 'reopened once',
          timeText: '14 days, 11 active · paused 3 days · reopened once',
        }),
      ),
    ]);
    expect(within(row).getByTestId('done-milestone-time')).toHaveTextContent(
      /^14 days, 11 active · paused 3 days · reopened once$/,
    );
    // The reopens are on the time line, as the record has them; not said twice.
    expect(within(row).queryByTestId('done-milestone-reopened')).not.toBeInTheDocument();
    expect(row.textContent?.match(/reopened once/g)).toHaveLength(1);
  });

  it('leaves out paused days (and reopens) when there are none, as the record does', () => {
    tagAc(AC_45);
    const [row] = rows([doneItem(5, summary())]);
    const time = within(row).getByTestId('done-milestone-time');
    expect(time).toHaveTextContent(/^14 days, 14 active$/);
    expect(time).not.toHaveTextContent('paused');
    expect(time).not.toHaveTextContent('reopened');
  });
});
