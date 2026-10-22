// spec-590 t-31 item 26 — the days-to-target pill beside the milestone's title.
//
//   ac-6   while in progress, the milestone page shows days to target or Overdue: as the
//          prototype's outlined pill beside the title (Design & UX § Header), not on the
//          metadata line; Overdue in the danger tokens.
//   ac-19  the words are the server's statusText, shown exactly as sent; whether the pill
//          reads as Overdue comes from the server's daysToTarget, never a client date sum.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../test/milestoneFixtures';
import { isTargetOverdue, type MilestoneDetail } from '../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

vi.mock('../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: null }) }));
vi.mock('../../../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));

import { MilestoneHeader } from './MilestoneHeader';

function inProgress(statusText: string, daysToTarget: number | null): MilestoneDetail {
  const base = milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', statusText });
  return {
    ...base,
    facts: { ...base.facts, target: { ...base.facts.target, daysToTarget, daysText: statusText } },
  };
}

function renderHeader(milestone: MilestoneDetail) {
  render(<MilestoneHeader milestone={milestone} canWrite={false} onChanged={vi.fn()} />);
  return screen.getByTestId('milestone-header');
}

const DANGER = ['border-status-danger-border', 'bg-status-danger-bg', 'text-status-danger-text'];

describe('spec-590 t-31: the days-to-target pill (item 26)', () => {
  it('sits beside the title, not on the metadata line, and reads exactly as the server sent it', () => {
    tagAc(AC(6));
    tagAc(AC(19));
    const header = renderHeader(inProgress('9 days to target', 9));
    const pill = screen.getByTestId('milestone-header-status');
    const title = within(header).getByRole('heading', { level: 1, name: 'Spring launch' });
    expect(pill.parentElement).toBe(title.parentElement);
    expect(within(screen.getByTestId('milestone-header-meta')).queryByTestId('milestone-header-status')).toBeNull();
    expect(pill.textContent).toBe('9 days to target');
  });

  it('is the prototype outlined pill, larger than a chip, in neutral tokens while on time', () => {
    tagAc(AC(6));
    renderHeader(inProgress('Due today', 0));
    const pill = screen.getByTestId('milestone-header-status');
    expect(pill).toHaveClass('rounded-full', 'border', 'border-edge-strong', 'text-sm', 'font-semibold', 'text-secondary');
    DANGER.forEach((token) => expect(pill).not.toHaveClass(token));
    expect(pill).not.toHaveAttribute('data-overdue');
  });

  it('turns to the danger tokens when the server says the target has passed', () => {
    tagAc(AC(6));
    tagAc(AC(19));
    renderHeader(inProgress('Overdue by 3 days', -3));
    const pill = screen.getByTestId('milestone-header-status');
    expect(pill).toHaveClass('rounded-full', 'border', ...DANGER);
    expect(pill).not.toHaveClass('border-edge-strong');
    expect(pill).toHaveAttribute('data-overdue', 'true');
    expect(pill.textContent).toBe('Overdue by 3 days');
  });

  it('shows no pill in Plan', () => {
    tagAc(AC(6));
    renderHeader(milestoneDetail());
    expect(screen.queryByTestId('milestone-header-status')).toBeNull();
  });
});

describe('spec-590 t-31: one overdue rule for the header pill and the Target tile (L3)', () => {
  it('is overdue only when the server counts the days to target below zero', () => {
    tagAc(AC(6));
    tagAc(AC(19));
    const target = (daysToTarget: number | null) => ({ targetDate: '2026-10-30', daysToTarget, daysText: null, label: 'Due 30 Oct' });
    expect(isTargetOverdue(target(-1))).toBe(true);
    expect(isTargetOverdue(target(0))).toBe(false);
    expect(isTargetOverdue(target(9))).toBe(false);
    expect(isTargetOverdue(target(null))).toBe(false);
  });
});
