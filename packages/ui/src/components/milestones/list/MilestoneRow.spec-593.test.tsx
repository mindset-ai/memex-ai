// spec-593 (dec-4, dec-6; ac-13) — the Milestones list row's "N changes need a reason" pill,
// placed by the joint build's foundation task (spec-592 t-1, c-14): LAST on the meta line,
// a warn pill in words, never a link, and only on In progress and Sign off rows with a
// count above zero.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { fetchMilestoneList, type MilestoneListItem, type MilestoneStage } from '../../../api/milestones';
import { MilestoneRow } from './MilestoneRow';

const AC_13 = 'mindset-prod/memex-building-itself/specs/spec-593/acs/ac-13';
const AC_2 = 'mindset-prod/memex-building-itself/specs/spec-593/acs/ac-2';

function item(overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: 'id-9',
    handle: 'ms-9',
    title: 'Harbor billing',
    position: 1,
    rankKey: 'a9',
    stage: 'in_progress',
    targetDate: '2026-11-15',
    targetLabel: 'Due 15 Nov',
    startedAt: '2026-10-10T09:00:00.000Z',
    owner: null,
    assignees: [],
    tag: { id: 'tag-9', scope: 'milestone', value: 'harbor' },
    specCounts: { draft: 0, specify: 0, build: 3, verify: 0, done: 0, total: 3 },
    specsDone: { done: 0, total: 3, doneEarlier: 0 },
    statusText: '22 days to target',
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
    ...overrides,
  };
}

function meta(overrides: Partial<MilestoneListItem> = {}) {
  render(
    <MemoryRouter>
      <ol>
        <MilestoneRow item={item(overrides)} drag={null} menu={null} />
      </ol>
    </MemoryRouter>,
  );
  return within(screen.getByTestId('milestone-row')).getByTestId('milestone-row-meta');
}

describe('spec-593 ac-13: the row says how many changes need a reason', () => {
  it('reads "N changes need a reason" for several', () => {
    tagAc(AC_13);
    const pill = within(meta({ pendingReasonCount: 3 })).getByTestId('milestone-row-reasons');
    expect(pill).toHaveTextContent(/^3 changes need a reason$/);
  });

  it('reads "1 change needs a reason" for one', () => {
    tagAc(AC_13);
    const pill = within(meta({ pendingReasonCount: 1 })).getByTestId('milestone-row-reasons');
    expect(pill).toHaveTextContent(/^1 change needs a reason$/);
  });

  it('shows nothing when no change needs a reason', () => {
    tagAc(AC_13);
    const line = meta({ pendingReasonCount: 0 });
    expect(within(line).queryByTestId('milestone-row-reasons')).toBeNull();
    expect(line).not.toHaveTextContent('reason');
  });

  it.each<MilestoneStage>(['in_progress', 'sign_off'])('shows on a %s row', (stage) => {
    tagAc(AC_13);
    expect(within(meta({ stage, pendingReasonCount: 2 })).getByTestId('milestone-row-reasons')).toBeInTheDocument();
  });

  it.each<MilestoneStage>(['plan', 'done'])('never shows on a %s row, whatever the count', (stage) => {
    tagAc(AC_13);
    expect(within(meta({ stage, pendingReasonCount: 2 })).queryByTestId('milestone-row-reasons')).toBeNull();
  });

  it('is a warn pill in words, not a link, and comes last on the meta line', () => {
    tagAc(AC_13);
    const line = meta({
      pendingReasonCount: 2,
      paused: { at: '2026-10-14T09:30:00.000Z', byName: null, reason: 'On hold', text: 'Paused 14 Oct: On hold', specs: [] },
    });
    const pill = within(line).getByTestId('milestone-row-reasons');
    expect(pill).toHaveClass('bg-status-warning-bg', 'text-status-warning-text', 'border-status-warning-border');
    expect(pill.closest('a')).toBeNull();
    expect(pill.tagName).not.toBe('BUTTON');
    expect(line.lastElementChild).toBe(pill);
  });
});

// spec-593 t-5: the pill is the list read's own count, as GET /api/milestones sends it.
describe("spec-593 ac-2: the Milestones list shows each milestone's count from the list read", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each<[MilestoneStage, boolean]>([
    ['in_progress', true],
    ['sign_off', true],
    ['plan', false],
  ])('a %s row read from the list route shows the pill: %s', async (stage, shows) => {
    tagAc(AC_2);
    tagAc(AC_13);
    const body = { milestones: [item({ stage, pendingReasonCount: 4 })], stage: null, doneCount: 0 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body } as Response));
    const { items } = await fetchMilestoneList();
    render(
      <MemoryRouter>
        <ol>
          <MilestoneRow item={items[0]!} drag={null} menu={null} />
        </ol>
      </MemoryRouter>,
    );
    const pill = screen.queryByTestId('milestone-row-reasons');
    if (shows) expect(pill).toHaveTextContent(/^4 changes need a reason$/);
    else expect(pill).toBeNull();
  });
});
