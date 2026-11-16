// spec-592 t-1 — the Milestones list row of a paused milestone (Design & UX § Pausing a
// milestone, "While paused"; the joint layout fixed for spec-592 and spec-593, c-14):
//   the meta line reads ms-N · people · [Paused] 14 Oct by <name>: <reason> · [N changes need a reason]
//   — the Paused pill a std warn pill in words, the line beside it muted and truncated with
//   the server's whole line as its title, and the row keeping its rank, stage and status.

import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneListItem, MilestonePerson } from '../../../api/milestones';
import { MilestoneRow } from './MilestoneRow';

const AC_20 = 'mindset-prod/memex-building-itself/specs/spec-592/acs/ac-20';

// Made-up people (std-31).
const person = (userId: string, name: string): MilestonePerson => ({
  userId,
  name,
  avatarLabel: null,
  avatarColor: null,
});

const PAUSE_TEXT = 'Paused 14 Oct by Mira Holt: Waiting on the design review';

function item(overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: 'id-7',
    handle: 'ms-7',
    title: 'Northwind launch',
    position: 3,
    rankKey: 'a7',
    stage: 'in_progress',
    targetDate: '2026-10-30',
    targetLabel: 'Due 30 Oct',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: person('u-o', 'Mira Holt'),
    assignees: [],
    tag: { id: 'tag-7', scope: 'milestone', value: 'northwind' },
    specCounts: { draft: 0, specify: 0, build: 2, verify: 1, done: 1, total: 4 },
    specsDone: { done: 1, total: 4, doneEarlier: 0 },
    statusText: '10 days to target',
    doneAt: null,
    done: null,
    paused: {
      at: '2026-10-14T09:30:00.000Z',
      byName: 'Mira Holt',
      reason: 'Waiting on the design review',
      text: PAUSE_TEXT,
      specs: ['spec-433'],
    },
    unpausedSpecs: ['spec-441'],
    pendingReasonCount: 0,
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

describe('spec-592 ac-20: a paused milestone on its Milestones row', () => {
  it('shows a Paused pill in words, then who, when and why beside it, on the meta line', () => {
    tagAc(AC_20);
    const meta = within(renderRow()).getByTestId('milestone-row-meta');
    const pill = within(meta).getByTestId('milestone-row-paused');
    expect(pill).toHaveTextContent(/^Paused$/);
    // The std warn pill: the existing status-warning tokens, and text, never colour alone.
    expect(pill).toHaveClass('bg-status-warning-bg', 'text-status-warning-text', 'border-status-warning-border');
    const line = within(meta).getByTestId('milestone-row-paused-text');
    expect(line).toHaveTextContent('14 Oct by Mira Holt: Waiting on the design review');
    // Muted and truncated, with the server's whole line as its title.
    expect(line).toHaveClass('truncate', 'text-muted');
    expect(line).toHaveAttribute('title', PAUSE_TEXT);
  });

  it('reads as the whole server line, and neither part is a link', () => {
    tagAc(AC_20);
    const meta = within(renderRow()).getByTestId('milestone-row-meta');
    const group = within(meta).getByTestId('milestone-row-paused-group');
    expect(group.textContent?.replace(/\s+/g, ' ').trim()).toBe(PAUSE_TEXT);
    expect(within(group).queryByRole('link')).toBeNull();
    expect(within(group).queryByRole('button')).toBeNull();
  });

  it('orders the meta line ms-N · people · Paused · the reason pill, the reason pill last', () => {
    tagAc(AC_20);
    const meta = within(renderRow({ pendingReasonCount: 2 })).getByTestId('milestone-row-meta');
    const order = [...meta.querySelectorAll('[data-meta-part]')].map((el) => el.getAttribute('data-meta-part'));
    expect(order).toEqual(['handle', 'people', 'paused', 'reasons']);
    expect(meta.lastElementChild).toBe(within(meta).getByTestId('milestone-row-reasons'));
  });

  it('keeps its rank, stage, Specs, target and status while paused', () => {
    tagAc(AC_20);
    const row = renderRow();
    expect(within(row).getByTestId('milestone-row-rank')).toHaveTextContent('3');
    expect(within(row).getByTestId('milestone-row-stage')).toHaveTextContent('In progress');
    expect(within(row).getByTestId('milestone-row-target')).toHaveTextContent('Due 30 Oct');
    expect(within(row).getByTestId('milestone-row-status')).toHaveTextContent('10 days to target');
  });

  it('a milestone that is not paused shows no pill and no pause line', () => {
    tagAc(AC_20);
    const meta = within(renderRow({ paused: null, unpausedSpecs: [] })).getByTestId('milestone-row-meta');
    expect(within(meta).queryByTestId('milestone-row-paused')).toBeNull();
    expect(within(meta).queryByTestId('milestone-row-paused-text')).toBeNull();
    expect(meta).not.toHaveTextContent('Paused');
  });

  it('a pause recorded without a name or reason still reads in words', () => {
    tagAc(AC_20);
    const meta = within(
      renderRow({ paused: { at: '2026-10-14T09:30:00.000Z', byName: null, reason: null, text: 'Paused 14 Oct', specs: [] } }),
    ).getByTestId('milestone-row-meta');
    expect(within(meta).getByTestId('milestone-row-paused')).toHaveTextContent('Paused');
    expect(within(meta).getByTestId('milestone-row-paused-text')).toHaveTextContent('14 Oct');
  });
});
