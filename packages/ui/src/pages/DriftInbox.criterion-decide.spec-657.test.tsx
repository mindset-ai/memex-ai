// spec-657 dec-3 (ac-12) — a person settles a criterion rewrite from its Inbox row.
//
// A criterion rewrite was authorised by a decision already; the person usually only
// needs to say yes. So its row carries Accept and Reject. A Standard's rows keep
// Discuss only: changing a rule in response to drift is still a judgement, and
// spec-143 dec-3 still holds for them.
//
// Driven through the controls a person uses, not the handlers [std-45].

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DriftInbox } from './DriftInbox';
import type { DriftInboxItem } from '../api/client';

const AC_12 = 'mindset-prod/memex-building-itself/specs/spec-657/acs/ac-12';
const AC_5 = 'mindset-prod/memex-building-itself/specs/spec-657/acs/ac-5';

const ORIGINAL = 'The exporter writes one row per invoice.';
const REPLACEMENT = 'The exporter writes one row per invoice LINE ITEM.';

const addContextChip = vi.fn();
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../components/ChatContext', () => ({
  useChat: () => ({ addContextChip, sendMessage: vi.fn() }),
}));
vi.mock('../components/chat/agentPanel', () => ({ useAgentPanel: () => ({ setOpen: vi.fn() }) }));

const fetchDriftInboxMock = vi.fn();
const decideMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDriftInbox: (...args: unknown[]) => fetchDriftInboxMock(...args),
  decideCriterionRewrite: (...args: unknown[]) => decideMock(...args),
}));

function criterionItem(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return {
    commentId: 'sup-1',
    commentHandle: 'c-3',
    commentType: 'plan_revision',
    source: 'agent',
    authorName: 'Agent',
    content: 'payload',
    proposedContent: 'payload',
    proposal: { kind: 'ac-supersession', before: ORIGINAL, after: REPLACEMENT, current: ORIGINAL },
    ac: { handle: 'ac-7', kind: 'implementation', statement: ORIGINAL },
    createdAt: '2026-11-28T00:00:00Z',
    decision: null,
    section: null,
    doc: { id: 'd-9', handle: 'spec-42', title: 'The exporter', docType: 'spec', status: 'build' },
    ...overrides,
  };
}

function standardProposal(): DriftInboxItem {
  return {
    commentId: 'prop-1',
    commentHandle: 'c-5',
    commentType: 'plan_revision',
    source: 'agent',
    authorName: 'Agent',
    content: 'ops',
    proposedContent: 'ops',
    proposal: { kind: 'clause-ops', operations: [{ op: 'edit', clause: 'cl-1', before: 'a', after: 'b', current: 'a' }] },
    createdAt: '2026-11-27T00:00:00Z',
    decision: null,
    section: { id: 's-1', sectionType: 'do', title: null, content: 'a' },
    doc: { id: 'd-1', handle: 'std-1', title: 'Caching', docType: 'standard', status: 'build' },
  };
}

function standardDrift(): DriftInboxItem {
  return { ...standardProposal(), commentId: 'obs-1', commentHandle: 'c-6', commentType: 'drift', proposal: null, proposedContent: null };
}

function renderInbox() {
  return render(
    <MemoryRouter initialEntries={['/inbox/drift']}>
      <DriftInbox scope="everyone" />
    </MemoryRouter>,
  );
}

const rowFor = async (commentId: string) =>
  (await screen.findAllByTestId('drift-inbox-row')).find((r) => r.getAttribute('data-comment-id') === commentId)!;

beforeEach(() => {
  vi.clearAllMocks();
  fetchDriftInboxMock.mockReset();
  decideMock.mockReset();
});

describe('spec-657 dec-3 — Accept and Reject on a criterion-rewrite row (ac-12)', () => {
  it('a criterion row has Accept and Reject; a Standard proposal and a drift row have neither', async () => {
    tagAc(AC_12);
    tagAc(AC_5);
    fetchDriftInboxMock.mockResolvedValueOnce([criterionItem(), standardProposal(), standardDrift()]);
    renderInbox();

    const criterion = await rowFor('sup-1');
    expect(within(criterion).getByRole('button', { name: /^accept$/i })).toBeInTheDocument();
    expect(within(criterion).getByRole('button', { name: /^reject$/i })).toBeInTheDocument();
    expect(within(criterion).getByTestId('drift-discuss-button')).toBeInTheDocument();

    for (const id of ['prop-1', 'obs-1']) {
      const row = await rowFor(id);
      expect(within(row).queryByRole('button', { name: /^(accept|reject)$/i }), id).toBeNull();
      expect(within(row).getByTestId('drift-discuss-button')).toBeInTheDocument();
    }
  });

  it('Accept decides it, without focusing the agent, and the row leaves the inbox', async () => {
    tagAc(AC_12);
    tagAc(AC_5);
    fetchDriftInboxMock.mockResolvedValueOnce([criterionItem()]).mockResolvedValueOnce([]);
    decideMock.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    renderInbox();

    await user.click(within(await rowFor('sup-1')).getByRole('button', { name: /^accept$/i }));

    expect(decideMock).toHaveBeenCalledWith('sup-1', 'accept');
    expect(addContextChip).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryAllByTestId('drift-inbox-row')).toHaveLength(0));
  });

  it('Reject decides it the same way', async () => {
    tagAc(AC_12);
    fetchDriftInboxMock.mockResolvedValueOnce([criterionItem()]).mockResolvedValueOnce([]);
    decideMock.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    renderInbox();

    await user.click(within(await rowFor('sup-1')).getByRole('button', { name: /^reject$/i }));

    expect(decideMock).toHaveBeenCalledWith('sup-1', 'reject');
    await waitFor(() => expect(screen.queryAllByTestId('drift-inbox-row')).toHaveLength(0));
  });

  it("a refusal is shown on the row in the server's words, and the row stays", async () => {
    tagAc(AC_12);
    fetchDriftInboxMock.mockResolvedValueOnce([criterionItem()]);
    decideMock.mockRejectedValueOnce(new Error('This criterion changed after the supersession was proposed.'));
    const user = userEvent.setup();
    renderInbox();

    const row = await rowFor('sup-1');
    await user.click(within(row).getByRole('button', { name: /^accept$/i }));

    expect(await within(row).findByRole('alert')).toHaveTextContent('This criterion changed after the supersession was proposed.');
    expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(1);
    // Buttons usable again for a retry or a Reject.
    expect(within(row).getByRole('button', { name: /^accept$/i })).toBeEnabled();
  });

  it('a cross-Spec proposal awaiting the other Spec shows no buttons on this view', async () => {
    tagAc(AC_12);
    fetchDriftInboxMock.mockResolvedValueOnce([
      criterionItem({ awaitingOtherSpec: true, cause: { crossSpec: true, specHandle: 'spec-1', decisionHandle: 'dec-1' } } as Partial<DriftInboxItem>),
    ]);
    renderInbox();
    const row = await rowFor('sup-1');
    expect(within(row).queryByRole('button', { name: /^(accept|reject)$/i })).toBeNull();
  });
});
