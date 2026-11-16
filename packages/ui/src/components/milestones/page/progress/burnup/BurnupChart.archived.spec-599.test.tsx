// spec-599 t-4 — an archived milestone's burn-up stops at an "Archived" line (dec-4; ac-9).
// The series itself already stops at the archive (the server's points end there, ac-19);
// the chart marks the day with a labelled line, and the figure's name says it.
//
// jsdom has no layout: as in BurnupChart.spec-592, ResponsiveLine is swapped for nivo's
// fixed-size Line so the SVG under test is nivo's own.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ComponentProps } from 'react';
import type { MilestoneBurnup } from '../../../../../api/milestones';

vi.mock('@nivo/line', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nivo/line')>();
  return {
    ...actual,
    ResponsiveLine: (props: ComponentProps<typeof actual.ResponsiveLine>) => (
      <actual.Line {...props} width={720} height={280} animate={false} />
    ),
  };
});

import { BurnupChart } from './BurnupChart';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

/** Started 14 Oct, archived 18 Oct; today 2 Nov; target 15 Nov. Made-up people (std-31). */
function burnup(overrides: Partial<MilestoneBurnup> = {}): MilestoneBurnup {
  const points = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'].map((date, i) => ({
    date,
    inScope: 4,
    reachedVerify: Math.min(i, 2),
    done: Math.min(i, 1),
  }));
  return {
    handle: 'ms-6',
    stage: 'in_progress',
    startedAt: '2026-10-14T09:00:00.000Z',
    doneAt: null,
    until: '2026-10-18T09:00:00.000Z',
    archived: {
      at: '2026-10-18T09:00:00.000Z',
      date: '2026-10-18',
      byName: 'Mira Holt',
      reason: 'Dropped for now',
      daysBeforeTarget: 28,
      targetText: 'Archived 28 days before target',
    },
    range: { start: '2026-10-14', end: '2026-11-15', today: '2026-11-02' },
    originalPlan: { date: '2026-10-14', specCount: 4, targetDate: '2026-11-15' },
    target: { date: '2026-11-15', daysToTarget: 13 },
    points,
    current: { inScope: 4, reachedVerify: 2, done: 1 },
    empty: false,
    drops: [],
    pauses: [],
    ...overrides,
  };
}

describe('spec-599 t-4: the burn-up of an archived milestone', () => {
  it('draws a labelled "Archived" line on the archive day, and the figure says it (ac-9)', () => {
    tagAc(AC(9));
    render(<BurnupChart burnup={burnup()} />);
    const mark = screen.getByTestId('milestone-burnup-archived');
    expect(mark).toHaveAttribute('data-date', '2026-10-18');
    expect(mark).toHaveTextContent('Archived 18 Oct');
    expect(mark.querySelector('line')).not.toBeNull();
    expect(screen.getByTestId('milestone-burnup-chart').getAttribute('aria-label')).toMatch(/, archived 18 Oct$/);
  });

  it('draws no Archived line for a live milestone', () => {
    tagAc(AC(9));
    render(<BurnupChart burnup={burnup({ archived: null })} />);
    expect(screen.queryByTestId('milestone-burnup-archived')).toBeNull();
    expect(screen.getByTestId('milestone-burnup-chart').getAttribute('aria-label')).not.toMatch(/archived/);
  });
});
