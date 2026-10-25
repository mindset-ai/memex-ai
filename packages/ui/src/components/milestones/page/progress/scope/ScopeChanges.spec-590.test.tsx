// spec-590 t-17 / t-25 — the In progress view's Scope changes list.
//
//   ac-8   the durable record shows: every Spec that joined or left (who, when, and the
//          reason where one was given), plus stage, rank, target, owner and assignee
//          changes; newest first, with Show more paging through the history route.
//   ac-48  a spec_joined / spec_left recorded without a reason gets "Add reason" (writers
//          only, keyboard-reachable); the reason is validated by the shared rules, sent
//          with addScopeChangeReason, and shown "added later by <name>, <when>". One that
//          already has a reason is refused (SCOPE_REASON_EXISTS_CODE): the list refreshes
//          and says someone already added one.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_MOVE_REASON_MAX, SCOPE_REASON_EXISTS_CODE } from '@memex/shared';
import { milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneHistoryEvent, MilestoneHistoryPage } from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ fetchMilestoneHistory: vi.fn(), addScopeChangeReason: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ScopeChanges } from './ScopeChanges';

// Each new fixture event is one second OLDER than the one before, so a list built in the
// order the events are made reads newest first, as the server orders it.
let seq = 0;
function event(overrides: Partial<MilestoneHistoryEvent> = {}): MilestoneHistoryEvent {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    kind: 'spec_joined',
    milestoneHandle: 'ms-4',
    specId: 'spec-id-12',
    specHandle: 'spec-12',
    fromValue: null,
    toValue: null,
    reason: null,
    actorUserId: 'u-ada',
    actorName: 'Ada Quill',
    channel: 'mcp',
    createdAt: new Date(Date.UTC(2026, 9, 21, 12, 0, 0) - seq * 1000).toISOString(),
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    // spec-593 dec-4: the server now says which changes still need a reason. These fixtures
    // stand for reason-less joins and leaves after Start, which it marks pending.
    pending: ['spec_joined', 'spec_left'].includes(overrides.kind ?? 'spec_joined') && !overrides.reason,
    specLinkable: false,
    ...overrides,
  };
}

function withHistory(events: MilestoneHistoryEvent[], remaining = 0): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    history: { events, total: events.length + remaining, remaining },
  });
}

function renderScope(milestone: MilestoneDetail, canWrite = true) {
  const onChanged = vi.fn();
  const view = render(<ScopeChanges milestone={milestone} canWrite={canWrite} onChanged={onChanged} />);
  const rerender = (next: MilestoneDetail) =>
    view.rerender(<ScopeChanges milestone={next} canWrite={canWrite} onChanged={onChanged} />);
  return { onChanged, rerender };
}

const entries = () => screen.getAllByTestId('milestone-scope-change');

function page(events: MilestoneHistoryEvent[], p: number, hasMore: boolean): MilestoneHistoryPage {
  return { events, page: p, pageSize: 10, total: 99, pageCount: hasMore ? p + 1 : p, hasMore };
}

beforeEach(() => {
  api.fetchMilestoneHistory.mockReset();
  api.addScopeChangeReason.mockReset();
});

describe('spec-590 t-17: the history as it reads (ac-8)', () => {
  it('lists the latest history newest first, as the server ordered it, with who, when and the reason', () => {
    tagAc(AC(8));
    renderScope(
      withHistory([
        event({
          kind: 'spec_left',
          specHandle: 'spec-13',
          reason: 'Moved to the autumn release',
          actorName: 'Bo Tamsin',
          createdAt: '2026-10-21T12:00:00.000Z',
        }),
        event({ kind: 'spec_joined', specHandle: 'spec-12' }),
      ]),
    );
    const list = screen.getByRole('list', { name: 'Scope changes' });
    expect(list).toHaveAttribute('data-testid', 'milestone-scope-changes');
    const [first, second] = entries();
    expect(first).toHaveAttribute('data-kind', 'spec_left');
    expect(within(first!).getByTestId('milestone-scope-change-what')).toHaveTextContent('spec-13 left the milestone');
    expect(first).toHaveTextContent('Bo Tamsin');
    const when = first!.querySelector('time');
    expect(when).toHaveAttribute('dateTime', '2026-10-21T12:00:00.000Z');
    expect(when).toHaveTextContent('21 Oct 2026');
    expect(within(first!).getByTestId('milestone-scope-change-reason')).toHaveTextContent(
      'Reason: Moved to the autumn release',
    );
    expect(within(second!).getByTestId('milestone-scope-change-what')).toHaveTextContent('spec-12 joined the milestone');
    expect(within(second!).queryByTestId('milestone-scope-change-reason')).toBeNull();
  });

  it('names every other kind it records: start, stage, rank, target, owner and assignees', () => {
    tagAc(AC(8));
    renderScope(
      withHistory([
        event({ kind: 'assignees_changed', fromValue: [{ name: 'Bo Tamsin' }], toValue: [{ name: 'Bo Tamsin' }, { name: 'Cy Ferrow' }] }),
        event({ kind: 'owner_changed', fromValue: { name: 'Ada Quill' }, toValue: { name: 'Bo Tamsin' } }),
        event({ kind: 'target_changed', fromValue: '2026-10-30', toValue: '2026-11-14' }),
        event({ kind: 'rank_changed', fromValue: { position: 3 }, toValue: { position: 1 } }),
        event({ kind: 'stage_changed', fromValue: { stage: 'plan' }, toValue: { stage: 'in_progress' } }),
        event({ kind: 'started', fromValue: { stage: 'plan' }, toValue: { stage: 'in_progress' } }),
        event({ kind: 'created', toValue: { title: 'Spring launch', tag: 'milestone::spring-launch', owner: null } }),
        event({ kind: 'spec_left', specHandle: null }),
      ]),
    );
    const what = entries().map((e) => within(e).getByTestId('milestone-scope-change-what').textContent);
    expect(what).toEqual([
      'Assignees changed from Bo Tamsin to Bo Tamsin, Cy Ferrow',
      'Owner changed from Ada Quill to Bo Tamsin',
      'Target changed from 30 Oct 2026 to 14 Nov 2026',
      'Rank changed from #3 to #1',
      'Stage changed from Plan to In progress',
      'Milestone started; the original plan was recorded',
      'Milestone created "Spring launch", tag milestone::spring-launch',
      'A deleted Spec left the milestone',
    ]);
  });

  it('says so when there is no history yet', () => {
    tagAc(AC(8));
    renderScope(withHistory([]));
    expect(screen.getByTestId('milestone-scope-changes-empty')).toHaveTextContent('No changes recorded yet.');
  });

  it('an unknown actor reads as "someone"', () => {
    tagAc(AC(8));
    renderScope(withHistory([event({ actorName: null })]));
    expect(entries()[0]).toHaveTextContent('by someone');
  });
});

describe('spec-590 t-31: Scope changes as a ruled list (item 29)', () => {
  it('is headed in the section-label style with the prototype helper line', () => {
    tagAc(AC(8));
    renderScope(withHistory([event()]));
    const heading = screen.getByRole('heading', { name: 'Scope changes' });
    expect(heading.className).toContain('uppercase');
    expect(screen.getByTestId('milestone-scope-changes-helper')).toHaveTextContent(
      'Every Spec that joined, left or moved, with who, when and why',
    );
  });

  it('is a ruled list with no outer box: each entry a row under a thin rule', () => {
    tagAc(AC(8));
    renderScope(withHistory([event(), event({ kind: 'spec_left' })]));
    const list = screen.getByTestId('milestone-scope-changes');
    expect(list.className).not.toMatch(/(^|\s)(border|rounded-lg)(\s|$)/);
    entries().forEach((e) => expect(e).toHaveClass('border-b', 'border-edge-subtle'));
  });

  it('puts the date in a narrow left column, before the sentence', () => {
    tagAc(AC(8));
    renderScope(withHistory([event({ createdAt: '2026-10-21T12:00:00.000Z' })]));
    const entry = entries()[0]!;
    const date = within(entry).getByTestId('milestone-scope-change-date');
    const when = date.querySelector('time');
    expect(when).toHaveAttribute('dateTime', '2026-10-21T12:00:00.000Z');
    expect(when).toHaveTextContent('21 Oct 2026');
    const what = within(entry).getByTestId('milestone-scope-change-what');
    expect(date.compareDocumentPosition(what) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(date.contains(what)).toBe(false);
  });

  it('sets the Spec handle in mono without changing the words historyText builds', () => {
    tagAc(AC(8));
    renderScope(withHistory([event({ kind: 'spec_left', specHandle: 'spec-13' }), event({ kind: 'target_changed', fromValue: '2026-10-30', toValue: '2026-11-14' })]));
    const [left, target] = entries().map((e) => within(e).getByTestId('milestone-scope-change-what'));
    expect(left!.textContent).toBe('spec-13 left the milestone');
    expect(within(left!).getByText('spec-13')).toHaveClass('font-mono');
    expect(target!.textContent).toBe('Target changed from 30 Oct 2026 to 14 Nov 2026');
    expect(target!.querySelector('.font-mono')).toBeNull();
  });

  it('keeps who did it, the reason, "added later by" and Add reason on the row', () => {
    tagAc(AC(8));
    tagAc(AC(48));
    renderScope(
      withHistory([
        event({
          specHandle: 'spec-14',
          reason: 'Needed for launch',
          actorName: 'Bo Tamsin',
          reasonAddedByName: 'Cy Ferrow',
          reasonAddedAt: '2026-10-22T09:00:00.000Z',
        }),
        event({ specHandle: 'spec-12', actorName: 'Ada Quill' }),
      ]),
    );
    const [given, missing] = entries();
    expect(given).toHaveTextContent('by Bo Tamsin');
    expect(within(given!).getByTestId('milestone-scope-change-reason')).toHaveTextContent('Reason: Needed for launch');
    expect(within(given!).getByTestId('milestone-scope-change-reason-added')).toHaveTextContent(
      'added later by Cy Ferrow, 22 Oct 2026',
    );
    expect(missing).toHaveTextContent('by Ada Quill');
    expect(within(missing!).getByRole('button', { name: 'Add reason: spec-12 joined the milestone' })).toBeInTheDocument();
  });
});

describe('spec-590 t-17: Show more (ac-8)', () => {
  it('pages through the history route after the latest 10, until there is no more', async () => {
    tagAc(AC(8));
    const user = userEvent.setup();
    const latest = Array.from({ length: 10 }, () => event());
    const older = Array.from({ length: 10 }, () => event({ kind: 'spec_left' }));
    const oldest = [event({ kind: 'created' })];
    api.fetchMilestoneHistory
      .mockResolvedValueOnce(page(older, 2, true))
      .mockResolvedValueOnce(page(oldest, 3, false));
    renderScope(withHistory(latest, 11));

    expect(entries()).toHaveLength(10);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 2, pageSize: 10 });
    await waitFor(() => expect(entries()).toHaveLength(20));

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 3, pageSize: 10 });
    await waitFor(() => expect(entries()).toHaveLength(21));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('never shows an entry twice when newer history pushed it onto the next page', async () => {
    tagAc(AC(8));
    const user = userEvent.setup();
    const latest = Array.from({ length: 10 }, () => event());
    const overlap = latest[9]!;
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([overlap, event({ kind: 'created' })], 2, false));
    renderScope(withHistory(latest, 2));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(entries()).toHaveLength(11));
  });

  it('keeps every entry already shown when newer history arrives after Show more', async () => {
    tagAc(AC(8));
    const user = userEvent.setup();
    const latest = Array.from({ length: 10 }, (_, i) => event({ specHandle: `spec-${100 + i}` }));
    const older = Array.from({ length: 10 }, (_, i) => event({ kind: 'spec_left', specHandle: `spec-${200 + i}` }));
    api.fetchMilestoneHistory.mockResolvedValueOnce(page(older, 2, true));
    const { rerender } = renderScope(withHistory(latest, 11));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(entries()).toHaveLength(20));

    // A newer change lands: the milestone read's latest 10 now stop at e-9, and the tenth
    // (spec-109) sits on a page that was read before it moved there.
    const newer = event({ kind: 'spec_left', specHandle: 'spec-300', createdAt: '2026-10-21T13:00:00.000Z' });
    rerender(withHistory([newer, ...latest.slice(0, 9)], 12));
    const shown = () => entries().map((e) => within(e).getByTestId('milestone-scope-change-what').textContent);
    expect(shown()).toHaveLength(21);
    expect(shown()[0]).toBe('spec-300 left the milestone');
    expect(shown()).toContain('spec-109 joined the milestone');
    expect(shown()[10]).toBe('spec-109 joined the milestone'); // still in its place, newest first
  });

  it('shows a refused page as the server said it, and keeps Show more', async () => {
    tagAc(AC(8));
    const user = userEvent.setup();
    api.fetchMilestoneHistory.mockRejectedValueOnce(new ApiError(500, 'History is unavailable for the test'));
    renderScope(withHistory([event()], 3));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByTestId('milestone-scope-changes-error')).toHaveTextContent(
      'History is unavailable for the test',
    );
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument();
  });

  it('a new history read from the server shows at the top', () => {
    tagAc(AC(8));
    const first = event({ specHandle: 'spec-12' });
    const { rerender } = renderScope(withHistory([first]));
    rerender(
      withHistory([event({ kind: 'spec_left', specHandle: 'spec-14', createdAt: '2026-10-21T13:00:00.000Z' }), first]),
    );
    expect(within(entries()[0]!).getByTestId('milestone-scope-change-what')).toHaveTextContent(
      'spec-14 left the milestone',
    );
  });
});

describe('spec-590 t-25: Add reason (ac-48)', () => {
  it('offers Add reason only on reason-less joins and leaves, and only to writers', () => {
    tagAc(AC(48));
    const history = withHistory([
      event({ kind: 'spec_joined', specHandle: 'spec-12' }),
      event({ kind: 'spec_left', specHandle: 'spec-13' }),
      event({ kind: 'spec_joined', specHandle: 'spec-14', reason: 'Already given' }),
      event({ kind: 'target_changed', fromValue: null, toValue: '2026-10-30' }),
    ]);
    renderScope(history);
    const buttons = screen.getAllByRole('button', { name: /^Add reason/ });
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Add reason: spec-12 joined the milestone',
      'Add reason: spec-13 left the milestone',
    ]);
    expect(buttons[0]).toHaveTextContent('Add reason');
  });

  it('a read-only visitor gets no Add reason', () => {
    tagAc(AC(48));
    renderScope(withHistory([event()]), false);
    expect(screen.queryByRole('button', { name: /^Add reason/ })).toBeNull();
  });

  it('is reached and sent with the keyboard; the reason is trimmed and shown "added later by"', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    const joined = event({ kind: 'spec_joined', specHandle: 'spec-12' });
    api.addScopeChangeReason.mockResolvedValueOnce({
      milestone: { id: 'id-4', handle: 'ms-4' },
      event: {
        ...joined,
        reason: 'Pulled in for the pilot',
        reasonAddedByName: 'Cy Ferrow',
        reasonAddedAt: '2026-10-22T12:00:00.000Z',
      },
    });
    const { onChanged } = renderScope(withHistory([joined]));

    const trigger = screen.getByRole('button', { name: 'Add reason: spec-12 joined the milestone' });
    while (document.activeElement !== trigger) await user.tab();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Add a reason' });
    expect(dialog).toHaveAttribute('data-testid', 'milestone-add-reason-dialog');
    const field = within(dialog).getByLabelText('Reason');
    expect(field).toHaveFocus();
    await user.type(field, '  Pulled in for the pilot  ');
    await user.click(within(dialog).getByRole('button', { name: 'Add reason' }));

    expect(api.addScopeChangeReason).toHaveBeenCalledWith('ms-4', joined.id, 'Pulled in for the pilot');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const entry = entries()[0]!;
    expect(within(entry).getByTestId('milestone-scope-change-reason')).toHaveTextContent(
      'Reason: Pulled in for the pilot',
    );
    expect(within(entry).getByTestId('milestone-scope-change-reason-added')).toHaveTextContent(
      'added later by Cy Ferrow, 22 Oct 2026',
    );
    expect(within(entry).queryByRole('button', { name: /^Add reason/ })).toBeNull();
    expect(entry).toHaveFocus(); // its Add reason button is gone, so focus lands on the entry
    expect(screen.getByTestId('milestone-scope-announcer')).toHaveTextContent(
      'Reason added: spec-12 joined the milestone.',
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows "added later by" from the history read', () => {
    tagAc(AC(48));
    renderScope(
      withHistory([
        event({
          reason: 'Needed for the pilot',
          reasonAddedByName: 'Bo Tamsin',
          reasonAddedAt: '2026-10-23T12:00:00.000Z',
        }),
      ]),
    );
    expect(screen.getByTestId('milestone-scope-change-reason-added')).toHaveTextContent(
      'added later by Bo Tamsin, 23 Oct 2026',
    );
  });

  it('refuses a blank reason, and one over the shared cap, before sending', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    renderScope(withHistory([event()]));
    await user.click(screen.getByRole('button', { name: /^Add reason/ }));
    const dialog = screen.getByRole('dialog', { name: 'Add a reason' });
    const field = within(dialog).getByLabelText('Reason');

    await user.type(field, '   ');
    await user.click(within(dialog).getByRole('button', { name: 'Add reason' }));
    const fieldError = within(dialog).getByTestId('milestone-add-reason-field-error');
    expect(fieldError).toHaveTextContent('Give a reason.');
    expect(fieldError).toHaveAttribute('role', 'alert');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();

    await user.clear(field);
    await act(async () => {
      fireInput(field as HTMLTextAreaElement, 'x'.repeat(MILESTONE_MOVE_REASON_MAX + 1));
    });
    await user.click(within(dialog).getByRole('button', { name: 'Add reason' }));
    expect(within(dialog).getByTestId('milestone-add-reason-field-error')).toHaveTextContent(
      `A reason must be at most ${MILESTONE_MOVE_REASON_MAX} characters.`,
    );
    expect(api.addScopeChangeReason).not.toHaveBeenCalled();
  });

  it('when someone already added one, it closes, re-reads the list, and says so where it is listed', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    const joined = event();
    api.addScopeChangeReason.mockRejectedValueOnce(
      new ApiError(409, 'That scope change already has a reason.', SCOPE_REASON_EXISTS_CODE),
    );
    api.fetchMilestoneHistory.mockResolvedValueOnce(
      page([{ ...joined, reason: 'Theirs', reasonAddedByName: 'Bo Tamsin', reasonAddedAt: joined.createdAt }], 1, false),
    );
    const { onChanged } = renderScope(withHistory([joined]));
    await user.click(screen.getByRole('button', { name: /^Add reason/ }));
    await user.type(screen.getByLabelText('Reason'), 'Late reason');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.fetchMilestoneHistory).toHaveBeenCalledWith('ms-4', { page: 1, pageSize: 10 });
    const notice = 'Someone already added a reason to that change. The list now shows theirs.';
    await waitFor(() => expect(screen.getByTestId('milestone-scope-changes-notice')).toHaveTextContent(notice));
    expect(screen.getByTestId('milestone-scope-announcer')).toHaveTextContent(notice);
    expect(screen.getByTestId('milestone-scope-change-reason')).toHaveTextContent('Reason: Theirs');
    expect(screen.queryByRole('button', { name: /^Add reason/ })).toBeNull();
    expect(onChanged).toHaveBeenCalled();
  });

  it('says only that a reason was already added when the change is no longer in the re-read list', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    api.addScopeChangeReason.mockRejectedValueOnce(new ApiError(409, 'Already has one.', SCOPE_REASON_EXISTS_CODE));
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([event({ kind: 'created' })], 1, false));
    renderScope(withHistory([event()]));
    await user.click(screen.getByRole('button', { name: /^Add reason/ }));
    await user.type(screen.getByLabelText('Reason'), 'Late reason');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));

    const notice = 'Someone already added a reason to that change.';
    await waitFor(() => expect(screen.getByTestId('milestone-scope-announcer')).toHaveTextContent(notice));
    expect(screen.getByTestId('milestone-scope-changes-notice').textContent).toBe(notice);
  });

  it('refreshes the pages already shown, in one read, when someone already added one', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    const latest = Array.from({ length: 10 }, () => event({ reason: 'Given' }));
    const older = event({ kind: 'spec_left', specHandle: 'spec-30' });
    api.fetchMilestoneHistory.mockResolvedValueOnce(page([older], 2, false));
    api.fetchMilestoneHistory.mockResolvedValueOnce(
      page([...latest, { ...older, reason: 'Theirs', reasonAddedByName: 'Bo Tamsin', reasonAddedAt: older.createdAt }], 1, false),
    );
    api.addScopeChangeReason.mockRejectedValueOnce(new ApiError(409, 'Already has one.', SCOPE_REASON_EXISTS_CODE));
    renderScope(withHistory(latest, 1));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(entries()).toHaveLength(11));

    await user.click(screen.getByRole('button', { name: 'Add reason: spec-30 left the milestone' }));
    await user.type(screen.getByLabelText('Reason'), 'Mine');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));

    await waitFor(() => expect(api.fetchMilestoneHistory).toHaveBeenLastCalledWith('ms-4', { page: 1, pageSize: 20 }));
    await waitFor(() =>
      expect(within(entries()[10]!).getByTestId('milestone-scope-change-reason')).toHaveTextContent('Reason: Theirs'),
    );
  });

  it('shows any other refusal in the dialog as the server said it', async () => {
    tagAc(AC(48));
    const user = userEvent.setup();
    api.addScopeChangeReason.mockRejectedValueOnce(new ApiError(400, 'A reason cannot hold control characters.'));
    renderScope(withHistory([event()]));
    await user.click(screen.getByRole('button', { name: /^Add reason/ }));
    await user.type(screen.getByLabelText('Reason'), 'Fine');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add reason' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'A reason cannot hold control characters.',
    );
  });
});

/** Set a long value in one input event (typing 501 characters one by one is slow). */
function fireInput(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
