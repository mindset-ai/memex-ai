import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DriftInbox } from './DriftInbox';
import { useAgentPanel } from '../components/chat/agentPanel';
import type { DriftInboxItem } from '../api/client';

// spec-143 dec-2: two explicit Drift Inbox row types.
const AC_TWO_ROW_TYPES =
  'mindset-prod/memex-building-itself/specs/spec-143/acs/ac-8';
const AC_NORMALIZED_PROPOSAL =
  'mindset-prod/memex-building-itself/specs/spec-143/acs/ac-9';
const AC_SCOPE_RENDER =
  'mindset-prod/memex-building-itself/specs/spec-143/acs/ac-2';
// spec-143 dec-3: no row buttons; clicking a row focuses the agent via a chip.
const AC_CLICK_FOCUS =
  'mindset-prod/memex-building-itself/specs/spec-143/acs/ac-10';
const AC_SCOPE_NO_BUTTONS =
  'mindset-prod/memex-building-itself/specs/spec-143/acs/ac-4';

vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: () => {},
}));

const mockAddContextChip = vi.fn();
const mockSendMessage = vi.fn();
const mockEnterDriftMode = vi.fn();
const mockExitDriftMode = vi.fn();
// spec-143 t-4 (dec-6) / spec-389 (dec-1): the inbox mounts the
// OpeningDriftController, which reads these drift-mode methods off useChat — stub
// them so the page renders without a real ChatProvider. The agent now opens with a
// static intro (no opening LLM turn), so there is no startDriftOpeningTurn.
vi.mock('../components/ChatContext', () => ({
  useChat: () => ({
    addContextChip: mockAddContextChip,
    sendMessage: mockSendMessage,
    enterDriftMode: mockEnterDriftMode,
    exitDriftMode: mockExitDriftMode,
    isDriftMode: true,
  }),
}));

const fetchDriftInboxMock = vi.fn();
const resolveCommentMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDriftInbox: (...args: unknown[]) => fetchDriftInboxMock(...args),
  resolveComment: (...args: unknown[]) => resolveCommentMock(...args),
}));

function driftItem(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return {
    commentId: 'c-1',
    commentHandle: 'c-1',
    commentType: 'drift',
    source: 'agent',
    authorName: 'Agent',
    content: 'Repo no longer does X.',
    proposedContent: null,
    createdAt: '2025-01-01T00:00:00Z',
    decision: {
      handle: 'dec-4',
      title: 'Domain auto-join requires explicit consent',
      specHandle: 'spec-9',
    },
    section: { id: 's-1', sectionType: 'do', title: null, content: 'Always X.' },
    doc: {
      id: 'd-1',
      handle: 'std-100',
      title: 'Caching standard',
      docType: 'standard',
      status: 'build',
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DriftInbox', () => {
  it('links every row to a Standard (/standards/:handle) — drift is standards-only (b-63)', async () => {
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem()]);

    render(
      <MemoryRouter initialEntries={['/drift']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );

    const handleLink = await screen.findByText('std-100');
    expect(handleLink).toHaveAttribute('href', '/standards/std-100');
    // No filter chip without ?doc, and the API is called unfiltered.
    expect(screen.queryByTestId('drift-filter-chip')).not.toBeInTheDocument();
    // The load carries only its abort signal: no `doc`.
    expect(fetchDriftInboxMock).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
  });

  it('passes ?doc=std-N to the API and shows a clearable filter chip (b-63)', async () => {
    fetchDriftInboxMock.mockResolvedValue([driftItem()]);

    render(
      <MemoryRouter initialEntries={['/drift?doc=std-100']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );

    // 'std-100' appears both in the chip and the row handle link, so query the
    // chip by testid rather than by ambiguous text.
    const chip = await screen.findByTestId('drift-filter-chip');
    expect(chip).toHaveTextContent('std-100');
    expect(fetchDriftInboxMock).toHaveBeenCalledWith({ doc: 'std-100', signal: expect.any(AbortSignal) });
  });

});

// Regression: a no-standards / no-drift workspace (e.g. a personal Memex) must
// resolve `loading` and land on a clear non-spinner state — never hang on the
// spinner. Covers both the empty-success path and the rejected-fetch fallback.
describe('DriftInbox — loading always resolves to a non-spinner state', () => {
  it('an empty inbox resolves loading and shows the empty state (no perpetual spinner)', async () => {
    fetchDriftInboxMock.mockResolvedValueOnce([]);
    render(
      <MemoryRouter initialEntries={['/drift']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('drift-empty-state')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    // spec-669 dec-8: one plain line.
    expect(screen.getByText('No open drift.')).toBeInTheDocument();
  });

  it('a rejected fetch resolves loading and shows a non-spinner error state (not an infinite spinner, not the "all clear" empty state)', async () => {
    fetchDriftInboxMock.mockRejectedValueOnce(new Error('Request failed: 500'));
    render(
      <MemoryRouter initialEntries={['/drift']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Request failed: 500')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading...')).not.toBeInTheDocument());
    expect(screen.queryByTestId('drift-empty-state')).not.toBeInTheDocument();
  });
});

// spec-669 dec-8: the web app identifies drift; the coding agent resolves it.
const SPEC669 = 'mindset-prod/memex-building-itself/specs/spec-669/acs';
const AC21 = `${SPEC669}/ac-21`;
const AC22 = `${SPEC669}/ac-22`;
const AC23 = `${SPEC669}/ac-23`;
const AC28 = `${SPEC669}/ac-28`;

function proposalItem(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return driftItem({
    commentId: 'p-1',
    commentHandle: 'c-2',
    commentType: 'plan_revision',
    kind: 'rule_change',
    reason: 'The rule says the same in fewer words.',
    content: '**Proposed change to section [do]** — 1 edit',
    proposedContent: 'x',
    proposal: {
      kind: 'clause-ops',
      operations: [{ op: 'edit', clause: 'cl-3', before: 'Always X.', after: 'Do X.', current: 'Always X.' }],
    },
    decision: null,
    ...overrides,
  });
}

function criterionItem(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return driftItem({
    commentId: 'a-1',
    commentHandle: 'c-5',
    commentType: 'plan_revision',
    kind: 'criterion_rewrite',
    reason: 'Caching was dropped for freshness.',
    content: '**Proposed supersession** — replace',
    proposedContent: 'x',
    proposal: { kind: 'ac-supersession', before: 'Rows are cached.', after: 'Rows are not cached.', current: 'Rows are cached.' },
    ac: { handle: 'ac-7', kind: 'scope', statement: 'Rows are cached.', tests: [] },
    cause: { specHandle: 'spec-42', decisionHandle: 'dec-1', crossSpec: false },
    awaitingOtherSpec: false,
    decision: null,
    doc: { id: 'd-9', handle: 'spec-42', title: 'The exporter', docType: 'spec', status: 'build' },
    ...overrides,
  });
}

// After userEvent.setup(), which installs its own clipboard stub.
function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

function mountInbox(path = '/acme/main/inbox?tab=drift', scope: 'me' | 'everyone' = 'everyone') {
  window.history.pushState({}, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DriftInbox scope={scope} />
    </MemoryRouter>,
  );
}

describe('spec-669 ac-21: each item is one line, with its detail behind a chevron', () => {
  it('shows the kind, what it concerns and the reason, and keeps the detail closed', async () => {
    tagAc(AC21);
    fetchDriftInboxMock.mockResolvedValueOnce([
      driftItem({ kind: 'drift', reason: 'The upload handler returns 403 where the rule says 404.' }),
    ]);
    mountInbox();
    const row = await screen.findByTestId('drift-inbox-row');
    expect(within(row).getByTestId('drift-kind')).toHaveTextContent('Drift report');
    expect(within(row).getByTestId('drift-target')).toHaveTextContent('std-100');
    expect(within(row).getByTestId('drift-reason')).toHaveTextContent(
      'The upload handler returns 403 where the rule says 404.',
    );
    expect(row).toHaveAttribute('data-expanded', 'false');
    expect(within(row).queryByTestId('drift-row-detail')).toBeNull();
    // The body is detail, not the line.
    expect(row.textContent).not.toContain('Repo no longer does X.');
  });

  it('names each kind in the same three words', async () => {
    tagAc(AC21);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem({ kind: 'drift' }), proposalItem(), criterionItem()]);
    mountInbox();
    const kinds = (await screen.findAllByTestId('drift-kind')).map((el) => el.textContent);
    expect(kinds).toEqual(['Drift report', 'Rule change', 'Criterion change']);
    expect(screen.getAllByTestId('drift-target')[2]).toHaveTextContent('ac-7 on spec-42');
  });

  it('the chevron opens the precise detail; the row toggles it too', async () => {
    tagAc(AC21);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem({ kind: 'drift' })]);
    const user = userEvent.setup();
    mountInbox();
    const row = await screen.findByTestId('drift-inbox-row');
    const chevron = within(row).getByTestId('drift-row-chevron');
    expect(chevron).toHaveAttribute('aria-expanded', 'false');

    await user.click(chevron);
    expect(chevron).toHaveAttribute('aria-expanded', 'true');
    const detail = within(row).getByTestId('drift-row-detail');
    expect(detail).toHaveTextContent('Repo no longer does X.');
    expect(within(detail).getByTestId('drift-decision-link')).toHaveAttribute(
      'href',
      '/acme/main/specs/spec-9/decisions/dec-4',
    );

    // A click on the line closes it again.
    await user.click(within(row).getByTestId('drift-reason'));
    expect(within(row).queryByTestId('drift-row-detail')).toBeNull();
  });

  it('a link inside the row does not toggle it', async () => {
    tagAc(AC21);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem()]);
    const user = userEvent.setup();
    mountInbox('/drift');
    const row = await screen.findByTestId('drift-inbox-row');
    await user.click(within(row).getByText('std-100'));
    expect(row).toHaveAttribute('data-expanded', 'false');
  });

  it('falls back to the body when an item has no reason', async () => {
    tagAc(AC21);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem({ reason: undefined, content: 'First line.\nSecond.' })]);
    mountInbox();
    expect(await screen.findByTestId('drift-reason')).toHaveTextContent('First line.');
  });
});

describe('spec-669 ac-22: resolving is a prompt for the coding agent', () => {
  // spec-697: each prompt is one line naming the item by its handles; Memex serves the
  // agent the rest (the reason, both ways out, change nothing until the person chooses).
  it('each row offers a one-line prompt naming the item and what it concerns', async () => {
    tagAc(AC22);
    fetchDriftInboxMock.mockResolvedValueOnce([
      driftItem({
        kind: 'drift',
        reason: 'The handler returns 403.',
        section: { id: 's-1', sectionType: 'do', title: 'Hide what you cannot see', content: 'x' },
      }),
    ]);
    const user = userEvent.setup();
    const writeText = stubClipboard();
    mountInbox();
    const row = await screen.findByTestId('drift-inbox-row');
    await user.click(within(within(row).getByTestId('drift-copy-prompt')).getByRole('button', { name: 'Ask your agent to resolve this' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const line = writeText.mock.calls[0][0] as string;
    expect(line).toMatch(/^Help me resolve the drift flagged on std-100( \S+\/acme\/main\/standards\/std-100)? \(c-1\)$/);
    expect(await screen.findByTestId('copy-prompt-line')).toHaveTextContent(line);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Copying the prompt does not toggle the row.
    expect(row).toHaveAttribute('data-expanded', 'false');
  });

  it('a criterion change names the criterion on its Spec, not a Standard', async () => {
    tagAc(AC22);
    fetchDriftInboxMock.mockResolvedValueOnce([criterionItem()]);
    const user = userEvent.setup();
    const writeText = stubClipboard();
    mountInbox();
    const row = await screen.findByTestId('drift-inbox-row');
    await user.click(within(within(row).getByTestId('drift-copy-prompt')).getByRole('button'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toMatch(/^Help me resolve the drift flagged on ac-7 on spec-42( \S+\/acme\/main\/specs\/spec-42)? \(c-5\)$/);
  });

  it('the queue offers one prompt for everything it is showing, naming the Memex and the filtered document', async () => {
    tagAc(AC22);
    fetchDriftInboxMock.mockResolvedValue([driftItem({ kind: 'drift' }), proposalItem()]);
    const user = userEvent.setup();
    const writeText = stubClipboard();
    mountInbox('/acme/main/inbox?tab=drift&doc=std-100&kind=rule_change');
    await screen.findAllByTestId('drift-inbox-row');
    await user.click(within(screen.getByTestId('drift-work-through-all')).getByRole('button'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Walk me through the open drift in acme/main on std-100'));
  });
});

describe('spec-669 ac-23: no control in the web app resolves an item', () => {
  it('no row carries Accept, Reject, Resolve or Apply; Discuss stays beside the copy prompt', async () => {
    tagAc(AC23);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem({ kind: 'drift' }), proposalItem(), criterionItem()]);
    const user = userEvent.setup();
    mountInbox();
    const rows = await screen.findAllByTestId('drift-inbox-row');
    for (const chevron of screen.getAllByTestId('drift-row-chevron')) await user.click(chevron);
    for (const name of [/^accept/i, /^reject/i, /^resolve/i, /^apply/i]) {
      expect(screen.queryAllByRole('button', { name })).toEqual([]);
    }
    for (const row of rows) {
      expect(within(row).getByTestId('drift-copy-prompt')).toBeInTheDocument();
      expect(within(row).getByTestId('drift-discuss-button')).toHaveTextContent('Discuss');
    }
  });

  it('Discuss focuses the drift agent on the item and opens the conversation, without "#N"', async () => {
    tagAc(AC23);
    tagAc(AC_CLICK_FOCUS);
    fetchDriftInboxMock.mockResolvedValueOnce([proposalItem()]);
    const user = userEvent.setup();
    mountInbox();
    await user.click(await screen.findByTestId('drift-discuss-button'));
    expect(mockAddContextChip).toHaveBeenCalledWith({
      type: 'drift_item',
      id: 'p-1',
      label: 'Rule change c-2 on std-100 — Caching standard',
    });
    expect(mockSendMessage).toHaveBeenCalledWith(expect.stringContaining('rule change c-2 on std-100'));
    expect(mockSendMessage.mock.calls[0]![0]).not.toMatch(/#\d/);
  });

  it('a row click opens its detail and does not focus the agent', async () => {
    tagAc(AC23);
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem()]);
    const user = userEvent.setup();
    mountInbox();
    await user.click(await screen.findByTestId('drift-reason'));
    expect(mockAddContextChip).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId('drift-inbox-row')).toHaveAttribute('data-expanded', 'true');
  });
});

describe('spec-669 ac-28: a light filter by kind, with counts', () => {
  it('counts each kind and narrows the list to one, kept in the address', async () => {
    tagAc(AC28);
    fetchDriftInboxMock.mockResolvedValue([
      driftItem({ commentId: 'd1', kind: 'drift' }),
      driftItem({ commentId: 'd2', kind: 'drift' }),
      proposalItem(),
      criterionItem(),
    ]);
    const user = userEvent.setup();
    mountInbox();
    await screen.findAllByTestId('drift-inbox-row');
    expect(screen.getByTestId('drift-kind-all')).toHaveTextContent('All 4');
    expect(screen.getByTestId('drift-kind-drift')).toHaveTextContent('Drift reports 2');
    expect(screen.getByTestId('drift-kind-rule_change')).toHaveTextContent('Rule changes 1');
    expect(screen.getByTestId('drift-kind-criterion_rewrite')).toHaveTextContent('Criterion changes 1');

    await user.click(screen.getByTestId('drift-kind-drift'));
    expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(2);
    expect(screen.getByTestId('drift-kind-drift')).toHaveAttribute('aria-pressed', 'true');
    // The server is not asked again: the kinds are counted from the rows on screen.
    expect(fetchDriftInboxMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('drift-kind-all'));
    expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(4);
  });

  it('Assigned to me with nothing offers Everyone with its count', async () => {
    tagAc(AC28);
    fetchDriftInboxMock.mockResolvedValueOnce([]);
    const onShowEveryone = vi.fn();
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/inbox']}>
        <DriftInbox scope="me" openCount={7} onShowEveryone={onShowEveryone} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('drift-show-everyone')).toHaveTextContent('(7)');
    await user.click(screen.getByTestId('drift-show-everyone'));
    expect(onShowEveryone).toHaveBeenCalledTimes(1);
  });
});

describe('DriftInbox — deep-link to a specific drift (?drift=<commentId>)', () => {
  it('scrolls the matching row into view and highlights it; other rows are not highlighted', async () => {
    const scrollSpy = vi.fn();
    // jsdom does not implement Element.scrollIntoView — stub it, restore after.
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      fetchDriftInboxMock.mockResolvedValue([
        driftItem({ commentId: 'drift-c-41', commentHandle: 'c-41' }),
        driftItem({ commentId: 'drift-c-42', commentHandle: 'c-42' }),
      ]);

      render(
        <MemoryRouter initialEntries={['/drift?doc=std-100&drift=drift-c-42']}>
          <DriftInbox scope="everyone" />
        </MemoryRouter>,
      );

      await screen.findAllByTestId('drift-inbox-row');

      // The targeted row gets the transient highlight, and (spec-669 dec-8) opens.
      await waitFor(() => {
        const target = document.querySelector('[data-comment-id="drift-c-42"]');
        expect(target).toHaveAttribute('data-highlighted', 'true');
        expect(target).toHaveAttribute('data-expanded', 'true');
      });
      // …and it was scrolled into view.
      expect(scrollSpy).toHaveBeenCalled();
      // The non-targeted row is left alone.
      const other = document.querySelector('[data-comment-id="drift-c-41"]');
      expect(other).not.toHaveAttribute('data-highlighted');
      expect(other).toHaveAttribute('data-expanded', 'false');
    } finally {
      Element.prototype.scrollIntoView = originalScroll;
    }
  });

  it('does nothing (no highlight) when the drift id matches no row — never crashes', async () => {
    const scrollSpy = vi.fn();
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      fetchDriftInboxMock.mockResolvedValue([
        driftItem({ commentId: 'drift-c-41', commentHandle: 'c-41' }),
      ]);

      render(
        <MemoryRouter initialEntries={['/drift?drift=does-not-exist']}>
          <DriftInbox scope="everyone" />
        </MemoryRouter>,
      );

      await screen.findAllByTestId('drift-inbox-row');
      // No row is highlighted and no scroll happened.
      expect(document.querySelector('[data-highlighted="true"]')).toBeNull();
      expect(scrollSpy).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScroll;
    }
  });
});

// spec-648: the Drift tab of the Inbox. Its scope is handed in by the Inbox; the drift
// agent's panel starts closed, so focusing the agent on an item opens it.
describe('DriftInbox — the Inbox Drift tab (spec-648)', () => {
  const AC_MINE = 'mindset-prod/memex-building-itself/specs/spec-648/acs/ac-6';
  const AC_PANEL = 'mindset-prod/memex-building-itself/specs/spec-648/acs/ac-2';

  it('Assigned to me asks the server for the caller\'s items only', async () => {
    tagAc(AC_MINE);
    fetchDriftInboxMock.mockResolvedValueOnce([]);
    render(
      <MemoryRouter initialEntries={['/inbox']}>
        <DriftInbox scope="me" />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('drift-empty-state')).toHaveTextContent(/assigned to you/);
    expect(fetchDriftInboxMock).toHaveBeenCalledWith({ assignee: 'me', signal: expect.any(AbortSignal) });
  });

  it('Discuss opens the drift agent panel and keeps the std-38 focus + handoff message', async () => {
    tagAc(AC_PANEL);
    const panel = renderHook(() => useAgentPanel('drift'));
    act(() => panel.result.current.setOpen(false));
    fetchDriftInboxMock.mockResolvedValueOnce([driftItem()]);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/inbox']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );
    await user.click(await screen.findByTestId('drift-discuss-button'));
    panel.rerender();
    expect(panel.result.current.open).toBe(true);
    expect(mockAddContextChip).toHaveBeenCalledWith(expect.objectContaining({ type: 'drift_item' }));
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
  });
});
