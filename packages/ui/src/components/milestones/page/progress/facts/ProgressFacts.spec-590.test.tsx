// spec-590 t-17 — the In progress view's facts: the four tiles and the original plan line.
//
//   ac-6   while in progress the page shows Specs done, ACs accepted, scope against the
//          original plan, and days to target or Overdue.
//   ac-14  "k done earlier, not counted" is part of the Specs-done breakdown, never in n/N.
//   ac-12  the original plan line is never bare: recorded date, Spec count, AC count and
//          target, from `originalPlan`.
//
// Every text is the server's, passed through as sent: the tests feed deliberately odd
// strings the browser could never have worked out, and expect exactly those strings.

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneProgressFacts } from '../../../../../api/milestones';
import { FactTiles } from './FactTiles';
import { OriginalPlanLine } from './OriginalPlanLine';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

function facts(overrides: Partial<MilestoneProgressFacts> = {}): MilestoneProgressFacts {
  return {
    specsDone: {
      done: 2,
      total: 5,
      doneEarlier: 1,
      inVerify: 1,
      inBuild: 1,
      notStarted: 1,
      text: '2/5 [server]',
      breakdown: '1 in Verify · 1 in Build · 1 not started · 1 done earlier, not counted',
    },
    acsAccepted: { accepted: 1, total: 3, text: '1/3 [server]' },
    scope: { specCount: 5, joined: 2, left: 1, text: '+2 / −1 against the original plan' },
    target: { targetDate: '2026-10-30', daysToTarget: 9, daysText: '9 days to target [server]', label: 'Due 30 Oct' },
    ...overrides,
  };
}

function inProgress(overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  return milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', facts: facts(), ...overrides });
}

describe('spec-590 t-17: the fact tiles', () => {
  it('shows Specs done as the server counted it, with its phase bar and breakdown', () => {
    tagAc(AC(6));
    tagAc(AC(14));
    render(<FactTiles facts={facts()} />);
    const tile = screen.getByTestId('milestone-fact-specs');
    expect(within(tile).getByText('Specs done')).toBeInTheDocument();
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('2/5 [server]');
    expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent(
      '1 in Verify · 1 in Build · 1 not started · 1 done earlier, not counted',
    );
    const bar = within(tile).getByRole('img');
    expect(bar).toHaveAccessibleName(
      'Specs done 2/5 [server]: 1 in Verify · 1 in Build · 1 not started · 1 done earlier, not counted',
    );
  });

  it('draws the phase bar from the counted Specs only (done earlier is never a segment)', () => {
    tagAc(AC(14));
    render(<FactTiles facts={facts()} />);
    const segments = screen.getByTestId('milestone-fact-specs').querySelectorAll('[data-segment]');
    expect(Array.from(segments).map((s) => s.getAttribute('data-segment'))).toEqual([
      'done',
      'verify',
      'build',
      'not-started',
    ]);
    expect((segments[0] as HTMLElement).style.width).toBe('40%');
  });

  it('shows ACs accepted as sent', () => {
    tagAc(AC(6));
    render(<FactTiles facts={facts()} />);
    const tile = screen.getByTestId('milestone-fact-acs');
    expect(within(tile).getByText('ACs accepted')).toBeInTheDocument();
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('1/3 [server]');
  });

  it('shows scope as N Specs and the server\'s line against the original plan', () => {
    tagAc(AC(6));
    render(<FactTiles facts={facts()} />);
    const tile = screen.getByTestId('milestone-fact-scope');
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('5 Specs');
    expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('+2 / −1 against the original plan');
  });

  it('reads "Same as the original plan" when the server says so, and "1 Spec" for one', () => {
    tagAc(AC(6));
    render(<FactTiles facts={facts({ scope: { specCount: 1, joined: 0, left: 0, text: 'Same as the original plan' } })} />);
    const tile = screen.getByTestId('milestone-fact-scope');
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent(/^1 Spec$/);
    expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('Same as the original plan');
  });

  it('shows the target as days to target, with the date the server labelled', () => {
    tagAc(AC(6));
    render(<FactTiles facts={facts()} />);
    const tile = screen.getByTestId('milestone-fact-target');
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('9 days to target [server]');
    expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('Due 30 Oct');
    expect(tile).not.toHaveAttribute('data-overdue');
  });

  it('shows Overdue exactly as sent, and marks the tile overdue', () => {
    tagAc(AC(6));
    render(
      <FactTiles
        facts={facts({
          target: { targetDate: '2026-10-01', daysToTarget: -20, daysText: 'Overdue by 20 days', label: 'Due 1 Oct' },
        })}
      />,
    );
    const tile = screen.getByTestId('milestone-fact-target');
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('Overdue by 20 days');
    expect(tile).toHaveAttribute('data-overdue', 'true');
  });

  it('leaves the breakdown out when the server sends none', () => {
    tagAc(AC(6));
    render(<FactTiles facts={facts({ specsDone: { ...facts().specsDone, breakdown: '' } })} />);
    expect(within(screen.getByTestId('milestone-fact-specs')).queryByTestId('milestone-fact-detail')).toBeNull();
  });
});

describe('spec-590 t-17: the original plan line', () => {
  it('is the server\'s full line from originalPlan, never the bare label', () => {
    tagAc(AC(12));
    const text = 'Original plan · recorded 10 Oct 2026, when the milestone started · 4 Specs · 2 ACs · target 30 Oct 2026';
    const milestone = inProgress({
      originalPlan: {
        targetDate: '2026-10-30',
        specs: [],
        acs: [],
        recordedAt: '2026-10-10T09:00:00.000Z',
        specCount: 4,
        acCount: 2,
        text,
      },
    });
    render(<OriginalPlanLine plan={milestone.originalPlan} />);
    const line = screen.getByTestId('milestone-original-plan');
    expect(line).toHaveTextContent(text);
    expect(line.textContent?.trim()).not.toBe('Original plan');
  });

  it('renders nothing rather than a bare label when there is no original plan', () => {
    tagAc(AC(12));
    const { container } = render(<OriginalPlanLine plan={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
