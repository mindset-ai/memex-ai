import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DriftInboxItem } from '../api/client';

// spec-605 t-8.
//   ac-28  each Drift page row names its assignee, or says it is unassigned
//   ac-29  the page reloads only on a live change that can alter the inbox
//
// Mounted with the real API client over a stubbed network, so the assertions are on
// the rows the user sees and the requests the page actually sends.
const SPEC = 'mindset-prod/memex-building-itself/specs/spec-605';
const AC_ROW_NAMES_ASSIGNEE = `${SPEC}/acs/ac-28`;
const AC_RELOADS_ONLY_ON_INBOX_CHANGES = `${SPEC}/acs/ac-29`;

vi.mock('../components/ChatContext', () => ({
  useChat: () => ({
    addContextChip: vi.fn(),
    sendMessage: vi.fn(),
    enterDriftMode: vi.fn(),
    exitDriftMode: vi.fn(),
    isDriftMode: true,
  }),
}));

type Change = { entity: string; action?: string; docId?: string };
const sseCallbacks = new Set<(changes: Change[] | null) => void>();
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onChange: (changes: Change[] | null) => void) => {
    sseCallbacks.add(onChange);
  },
}));

import { DriftInbox } from './DriftInbox';

function row(n: number, assignee: DriftInboxItem['assignee']): DriftInboxItem {
  return {
    commentId: `comment-${n}`,
    commentHandle: `c-${n}`,
    commentType: 'drift',
    source: 'agent',
    authorName: 'Agent',
    content: `Divergence number ${n}.`,
    proposedContent: null,
    proposal: null,
    createdAt: '2026-01-01T00:00:00Z',
    decision: null,
    section: { id: 's-1', sectionType: 'rule', title: null, content: 'Always X.' },
    doc: { id: 'd-7', handle: 'std-7', title: 'Naming', docType: 'standard', status: 'approved' },
    assignee,
  };
}

const ROWS = [
  row(2, { userId: 'u-1', name: 'Synthetic Owner', email: 'owner@example.test' }),
  row(1, null),
];
let listRequests = 0;

beforeEach(() => {
  listRequests = 0;
  sseCallbacks.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, 'http://localhost');
      if (!/\/drift$/.test(url.pathname)) return new Response('{}', { status: 404 });
      listRequests += 1;
      return new Response(JSON.stringify({ items: ROWS, nextCursor: null, total: ROWS.length }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mounted() {
  render(
    <MemoryRouter initialEntries={['/drift']}>
      <DriftInbox scope="everyone" />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(2));
}

function emit(changes: Change[] | null) {
  act(() => {
    for (const refresh of sseCallbacks) refresh(changes);
  });
}

describe('spec-605 t-8: the Drift page', () => {
  it('names each row’s assignee, or says it is unassigned', async () => {
    tagAc(AC_ROW_NAMES_ASSIGNEE);
    await mounted();
    const [assigned, unassigned] = screen.getAllByTestId('drift-inbox-row');
    expect(within(assigned).getByTestId('drift-assignee')).toHaveTextContent('Assigned to Synthetic Owner');
    expect(within(unassigned).getByTestId('drift-assignee')).toHaveTextContent('Unassigned');
  });

  it('shows no assignee at all on a row that comes without one (a reader who may not see it)', async () => {
    tagAc(AC_ROW_NAMES_ASSIGNEE);
    // The server omits the field for a caller who is not a member; null would mean
    // "unassigned", so an absent field must not read as unassigned.
    const { assignee: _withheld, ...withheld } = row(3, null);
    vi.mocked(globalThis.fetch).mockImplementation(async () =>
      new Response(JSON.stringify({ items: [withheld], nextCursor: null, total: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    render(
      <MemoryRouter initialEntries={['/drift']}>
        <DriftInbox scope="everyone" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(1));
    expect(screen.queryByTestId('drift-assignee')).toBeNull();
    expect(screen.queryByText('Unassigned')).toBeNull();
  });

  it('does not reload for changes that cannot alter the inbox', async () => {
    tagAc(AC_RELOADS_ONLY_ON_INBOX_CHANGES);
    await mounted();
    expect(listRequests).toBe(1);

    emit([{ entity: 'task', action: 'updated' }, { entity: 'decision' }, { entity: 'test_event' }]);
    // Give a wrongly-triggered reload every chance to be sent before asserting it was not.
    await new Promise((r) => setTimeout(r, 50));
    expect(listRequests).toBe(1);
  });

  it('reloads for every change that can alter the inbox, and for an unknown change', async () => {
    tagAc(AC_RELOADS_ONLY_ON_INBOX_CHANGES);
    await mounted();
    const relevant = ['comment', 'comment_assignee', 'standard_drift', 'ac', 'clause', 'section', 'document'];
    let expected = 1;
    for (const entity of relevant) {
      emit([{ entity: 'task' }, { entity }]);
      expected += 1;
      await waitFor(() => expect({ entity, listRequests }).toStrictEqual({ entity, listRequests: expected }));
    }
    emit(null);
    await waitFor(() => expect(listRequests).toBe(expected + 1));
  });
});
