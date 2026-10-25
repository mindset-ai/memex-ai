// spec-593 (dec-6; Design & UX § Scope changes list) — the "Needs a reason" filter:
//
//   ac-29  with the filter on, the last pending change getting its reason switches the list
//          to all changes, hides the toggle, keeps focus on that entry, and announces
//          "Every change now has a reason. Showing all changes." in the role="status" region.
//   ac-14  (list half) a show request — the banner's "Show them" — scrolls to the section,
//          focuses its heading and turns the filter on.
//   ac-2   (scope) the banner's count takes you to those changes on the Scope changes list.
//   ac-3   (scope) a change that needs a reason offers Add reason; once explained it asks no more.
// The toggle reads "All changes" / "Needs a reason (N)", is hidden with nothing pending, and
// when on reads only pending changes from the server (needsReason=true), paged like the full
// history so Show more still works. Made-up people (std-31).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { SCOPE_REASON_EXISTS_CODE } from '@memex/shared';
import { milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneHistoryEvent, MilestoneHistoryPage } from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

const api = vi.hoisted(() => ({ fetchMilestoneHistory: vi.fn(), addScopeChangeReason: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ScopeChanges } from './ScopeChanges';

const ALL_EXPLAINED = 'Every change now has a reason. Showing all changes.';

// Each new fixture event is one second OLDER than the one before (newest first, as served).
let seq = 0;
function event(overrides: Partial<MilestoneHistoryEvent> = {}): MilestoneHistoryEvent {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    kind: 'spec_left',
    milestoneHandle: 'ms-4',
    specId: `spec-id-${seq}`,
    specHandle: `spec-${seq}`,
    fromValue: null,
    toValue: null,
    reason: null,
    actorUserId: 'u-ada',
    actorName: 'Ada Quill',
    channel: 'rest_ui',
    createdAt: new Date(Date.UTC(2026, 9, 21, 12, 0, 0) - seq * 1000).toISOString(),
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    pending: false,
    specLinkable: true,
    ...overrides,
  };
}

function detail(events: MilestoneHistoryEvent[], pendingReasonCount: number, remaining = 0): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    pendingReasonCount,
    history: { events, total: events.length + remaining, remaining },
  });
}

interface Props {
  milestone: MilestoneDetail;
  showPending?: boolean;
}

function renderScope({ milestone, showPending = false }: Props) {
  const onChanged = vi.fn();
  const onPendingShown = vi.fn();
  const ui = (p: Props) => (
    <MemoryRouter>
      <ScopeChanges
        milestone={p.milestone}
        canWrite
        onChanged={onChanged}
        showPending={p.showPending ?? false}
        onPendingShown={onPendingShown}
      />
    </MemoryRouter>
  );
  const view = render(ui({ milestone, showPending }));
  return { onChanged, onPendingShown, rerender: (p: Props) => view.rerender(ui(p)) };
}

function page(events: MilestoneHistoryEvent[], p: number, hasMore: boolean): MilestoneHistoryPage {
  return { events, page: p, pageSize: 10, total: 99, pageCount: hasMore ? p + 1 : p, hasMore };
}

const entries = () => screen.getAllByTestId('milestone-scope-change');
const shown = () => entries().map((e) => e.getAttribute('data-event-id'));
const filter = () => screen.queryByTestId('milestone-scope-filter');

beforeEach(() => {
  api.fetchMilestoneHistory.mockReset();
  api.addScopeChangeReason.mockReset();
});

describe('spec-593: the "Needs a reason" toggle', () => {
  it('reads "All changes" / "Needs a reason (N)" beside the heading, all changes pressed', () => {
    tagAc(AC(2));
    renderScope({ milestone: detail([event({ pending: true }), event()], 3) });
    const group = filter()!;
    expect(within(group).getByRole('button', { name: 'All changes' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Needs a reason (3)' })).toHaveAttribute('aria-pressed', 'false');
    const heading = screen.getByRole('heading', { name: 'Scope changes' });
    expect(heading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is hidden when nothing needs a reason', () => {
    tagAc(AC(2));
    renderScope({ milestone: detail([event()], 0) });
    expect(filter()).toBeNull();
    expect(screen.queryByRole('button', { name: /Needs a reason/ })).toBeNull();
  });

  it('on, it reads only pending changes from the server, and Show more pages through them', async () => {
    tagAc(AC(2));
    tagAc(AC(3));
    const user = userEvent.setup();
    const latest = [event(), event({ kind: 'target_changed', specHandle: null, specId: null })];
    const pending = Array.from({ length: 10 }, () => event({ pending: true }));
    const older = [event({ pending: true, kind: 'spec_archived' })];
    api.fetchMilestoneHistory.mockResolvedValueOnce(page(pending, 1, true)).mockResolvedValueOnce(page(older, 2, false));
    renderScope({ milestone: detail(latest, 11) });

    await user.click(screen.getByRole('button', { name: 'Needs a reason (11)' }));
    expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 1, pageSize: 10, needsReason: true });
    await waitFor(() => expect(shown()).toEqual(pending.map((e) => e.id)));
    expect(screen.getByRole('button', { name: 'Needs a reason (11)' })).toHaveAttribute('aria-pressed', 'true');
    entries().forEach((e) => expect(within(e).getByTestId('milestone-scope-change-reason-needed')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 2, pageSize: 10, needsReason: true });
    await waitFor(() => expect(entries()).toHaveLength(11));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    // Back to all changes: the full history as before, with its own paging untouched.
    await user.click(screen.getByRole('button', { name: 'All changes' }));
    expect(shown()).toEqual(latest.map((e) => e.id));
  });

  it('a show request scrolls to the section, focuses its heading and turns the filter on (ac-14)', async () => {
    tagAc(AC(14));
    tagAc(AC(2));
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      const pending = [event({ pending: true })];
      api.fetchMilestoneHistory.mockResolvedValueOnce(page(pending, 1, false));
      const { onPendingShown } = renderScope({ milestone: detail([event()], 1), showPending: true });
      const heading = screen.getByRole('heading', { name: 'Scope changes' });
      expect(heading).toHaveFocus();
      expect(scrolled).toHaveBeenCalled();
      expect(scrolled.mock.contexts[0]).toBe(heading);
      expect(onPendingShown).toHaveBeenCalledTimes(1);
      expect(api.fetchMilestoneHistory).toHaveBeenCalledWith('ms-4', { page: 1, pageSize: 10, needsReason: true });
      expect(screen.getByRole('button', { name: 'Needs a reason (1)' })).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => expect(shown()).toEqual([pending[0]!.id]));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe('spec-593 ac-29: the last reason given falls back to all changes', () => {
  it('switches to all changes, hides the toggle, keeps focus on the entry, and says so', async () => {
    tagAc(AC(29));
    tagAc(AC(3));
    const user = userEvent.setup();
    const latest = [event({ kind: 'spec_joined' }), event({ kind: 'started', specHandle: null, specId: null })];
    const lastPending = event({ pending: true, specHandle: 'spec-41' });
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([lastPending], 1, false));
    api.addScopeChangeReason.mockResolvedValueOnce({
      milestone: { id: 'id-4', handle: 'ms-4' },
      event: {
        ...lastPending,
        pending: false,
        reason: 'Dropped for the pilot',
        reasonAddedByName: 'Cy Ferrow',
        reasonAddedAt: '2026-10-24T12:00:00.000Z',
        reasonAddedChannel: 'rest_ui',
      },
    });
    const { onChanged, rerender } = renderScope({ milestone: detail(latest, 1) });

    await user.click(screen.getByRole('button', { name: 'Needs a reason (1)' }));
    await waitFor(() => expect(shown()).toEqual([lastPending.id]));
    await user.click(screen.getByRole('button', { name: 'Add reason: spec-41 left the milestone' }));
    await user.type(screen.getByLabelText('Reason'), 'Dropped for the pilot');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Explained, it stays where it was, with focus, until the milestone is read again.
    const explained = () => document.querySelector<HTMLElement>(`[data-event-id="${lastPending.id}"]`)!;
    expect(explained()).toHaveFocus();
    expect(within(explained()).queryByTestId('milestone-scope-change-reason-needed')).toBeNull();
    expect(onChanged).toHaveBeenCalled();

    // The page's refetch (std-8) brings the count to zero.
    rerender({ milestone: detail(latest, 0) });
    expect(filter()).toBeNull();
    expect(shown()).toEqual(expect.arrayContaining([...latest.map((e) => e.id), lastPending.id]));
    expect(explained()).toHaveFocus();
    const announcer = screen.getByTestId('milestone-scope-announcer');
    expect(announcer).toHaveAttribute('role', 'status');
    expect(announcer).toHaveTextContent(ALL_EXPLAINED);
  });

  it('with the filter off, a count reaching zero just hides the toggle and announces nothing new', () => {
    tagAc(AC(29));
    const latest = [event({ pending: true })];
    const { rerender } = renderScope({ milestone: detail(latest, 1) });
    rerender({ milestone: detail([{ ...latest[0]!, pending: false, reason: 'Given elsewhere' }], 0) });
    expect(filter()).toBeNull();
    expect(screen.getByTestId('milestone-scope-announcer')).not.toHaveTextContent(ALL_EXPLAINED);
  });

  it('an explained entry that is not the last stays shown, and the toggle stays with the new count', async () => {
    tagAc(AC(29));
    const user = userEvent.setup();
    const a = event({ pending: true });
    const b = event({ pending: true });
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([a, b], 1, false));
    api.addScopeChangeReason.mockResolvedValueOnce({
      milestone: { id: 'id-4', handle: 'ms-4' },
      event: { ...a, pending: false, reason: 'Fine', reasonAddedByName: 'Cy Ferrow', reasonAddedAt: a.createdAt },
    });
    const { rerender } = renderScope({ milestone: detail([], 2) });
    await user.click(screen.getByRole('button', { name: 'Needs a reason (2)' }));
    await waitFor(() => expect(entries()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: `Add reason: ${a.specHandle} left the milestone` }));
    await user.type(screen.getByLabelText('Reason'), 'Fine');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    rerender({ milestone: detail([], 1) });
    expect(screen.getByRole('button', { name: 'Needs a reason (1)' })).toHaveAttribute('aria-pressed', 'true');
    expect(shown()).toEqual([a.id, b.id]);
    expect(screen.getByTestId('milestone-scope-announcer')).toHaveTextContent(`Reason added: ${a.specHandle} left the milestone.`);
  });

  it('someone else explaining it first drops it from the filtered list on the re-read', async () => {
    tagAc(AC(29));
    const user = userEvent.setup();
    const a = event({ pending: true });
    const b = event({ pending: true });
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([a, b], 1, false)).mockResolvedValueOnce(page([b], 1, false));
    api.addScopeChangeReason.mockRejectedValueOnce(new ApiError(409, 'Already has one.', SCOPE_REASON_EXISTS_CODE));
    renderScope({ milestone: detail([], 2) });
    await user.click(screen.getByRole('button', { name: 'Needs a reason (2)' }));
    await waitFor(() => expect(entries()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: `Add reason: ${a.specHandle} left the milestone` }));
    await user.type(screen.getByLabelText('Reason'), 'Mine');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));
    await waitFor(() => expect(shown()).toEqual([b.id]));
    expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 1, pageSize: 10, needsReason: true });
    expect(screen.getByTestId('milestone-scope-changes-notice')).toHaveTextContent('Someone already added a reason to that change.');
  });
});
