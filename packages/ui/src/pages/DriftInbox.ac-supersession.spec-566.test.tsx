// spec-566 t-9 (ac-10) — the human half: a supersession proposal is reviewable
// in the Drift Inbox, beside the standards proposals, without a new surface.
//
//   ac-10  "A pending supersession appears in the Drift Inbox (/drift) alongside
//          standards proposals, rendering both the original and the proposed
//          statement, and the page's copy no longer scopes itself to Standards
//          alone. The row carries the agent handoff affordance rather than
//          instructing an MCP call [per std-34]."
//
// Four claims, four groups below. The server half — that the row reaches the
// page at all — is in services/drift-inbox-ac-supersession.integration.test.ts;
// none of these would catch a read path that returned nothing, because they all
// feed the page a fixture.
//
// spec-657 dec-3 reversed the no-button rule for THIS row type only: a criterion
// rewrite's row carries Accept and Reject (a decision already authorised it, and
// the person usually only needs to say yes). The buttons are a person's controls,
// not the agent's, so the agent still cannot confirm for itself. A Standard's rows
// keep no action controls (spec-143 dec-3), asserted in DriftInbox.test.tsx and
// DriftInbox.proposal.spec-530.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DriftInbox } from './DriftInbox';
import type { DriftInboxItem } from '../api/client';

const AC_10 = 'mindset-prod/memex-building-itself/specs/spec-566/acs/ac-10';

const ORIGINAL = 'The exporter writes one row per invoice.';
const REPLACEMENT = 'The exporter writes one row per invoice LINE ITEM.';

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../components/ChatContext', () => ({
  useChat: () => ({
    addContextChip: vi.fn(),
    sendMessage: vi.fn(),
    enterDriftMode: vi.fn(),
    exitDriftMode: vi.fn(),
    isDriftMode: true,
  }),
}));
vi.mock('../components/ChatPanel', () => ({
  ChatPanel: () => <div data-testid="chat-panel">agent</div>,
}));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));

const fetchDriftInboxMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDriftInbox: (...args: unknown[]) => fetchDriftInboxMock(...args),
  resolveComment: vi.fn(),
}));

function supersessionItem(overrides: Partial<DriftInboxItem> = {}): DriftInboxItem {
  return {
    commentId: 'sup-1',
    commentHandle: 'c-3',
    commentType: 'plan_revision',
    source: 'agent',
    authorName: 'Agent',
    content: 'raw comment body with the supersession payload',
    proposedContent: 'raw comment body with the supersession payload',
    proposal: {
      kind: 'ac-supersession',
      before: ORIGINAL,
      after: REPLACEMENT,
      current: ORIGINAL,
    },
    ac: { handle: 'ac-7', kind: 'implementation', statement: ORIGINAL },
    createdAt: '2026-09-16T00:00:00Z',
    decision: null,
    section: null,
    doc: {
      id: 'd-9',
      handle: 'spec-42',
      title: 'The exporter reconciles to the ledger',
      docType: 'spec',
      status: 'build',
    },
    ...overrides,
  };
}

/** A standards proposal, so "alongside" is a claim this file can actually make. */
function standardsItem(): DriftInboxItem {
  return {
    commentId: 'prop-1',
    commentHandle: 'c-5',
    commentType: 'plan_revision',
    source: 'agent',
    authorName: 'Agent',
    content: 'clause ops payload',
    proposedContent: 'clause ops payload',
    proposal: {
      kind: 'clause-ops',
      operations: [
        { op: 'edit', clause: 'cl-12', before: 'a', after: 'b', current: 'a' },
      ],
    },
    createdAt: '2026-09-15T00:00:00Z',
    decision: null,
    section: { id: 's-1', sectionType: 'do', title: null, content: 'a' },
    doc: { id: 'd-1', handle: 'std-100', title: 'Caching standard', docType: 'standard', status: 'build' },
  };
}

function renderInbox() {
  return render(
    <MemoryRouter initialEntries={['/drift']}>
      <DriftInbox scope="everyone" />
    </MemoryRouter>,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('ac-10 — the supersession is reviewable in the same queue', () => {
  it('renders BOTH the original and the proposed statement, on demand', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    const user = userEvent.setup();
    renderInbox();

    // Collapsed to start, and collapsed means NOT RENDERED — spec-498 took the
    // wall of text out of this list deliberately, and a supersession must not
    // put it back.
    await screen.findByTestId('drift-inbox-row');
    expect(screen.queryByTestId('drift-ac-supersession-diff')).toBeNull();

    // spec-669 dec-8: the before and after sit in the row's detail, behind its chevron.
    await user.click(screen.getByTestId('drift-row-chevron'));

    // ac-10's actual claim. One without the other is an unreviewable proposal:
    // "here is the new text" with nothing to compare it against.
    expect(screen.getByTestId('drift-ac-before')).toHaveTextContent(ORIGINAL);
    expect(screen.getByTestId('drift-ac-after')).toHaveTextContent(REPLACEMENT);
  });

  it('names the CRITERION, not just the Spec', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    renderInbox();

    // "Proposes a change to spec-42" would leave the reviewer hunting for which
    // of its criteria is under proposal.
    expect(await screen.findByTestId('drift-target')).toHaveTextContent('ac-7');
    expect(screen.getByTestId('drift-target')).toHaveTextContent('spec-42');
  });

  it('appears ALONGSIDE a standards proposal, not instead of one', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([standardsItem(), supersessionItem()]);
    const user = userEvent.setup();
    renderInbox();

    const rows = await screen.findAllByTestId('drift-inbox-row');
    expect(rows).toHaveLength(2);
    for (const chevron of screen.getAllByTestId('drift-row-chevron')) await user.click(chevron);
    // Both kinds render their own disclosure — the standards one keeps the
    // clause diff it has had since spec-530, and neither has swallowed the other.
    expect(screen.getByTestId('drift-proposal-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('drift-ac-supersession-toggle')).toBeInTheDocument();
  });

  it('warns when the criterion moved under the proposal, and stays quiet when it did not', async () => {
    tagAc(AC_10);
    const user = userEvent.setup();

    // Quiet case first — the vacuity guard. If the warning rendered
    // unconditionally, the positive case below would pass on nothing.
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    const { unmount } = renderInbox();
    await screen.findByTestId('drift-inbox-row');
    // spec-669 dec-8: the before and after sit in the row's detail, behind its chevron.
    await user.click(screen.getByTestId('drift-row-chevron'));
    expect(screen.queryByTestId('drift-ac-moved')).toBeNull();
    unmount();

    fetchDriftInboxMock.mockResolvedValueOnce([
      supersessionItem({
        proposal: {
          kind: 'ac-supersession',
          before: ORIGINAL,
          after: REPLACEMENT,
          current: 'The exporter writes one row per invoice, net of credits.',
        },
      }),
    ]);
    renderInbox();
    await screen.findByTestId('drift-inbox-row');
    // spec-669 dec-8: the before and after sit in the row's detail, behind its chevron.
    await user.click(screen.getByTestId('drift-row-chevron'));

    // The accept REFUSES in this state (t-2). Seeing it here is the difference
    // between a reviewer who understands the refusal and one who meets it cold.
    expect(screen.getByTestId('drift-ac-moved')).toHaveTextContent('net of credits');
  });

  it('renders a retirement with no successor as a retirement, not as unreadable', async () => {
    tagAc(AC_10);
    const user = userEvent.setup();
    fetchDriftInboxMock.mockResolvedValueOnce([
      supersessionItem({
        proposal: { kind: 'ac-supersession', before: ORIGINAL, after: null, current: ORIGINAL },
      }),
    ]);
    renderInbox();

    await screen.findByTestId('drift-inbox-row');
    // spec-669 dec-8: the before and after sit in the row's detail, behind its chevron.
    await user.click(screen.getByTestId('drift-row-chevron'));

    expect(screen.getByTestId('drift-ac-after')).toHaveTextContent(
      'Retire this criterion with no replacement',
    );
    // NOT the "carries no readable changes" line, which would tell the reviewer
    // the payload was corrupt when it is a well-formed, deliberate proposal.
    expect(screen.queryByTestId('drift-proposal-unapplicable')).toBeNull();
  });
});

describe('ac-10 — the page stops claiming to be Standards-only', () => {
  it('names criterion changes as one of the kinds it holds', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    renderInbox();

    await screen.findByTestId('drift-inbox-row');
    // spec-669 dec-8 dropped the subtitle; the kind filter now says what the tab holds.
    expect(screen.getByTestId('drift-kind-criterion_rewrite')).toHaveTextContent(/criterion changes\s*1/i);
  });

  it('widens the empty state too', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([]);
    renderInbox();

    // spec-669 dec-8: one plain empty state, beside a kind filter that names all three.
    expect(await screen.findByText('No open drift.')).toBeInTheDocument();
    expect(screen.getByTestId('drift-kind-criterion_rewrite')).toHaveTextContent(/criterion changes/i);
  });
});

describe('ac-10 — the handoff, and the row\'s own controls [std-34, spec-657 dec-3]', () => {
  it('offers the agent handoff and instructs no MCP call', async () => {
    tagAc(AC_10);
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    renderInbox();

    const row = await screen.findByTestId('drift-inbox-row');
    // The affordance names the ACTION, and it is a control the reader can use
    // rather than an instruction they cannot follow [std-34].
    expect(screen.getByTestId('drift-discuss-button')).toHaveTextContent('Discuss');
    expect(within(row).getByTestId('drift-copy-prompt')).toBeInTheDocument();

    // No MCP tool name anywhere on the row. std-34's rationale is explicit: a
    // human told to call `accept_ac_supersession` reads an instruction they
    // cannot follow and concludes the product is broken.
    expect(row.textContent ?? '').not.toMatch(/accept_ac_supersession|propose_ac_supersession|get_information/);
  });

  it('carries no Accept, Reject, Resolve or Apply control (spec-669 dec-8 reverses spec-657 dec-3)', async () => {
    tagAc(AC_10);
    tagAc('mindset-prod/memex-building-itself/specs/spec-669/acs/ac-23');
    fetchDriftInboxMock.mockResolvedValueOnce([supersessionItem()]);
    const user = userEvent.setup();
    renderInbox();

    await screen.findByTestId('drift-inbox-row');
    // spec-669 dec-8: the before and after sit in the row's detail, behind its chevron.
    await user.click(screen.getByTestId('drift-row-chevron'));

    // Expanded, because a control hidden behind the disclosure would pass a
    // collapsed-only check.
    for (const label of [/^accept$/i, /^reject$/i, /^resolve$/i, /^apply$/i]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });
});
