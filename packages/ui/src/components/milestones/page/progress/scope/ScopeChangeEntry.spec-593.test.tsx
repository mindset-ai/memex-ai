// spec-593 (dec-4, dec-6; Design & UX § Scope changes list) — one Scope changes entry:
//
//   ac-15  the Spec handle links to the Spec's page (std-10 path) while the Spec is still a
//          document in this Memex (`specLinkable`), with or without a reason; plain text when
//          it moved to another Memex or was deleted. An archived Spec still links.
//   ac-16  "Reason needed" and Add reason show only on entries the server marks `pending`;
//          a reason-less entry that is not pending shows neither.
//   ac-28  a reason given over MCP reads "added later by <name>, from a coding agent, <date>";
//          one given on the web "added later by <name>, <date>"; no channel reads as before.
//   ac-3   (scope) every entry leads to the Spec that changed; a change needing a reason
//          offers Add reason.
// Made-up people (std-31).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneHistoryEvent } from '../../../../../api/milestones';
import { ScopeChangeEntry } from './ScopeChangeEntry';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

const event = (overrides: Partial<MilestoneHistoryEvent> = {}): MilestoneHistoryEvent => ({
  id: 'e-1',
  kind: 'spec_left',
  milestoneHandle: 'ms-7',
  specId: 'spec-id-12',
  specHandle: 'spec-12',
  fromValue: null,
  toValue: null,
  reason: null,
  actorUserId: 'u-1',
  actorName: 'Mira Holt',
  channel: 'rest_ui',
  createdAt: '2026-10-14T09:30:00.000Z',
  reasonAddedByName: null,
  reasonAddedAt: null,
  reasonAddedChannel: null,
  pending: false,
  specLinkable: true,
  ...overrides,
});

function renderEntry(e: MilestoneHistoryEvent, canWrite = true) {
  const onAddReason = vi.fn();
  render(
    <MemoryRouter>
      <ul>
        <ScopeChangeEntry event={e} canWrite={canWrite} onAddReason={onAddReason} />
      </ul>
    </MemoryRouter>,
  );
  return { onAddReason, entry: screen.getByTestId('milestone-scope-change') };
}

describe('spec-593 ac-15: the entry links to the Spec that changed', () => {
  it.each<MilestoneHistoryEvent['kind']>(['spec_joined', 'spec_left', 'spec_archived', 'spec_restored'])(
    'a %s entry links its handle to the Spec page while the Spec is in this Memex',
    (kind) => {
      tagAc(AC(15));
      tagAc(AC(3));
      const { entry } = renderEntry(event({ kind }));
      const link = within(entry).getByRole('link', { name: 'spec-12' });
      expect(link.getAttribute('href')).toMatch(/\/specs\/spec-12$/);
      expect(link).toHaveClass('font-mono');
      // The words are still historyText's, unchanged.
      expect(within(entry).getByTestId('milestone-scope-change-what').textContent).toMatch(/^spec-12 /);
    },
  );

  it('links with a reason as well as without one', () => {
    tagAc(AC(15));
    const { entry } = renderEntry(event({ reason: 'Moved to the next release' }));
    expect(within(entry).getByRole('link', { name: 'spec-12' })).toBeInTheDocument();
  });

  it('an archived Spec still links: its page shows it archived', () => {
    tagAc(AC(15));
    const { entry } = renderEntry(event({ kind: 'spec_archived', reason: 'Superseded' }));
    expect(within(entry).getByRole('link', { name: 'spec-12' })).toBeInTheDocument();
  });

  it('is plain text when the Spec moved to another Memex, and never asks for a reason there', () => {
    tagAc(AC(15));
    tagAc(AC(16));
    const { entry } = renderEntry(
      event({ kind: 'spec_left', reason: 'moved to another Memex', specLinkable: false, pending: false }),
    );
    expect(within(entry).queryByRole('link')).toBeNull();
    expect(within(entry).getByText('spec-12')).toHaveClass('font-mono');
    expect(within(entry).queryByTestId('milestone-scope-change-reason-needed')).toBeNull();
    expect(within(entry).queryByRole('button', { name: /^Add reason/ })).toBeNull();
  });

  it('is plain text when the Spec was deleted', () => {
    tagAc(AC(15));
    const { entry } = renderEntry(event({ specId: null, specLinkable: false }));
    expect(within(entry).queryByRole('link')).toBeNull();
    expect(within(entry).getByTestId('milestone-scope-change-what')).toHaveTextContent('spec-12 left the milestone');
  });

  it('an entry naming no Spec has no link', () => {
    tagAc(AC(15));
    const { entry } = renderEntry(
      event({ kind: 'target_changed', specId: null, specHandle: null, specLinkable: false, fromValue: null, toValue: '2026-10-30' }),
    );
    expect(within(entry).queryByRole('link')).toBeNull();
  });
});

describe('spec-593 ac-16: "Reason needed" and Add reason only when the server says pending', () => {
  it('a pending entry shows "Reason needed" in muted warn text under the sentence, and Add reason', async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const user = userEvent.setup();
    const e = event({ pending: true });
    const { entry, onAddReason } = renderEntry(e);
    const needed = within(entry).getByTestId('milestone-scope-change-reason-needed');
    expect(needed).toHaveTextContent(/^Reason needed$/);
    expect(needed.className).toContain('text-status-warning-text');
    const what = within(entry).getByTestId('milestone-scope-change-what');
    expect(what.compareDocumentPosition(needed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(entry).getByRole('button', { name: 'Add reason: spec-12 left the milestone' }));
    expect(onAddReason).toHaveBeenCalledWith(e, 'spec-12 left the milestone');
  });

  it('an archive that is pending keeps its words and gains Add reason', () => {
    tagAc(AC(16));
    const { entry } = renderEntry(event({ kind: 'spec_archived', pending: true }));
    expect(within(entry).getByTestId('milestone-scope-change-what')).toHaveTextContent('spec-12 archived');
    expect(within(entry).getByRole('button', { name: 'Add reason: spec-12 archived' })).toBeInTheDocument();
  });

  it.each([
    ['a leave before Start', event({ kind: 'spec_left' })],
    ['a leave cancelled by a rejoin', event({ kind: 'spec_left', id: 'e-left' })],
    ['the join side of a move', event({ kind: 'spec_joined' })],
  ])('%s, reason-less but not pending, shows neither', (_label, e) => {
    tagAc(AC(16));
    const { entry } = renderEntry(e);
    expect(within(entry).queryByTestId('milestone-scope-change-reason-needed')).toBeNull();
    expect(within(entry).queryByRole('button', { name: /^Add reason/ })).toBeNull();
  });

  it('a read-only visitor still sees "Reason needed", without the button', () => {
    tagAc(AC(16));
    const { entry } = renderEntry(event({ pending: true }), false);
    expect(within(entry).getByTestId('milestone-scope-change-reason-needed')).toBeInTheDocument();
    expect(within(entry).queryByRole('button', { name: /^Add reason/ })).toBeNull();
  });

  it('an entry that has its reason asks for none, even on a stale pending copy', () => {
    tagAc(AC(16));
    const { entry } = renderEntry(event({ pending: true, reason: 'Given just now' }));
    expect(within(entry).queryByTestId('milestone-scope-change-reason-needed')).toBeNull();
    expect(within(entry).queryByRole('button', { name: /^Add reason/ })).toBeNull();
  });
});

describe('spec-593 ac-28: who gave the reason, and from where', () => {
  const given = (reasonAddedChannel: string | null) =>
    event({
      reason: 'Needed for the pilot',
      reasonAddedByName: 'Rowan Vale',
      reasonAddedAt: '2026-10-24T12:00:00.000Z',
      reasonAddedChannel,
    });

  it('a reason given over MCP says it came from a coding agent', () => {
    tagAc(AC(28));
    renderEntry(given('mcp'));
    expect(screen.getByTestId('milestone-scope-change-reason-added').textContent).toBe(
      'added later by Rowan Vale, from a coding agent, 24 Oct 2026',
    );
  });

  it('a reason given through Add reason on the web reads as before', () => {
    tagAc(AC(28));
    renderEntry(given('rest_ui'));
    expect(screen.getByTestId('milestone-scope-change-reason-added').textContent).toBe(
      'added later by Rowan Vale, 24 Oct 2026',
    );
  });

  it('an older reason with no channel recorded reads as before', () => {
    tagAc(AC(28));
    renderEntry(given(null));
    expect(screen.getByTestId('milestone-scope-change-reason-added').textContent).toBe(
      'added later by Rowan Vale, 24 Oct 2026',
    );
  });

  it("is read from the reason's own channel, never the change's", () => {
    tagAc(AC(28));
    renderEntry({ ...given('rest_ui'), channel: 'mcp' });
    expect(screen.getByTestId('milestone-scope-change-reason-added')).not.toHaveTextContent('coding agent');
  });

  it('names no MCP tool or instruction on the web (std-34)', () => {
    tagAc(AC(28));
    const { entry } = renderEntry(given('mcp'));
    expect(entry.textContent).not.toMatch(/MCP|milestone\(|verb/);
  });
});
