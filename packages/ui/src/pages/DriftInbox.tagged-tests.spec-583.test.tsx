// spec-583 t-5 (ac-19, dec-5 point 6) — the Drift Inbox row for an AC supersession
// lists the tests tagged to the criterion, with their latest status, under the
// before/after statements.
//
// Mounted and driven through the page the reviewer uses, not the component alone
// [std-45]: the claim is what a person SEES after opening the row. The server half
// (that the list reaches the page at all) is spec-583-drift-tagged-tests on the server.
// Collapsed still means NOT RENDERED (spec-498): the list enters the DOM only when the
// reviewer opens the criterion.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DriftInbox } from './DriftInbox';
import type { DriftInboxItem } from '../api/client';

const AC_19 = 'mindset-prod/memex-building-itself/specs/spec-583/acs/ac-19';

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../components/ChatContext', () => ({
  useChat: () => ({ addContextChip: vi.fn(), sendMessage: vi.fn(), enterDriftMode: vi.fn(), exitDriftMode: vi.fn(), isDriftMode: true }),
}));
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => <div data-testid="chat-panel">agent</div> }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));

const fetchDriftInboxMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDriftInbox: (...args: unknown[]) => fetchDriftInboxMock(...args),
  resolveComment: vi.fn(),
}));

function item(tests: NonNullable<DriftInboxItem['ac']>['tests']): DriftInboxItem {
  return {
    commentId: 'sup-1', commentHandle: 'c-3', commentType: 'plan_revision', source: 'agent', authorName: 'Agent',
    content: 'payload', proposedContent: 'payload',
    proposal: { kind: 'ac-supersession', before: 'writes a CSV', after: 'writes a PDF', current: 'writes a CSV' },
    ac: { handle: 'ac-7', kind: 'implementation', statement: 'writes a CSV', tests },
    createdAt: '2026-10-16T00:00:00Z', decision: null, section: null,
    doc: { id: 'd-9', handle: 'spec-42', title: 'The exporter', docType: 'spec', status: 'build' },
  };
}

async function openRow(tests: NonNullable<DriftInboxItem['ac']>['tests']) {
  fetchDriftInboxMock.mockResolvedValueOnce([item(tests)]);
  const user = userEvent.setup();
  render(<MemoryRouter initialEntries={['/drift']}><DriftInbox scope="everyone" /></MemoryRouter>);
  // spec-669 dec-8: the before and after (and these tests) sit behind the row's chevron.
  const toggle = await screen.findByTestId('drift-row-chevron');
  return { user, toggle };
}

beforeEach(() => vi.clearAllMocks());

describe('spec-583 t-5 — the tagged tests under before/after (ac-19)', () => {
  it('lists each tagged test with its latest status once the criterion is opened, and not before', async () => {
    tagAc(AC_19);
    const { user, toggle } = await openRow([
      { testIdentifier: 'export.test.ts › writes a CSV', latestStatus: 'pass', latestRunAt: '2026-10-15T10:00:00Z' },
      { testIdentifier: 'export.e2e.ts › downloads the file', latestStatus: 'fail', latestRunAt: '2026-10-15T11:00:00Z' },
    ]);
    // Collapsed means not rendered.
    expect(screen.queryByTestId('drift-ac-tagged-tests')).toBeNull();

    await user.click(toggle);
    const list = screen.getByTestId('drift-ac-tagged-tests');
    const rows = within(list).getAllByTestId('drift-ac-tagged-test');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('export.test.ts › writes a CSV');
    expect(rows[0]).toHaveAttribute('data-status', 'pass');
    expect(rows[1]).toHaveTextContent('export.e2e.ts › downloads the file');
    expect(rows[1]).toHaveAttribute('data-status', 'fail');
    // It sits with the statements it is meant to be read against.
    expect(screen.getByTestId('drift-ac-supersession-diff')).toContainElement(list);
  });

  it('says so in one line when nothing is tagged yet', async () => {
    tagAc(AC_19);
    const { user, toggle } = await openRow([]);
    await user.click(toggle);
    expect(screen.getByTestId('drift-ac-tagged-tests')).toHaveTextContent(/no tests are tagged/i);
    expect(screen.queryAllByTestId('drift-ac-tagged-test')).toHaveLength(0);
  });
});
