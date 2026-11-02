// spec-608 t-7 (dec-1, dec-2, dec-4) — Scope changes covers AC removals and need edits as
// well as Specs:
//
//   ac-1   "ac-N was removed", by whom, and the reason: the removal is on the record.
//   ac-16  the removal shows in Scope changes after Start (with its sub-line on the page).
//   ac-11  (list half) a need edit after Start reads "Need edited: <section>", with "Reason
//          needed" and Add reason while the server marks it pending; Add reason answers it
//          through the same reason route a Spec's change uses, by the event's id.
//
// The helper line is "Every change since Start, with who, when and why". Made-up people
// (std-31).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

const api = vi.hoisted(() => ({ fetchMilestoneHistory: vi.fn(), addScopeChangeReason: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ScopeChanges } from './ScopeChanges';

let seq = 0;
function event(overrides: Partial<MilestoneHistoryEvent> = {}): MilestoneHistoryEvent {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    kind: 'spec_left',
    milestoneHandle: 'ms-4',
    specId: null,
    specHandle: null,
    fromValue: null,
    toValue: null,
    reason: null,
    actorUserId: 'u-ada',
    actorName: 'Ada Quill',
    channel: 'rest_ui',
    createdAt: new Date(Date.UTC(2026, 10, 2, 12, 0, 0) - seq * 1000).toISOString(),
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    pending: false,
    specLinkable: false,
    ...overrides,
  };
}

const acRemoved = (ac: string, reason: string | null) =>
  event({
    kind: 'ac_removed',
    fromValue: { ac, seq: Number(ac.slice(3)), statement: 'Old words', acceptedBy: null, acceptedAt: null, exception: null, note: null },
    toValue: { ac, seq: Number(ac.slice(3)), status: 'removed' },
    reason,
  });

const needEdited = (title: string, pending: boolean) =>
  event({ kind: 'need_edited', toValue: { sectionId: `sec-${seq}`, title, action: 'updated' }, pending });

function renderScope(events: MilestoneHistoryEvent[], pendingReasonCount = 0) {
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <ScopeChanges
        milestone={milestoneDetail({
          stage: 'in_progress',
          startedAt: '2026-10-29T09:00:00.000Z',
          pendingReasonCount,
          history: { events, total: events.length, remaining: 0 },
        })}
        canWrite
        onChanged={onChanged}
      />
    </MemoryRouter>,
  );
  return { onChanged };
}

const entries = () => screen.getAllByTestId('milestone-scope-change');

beforeEach(() => {
  api.fetchMilestoneHistory.mockReset();
  api.addScopeChangeReason.mockReset();
});

describe('Scope changes: AC removals (ac-1, ac-16)', () => {
  it('reads "ac-N was removed" with who and the reason, the handle in mono', () => {
    tagAc(AC(1));
    tagAc(AC(16));
    renderScope([acRemoved('ac-11', 'Moved to phase 2 with its Specs')]);
    const [entry] = entries();
    expect(entry).toHaveAttribute('data-kind', 'ac_removed');
    const what = within(entry!).getByTestId('milestone-scope-change-what');
    expect(what).toHaveTextContent(/^ac-11 was removed$/);
    expect(within(what).getByText('ac-11')).toHaveClass('font-mono');
    expect(entry).toHaveTextContent('by Ada Quill');
    expect(within(entry!).getByTestId('milestone-scope-change-reason')).toHaveTextContent(
      'Reason: Moved to phase 2 with its Specs',
    );
    expect(within(entry!).queryByTestId('milestone-scope-change-reason-needed')).toBeNull();
  });
});

describe('Scope changes: need edits (ac-11)', () => {
  it('reads "Need edited: <section>", with Reason needed and Add reason while pending', () => {
    tagAc(AC(11));
    renderScope([needEdited("Who it's for", true), needEdited('Out of scope', false)], 1);
    const [pending, explained] = entries();
    expect(within(pending!).getByTestId('milestone-scope-change-what')).toHaveTextContent("Need edited: Who it's for");
    expect(within(pending!).getByTestId('milestone-scope-change-reason-needed')).toHaveTextContent('Reason needed');
    expect(within(pending!).getByRole('button', { name: "Add reason: Need edited: Who it's for" })).toBeInTheDocument();
    expect(within(explained!).getByTestId('milestone-scope-change-what')).toHaveTextContent('Need edited: Out of scope');
    expect(within(explained!).queryByRole('button', { name: /Add reason/ })).toBeNull();
  });

  it('answers a pending need edit through the reason route, by its event id', async () => {
    tagAc(AC(11));
    const edit = needEdited("Who it's for", true);
    api.addScopeChangeReason.mockResolvedValue({
      event: { ...edit, reason: 'Clarified the audience', pending: false, reasonAddedByName: 'Ada Quill', reasonAddedAt: edit.createdAt },
    });
    const user = userEvent.setup();
    const { onChanged } = renderScope([edit], 1);
    await user.click(screen.getByRole('button', { name: "Add reason: Need edited: Who it's for" }));
    const dialog = screen.getByTestId('milestone-add-reason-dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Clarified the audience');
    await user.click(within(dialog).getByRole('button', { name: /Add reason/ }));
    await waitFor(() => expect(api.addScopeChangeReason).toHaveBeenCalledWith('ms-4', edit.id, 'Clarified the audience'));
    expect(onChanged).toHaveBeenCalled();
    expect(within(entries()[0]!).getByTestId('milestone-scope-change-reason')).toHaveTextContent('Reason: Clarified the audience');
  });
});

describe('Scope changes: the helper', () => {
  it('says the list covers every change since Start', () => {
    tagAc(AC(16));
    renderScope([acRemoved('ac-2', 'Done elsewhere')]);
    expect(screen.getByTestId('milestone-scope-changes-helper')).toHaveTextContent(
      /^Every change since Start, with who, when and why$/,
    );
  });
});
