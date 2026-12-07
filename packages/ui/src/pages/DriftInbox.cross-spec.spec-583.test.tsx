// spec-583 t-13 (ac-28, dec-6 points 3 and 5) — how the Drift Inbox shows an AC
// supersession filed under ANOTHER Spec's decision.
//
// Mounted through the page the reviewer uses [std-45]. On the criterion's Spec the
// row says where the change comes from ("cross-Spec — from spec-X/dec-N", and
// "→ closed Spec" when that Spec is done), and stays decidable. Filtered to the
// causing Spec, the same row is read-only: "proposed on spec-Y, awaiting spec-Y",
// with no way to start resolving it here — the criterion's Spec decides it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { DriftInbox } from './DriftInbox';
import type { DriftInboxItem } from '../api/client';

const AC_28 = 'mindset-prod/memex-building-itself/specs/spec-583/acs/ac-28';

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

function item(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return {
    commentId: 'sup-1', commentHandle: 'c-3', commentType: 'plan_revision', source: 'agent', authorName: 'Agent',
    content: 'payload', proposedContent: 'payload',
    proposal: { kind: 'ac-supersession', before: 'writes a CSV', after: 'writes a PDF', current: 'writes a CSV' },
    ac: { handle: 'ac-7', kind: 'implementation', statement: 'writes a CSV', tests: [] },
    createdAt: '2026-10-16T00:00:00Z', decision: null, section: null,
    doc: { id: 'd-9', handle: 'spec-42', title: 'The exporter', docType: 'spec', status: 'build' },
    cause: { specHandle: 'spec-7', decisionHandle: 'dec-2', crossSpec: true },
    awaitingOtherSpec: false,
    ...overrides,
  };
}

async function mount(row: DriftInboxItem, path = '/drift') {
  fetchDriftInboxMock.mockResolvedValueOnce([row]);
  render(<MemoryRouter initialEntries={[path]}><DriftInbox scope="everyone" /></MemoryRouter>);
  const shown = await screen.findByTestId('drift-inbox-row');
  // spec-669 dec-8: where the change comes from is detail, behind the row's chevron.
  await userEvent.setup().click(within(shown).getByTestId('drift-row-chevron'));
  return shown;
}

beforeEach(() => vi.clearAllMocks());

describe('spec-583 t-13 — the cross-Spec label on the criterion Spec (ac-28)', () => {
  it('names the causing Spec and decision, and keeps the row decidable', async () => {
    tagAc(AC_28);
    const row = await mount(item());
    const label = within(row).getByTestId('drift-cross-spec');
    expect(label).toHaveTextContent('From another Spec');
    expect(label).toHaveTextContent('spec-7/dec-2');
    expect(label).not.toHaveTextContent('closed Spec');
    expect(within(row).getByTestId('drift-discuss-button')).toBeInTheDocument();
    expect(within(row).queryByTestId('drift-awaiting-other-spec')).toBeNull();
  });

  it("reads 'cross-Spec → closed Spec' when the criterion's Spec is done", async () => {
    tagAc(AC_28);
    const row = await mount(item({ doc: { id: 'd-9', handle: 'spec-42', title: 'The exporter', docType: 'spec', status: 'done' } }));
    expect(within(row).getByTestId('drift-cross-spec')).toHaveTextContent('this Spec is closed');
  });

  it('shows no cross-Spec label on a same-Spec proposal', async () => {
    tagAc(AC_28);
    const row = await mount(item({ cause: { specHandle: 'spec-42', decisionHandle: 'dec-1', crossSpec: false } }));
    // Positive first: it IS a proposal row.
    expect(within(row).getByTestId('drift-target')).toHaveTextContent('ac-7');
    expect(within(row).queryByTestId('drift-cross-spec')).toBeNull();
  });
});

describe("spec-583 t-13 — the causing Spec's view is read-only (ac-28)", () => {
  it("reads 'proposed on spec-Y, awaiting spec-Y' and offers no way to resolve it here", async () => {
    tagAc(AC_28);
    const row = await mount(item({ awaitingOtherSpec: true }), '/drift?doc=spec-7');
    const awaiting = within(row).getByTestId('drift-awaiting-other-spec');
    expect(awaiting).toHaveTextContent('Waiting on spec-42');
    expect(within(row).queryByTestId('drift-discuss-button')).toBeNull();
  });
});
