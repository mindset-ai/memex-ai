import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { ChatPanel, makesCodeShapedClaims } from './ChatPanel';
import { ChatCollapseProvider } from './chat/ChatCollapseContext';
import type { ChatMessage } from '../api/types';
import type { ReactElement } from 'react';

// Mock useChat to control ChatPanel state
const mockSendMessage = vi.fn();
const mockStopStreaming = vi.fn();
const mockClearChat = vi.fn();
const mockRespondToUiTool = vi.fn();
// spec-482 (t-7): the landing opening-turn dispatcher + the telemetry track spy,
// plus the observed-traffic MCP signal the grounding/handoff gate reads.
const mockStartCreationLandingTurn = vi.fn();
const mockTrack = vi.fn();
let mockMcpToolCalled = false;

let mockChatState: {
  messages: ChatMessage[];
  isStreaming: boolean;
  error: string | null;
  docId: string | null;
  // spec-283: ChatPanel reads `doc.status` (the Spec phase) to gate the idle
  // review-action block. Only the status field is exercised here.
  doc: { status: string } | null;
  openCommentCount: number;
  contextChips: { type: string; id: string; label: string }[];
  respondedToolIds: Set<string>;
  // spec-143 t-4 (dec-6): drift mode makes the agent live without a bound doc.
  isDriftMode: boolean;
  // spec-360: scaffold mode suppresses the panel's own heading + grounding line
  // (the Scaffold Inspect aside supplies them).
  isScaffoldMode?: boolean;
  // spec-578 t-10a: the Spec page's next step (the gate line's own PhaseGate).
  nextStep?: import('./PhaseDirective').PhaseGate | null;
};

// spec-585: these suites cover the LEGACY engine's panel (removed by spec-585 t-8);
// pin every surface to it so the engine switch never routes them to Mindset.
vi.mock('../mindset/useMindsetConfig', () => ({
  useMindsetConfig: () => ({
    status: 'off',
    engines: { spec: 'legacy', creation: 'legacy', drift: 'legacy', scaffold: 'legacy', standards: 'legacy', issues: 'legacy', skills: 'legacy' },
  }),
  orgGuidanceText: () => undefined,
}));

vi.mock('./ChatContext', () => ({
  useChat: () => ({
    ...mockChatState,
    sendMessage: mockSendMessage,
    stopStreaming: mockStopStreaming,
    expectExternalAgent: vi.fn(),
    clearChat: mockClearChat,
    respondToUiTool: mockRespondToUiTool,
    startCreationLandingTurn: mockStartCreationLandingTurn,
  }),
}));

// spec-482 (t-7): stub the journey read (the grounding/handoff MCP gate) and the
// telemetry hook so the panel's tests stay offline + deterministic.
vi.mock('../hooks/useMcpToolCalled', () => ({
  useMcpToolCalled: () => mockMcpToolCalled,
}));
vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: mockTrack, optedOut: false, setOptOut: vi.fn() }),
}));

// spec-283: the idle review block composes its prompts through the real
// scaffold (toButtonPrompt + BASE_SCAFFOLD), but the Org-append fetch is mocked
// to an empty array so no network is touched (the hook's live path is covered
// by useOrgScaffoldBlocks.test.tsx).
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({
  useOrgScaffoldBlocks: () => [],
}));

// Mock child components to avoid rendering full markdown/UI tool trees
vi.mock('./chat/ChatMarkdown', () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div data-testid="chat-markdown">{content}</div>,
}));

vi.mock('./chat/ContextChipBar', () => ({
  ContextChipBar: () => <div data-testid="context-chip-bar" />,
}));

vi.mock('./chat/ui-tools', () => ({
  UiToolRenderer: ({ toolName }: { toolName: string }) => <div data-testid="ui-tool">{toolName}</div>,
}));

// The grounding line's "connect a coding agent" link needs a router context.
function render(ui: ReactElement) {
  return rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
}

describe('ChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      docId: 'doc-1',
      doc: null,
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
    };
  });

  it('shows empty state prompt based on docId presence', () => {
    const { rerender } = render(<ChatPanel />);
    expect(screen.getByText('Ask a question about this Spec...')).toBeInTheDocument();

    mockChatState.docId = null;
    mockChatState.contextChips = [];
    rerender(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>,
    );
    expect(screen.getByText('Open a Spec to start chatting')).toBeInTheDocument();
  });

  // spec-143 t-4 (dec-6): in drift mode the agent is LIVE on arrival — the input
  // is enabled with NO bound doc and NO context chip (canChat true), so the
  // drift agent "comes to life" the moment the Drift Inbox mounts.
  it('enables the chat input in drift mode with no doc and no chip (ac-12)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-143/acs/ac-12');
    mockChatState.docId = null;
    mockChatState.contextChips = [];
    mockChatState.isDriftMode = true;

    render(<ChatPanel />);

    // spec-389 (dec-1): drift is now a unified scoped agent — its header reads
    // "Drift agent" and the input carries the drift-scoped placeholder. The point
    // of ac-12 is that the textarea is ENABLED (live on arrival) with no doc/chip.
    const textarea = screen.getByPlaceholderText('Ask about the drift…');
    expect(textarea).not.toBeDisabled();
  });

  it('renders messages by role', () => {
    mockChatState.messages = [
      { id: '1', role: 'user', content: 'Hello', timestamp: new Date() },
      { id: '2', role: 'assistant', content: 'Hi there', timestamp: new Date() },
      { id: '3', role: 'tool_status', content: 'Running update_section...', toolName: 'update_section', toolId: 't1', timestamp: new Date() },
    ];

    render(<ChatPanel />);

    // User message
    expect(screen.getByText('Hello')).toBeInTheDocument();
    // Assistant rendered via ChatMarkdown mock
    expect(screen.getByTestId('chat-markdown')).toHaveTextContent('Hi there');
    // Tool status
    expect(screen.getByText('Running update_section...')).toBeInTheDocument();
  });

  it('send button is disabled when input is empty or streaming', async () => {
    render(<ChatPanel />);

    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeDisabled();
  });

  it('Enter sends message, Shift+Enter does not', async () => {
    const user = userEvent.setup();
    render(<ChatPanel />);

    const textarea = screen.getByPlaceholderText('Ask me anything...');

    // Type and press Shift+Enter — should NOT send
    await user.type(textarea, 'hello{Shift>}{Enter}{/Shift}');
    expect(mockSendMessage).not.toHaveBeenCalled();

    // Clear and type fresh, then press Enter
    await user.clear(textarea);
    await user.type(textarea, 'hello');
    await user.keyboard('{Enter}');
    expect(mockSendMessage).toHaveBeenCalledWith('hello');
  });

  it('shows stop button during streaming and clear button when messages exist', () => {
    mockChatState.isStreaming = true;
    mockChatState.messages = [
      { id: '1', role: 'user', content: 'Hello', timestamp: new Date() },
    ];

    const { rerender } = render(<ChatPanel />);

    // Stop button visible during streaming
    expect(screen.getByTitle('Stop generating')).toBeInTheDocument();
    // Clear button visible when messages exist
    expect(screen.getByText('Clear')).toBeInTheDocument();

    // Stop streaming
    mockChatState.isStreaming = false;
    rerender(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>,
    );
    expect(screen.queryByTitle('Stop generating')).not.toBeInTheDocument();
  });
});

// ── spec-247 dec-3: the assistant names itself and discloses its grounding ──
describe('ChatPanel — Spec assistant naming + grounding (spec-247)', () => {
  const AC247 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-247/acs/ac-${n}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      docId: 'doc-1',
      doc: null,
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
    };
  });

  it('the header reads "Spec assistant · private chat" and "Private Agent" is gone (ac-11)', () => {
    tagAc(AC247(11));
    render(<ChatPanel />);

    expect(screen.getByText('Spec assistant')).toBeInTheDocument();
    expect(screen.getByText(/private chat/)).toBeInTheDocument();
    expect(screen.queryByText('Private Agent')).not.toBeInTheDocument();
  });

  it('the signed-out placeholder uses the same heading — no "Private Agent" anywhere (ac-11)', () => {
    tagAc(AC247(11));
    render(<ChatPanel isAuthenticated={false} />);

    expect(screen.getByText('Spec assistant')).toBeInTheDocument();
    expect(screen.queryByText('Private Agent')).not.toBeInTheDocument();
  });

  it('a permanent grounding line is visible without interaction and links to the connect flow (ac-12)', () => {
    tagAc(AC247(12));
    render(<ChatPanel />);

    const line = screen.getByTestId('chat-grounding-line');
    expect(line).toHaveTextContent(/Works on this spec/);
    expect(line).toHaveTextContent(/Hasn't read your code/);
    expect(line).toHaveTextContent(/over MCP/);
    const link = within(line).getByRole('link', { name: /connect a coding agent/i });
    expect(link).toHaveAttribute('href', '/settings/integrations');
  });

  it('code-shaped assistant output carries an adjacent grounding disclosure (ac-13)', () => {
    tagAc(AC247(13));
    mockChatState.messages = [
      {
        id: '1',
        role: 'assistant',
        content: 'You should change `packages/server/src/services/decisions.ts` at the resolve guard.',
        timestamp: new Date(),
      },
      {
        id: '2',
        role: 'assistant',
        content: 'Sounds good — let me know if you want anything else.',
        timestamp: new Date(),
      },
    ];

    render(<ChatPanel />);

    // Exactly one disclosure: adjacent to the code-shaped message only.
    const disclosures = screen.getAllByTestId('code-claim-disclosure');
    expect(disclosures).toHaveLength(1);
    expect(disclosures[0]).toHaveTextContent(/hasn't read your code/i);
  });

  it('makesCodeShapedClaims: code fences, file paths and implementation-AC talk trigger; prose does not (ac-13)', () => {
    tagAc(AC247(13));
    expect(makesCodeShapedClaims('Here:\n```ts\nconst a = 1;\n```')).toBe(true);
    expect(makesCodeShapedClaims('Edit src/components/AcPanel.tsx please')).toBe(true);
    expect(makesCodeShapedClaims('The file decisions.ts holds the guard')).toBe(true);
    expect(makesCodeShapedClaims('I created three implementation ACs for this decision')).toBe(true);
    expect(makesCodeShapedClaims('The overview section could be clearer about scope.')).toBe(false);
  });
});

// ── spec-283: the four review actions live in the agent idle state ──────────
// Re-homed off the Spec page (DocDocument) into the ChatPanel empty state.
// Gated purely on the Spec phase (doc.status==='specify') + an idle
// conversation (messages.length===0), with no posture input (dec-1), no
// posture-specific chrome (dec-2), and shown to every viewer incl. read-only
// non-members (dec-3).
describe('ChatPanel — review actions in the agent idle state (spec-283)', () => {
  const AC283 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-283/acs/ac-${n}`;
  const REVIEW_LABELS = ['Summarise Spec', 'Security review', 'Design review', 'Architecture review'];

  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      docId: 'doc-1',
      doc: { status: 'specify' },
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
    };
  });

  it('in Specify, idle: the four review buttons render under the lead; clicking one sends a real scaffold prompt (ac-1)', async () => {
    tagAc(AC283(1));
    const user = userEvent.setup();
    render(<ChatPanel />);

    const block = screen.getByTestId('agent-review-actions');
    expect(within(block).getByText('Ask a question, or start with a review:')).toBeInTheDocument();
    for (const label of REVIEW_LABELS) {
      expect(within(block).getByRole('button', { name: label })).toBeInTheDocument();
    }

    await user.click(within(block).getByRole('button', { name: 'Security review' }));
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    const prompt = mockSendMessage.mock.calls[0][0] as string;
    expect(typeof prompt).toBe('string');
    expect(prompt.length).toBeGreaterThan(20);
    expect(prompt).toContain('security');
  });

  it('the block is absent outside Specify and once a conversation has started (ac-2)', () => {
    tagAc(AC283(2));
    // Other phase → no block, plain placeholder instead.
    mockChatState.doc = { status: 'build' };
    const { rerender } = render(<ChatPanel />);
    expect(screen.queryByTestId('agent-review-actions')).not.toBeInTheDocument();
    expect(screen.getByText('Ask a question about this Spec...')).toBeInTheDocument();

    // Back in Specify but with messages → block disappears with the empty state.
    mockChatState.doc = { status: 'specify' };
    mockChatState.messages = [{ id: '1', role: 'user', content: 'hi', timestamp: new Date() }];
    rerender(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('agent-review-actions')).not.toBeInTheDocument();
  });

  it('gating needs no posture: default-props ChatPanel (no canEdit) renders the block from doc.status + idle alone (ac-6)', () => {
    tagAc(AC283(6));
    // No posture/canEdit prop exists on ChatPanel — rendering with defaults and
    // only the mocked doc.status + empty messages must be enough to show it.
    render(<ChatPanel />);
    expect(screen.getByTestId('agent-review-actions')).toBeInTheDocument();
  });

  it('no posture-specific copy: read-only and writable viewers see an identical block, no "switch to Editing" note (ac-7, ac-4)', () => {
    tagAc(AC283(7));
    tagAc(AC283(4));
    const { unmount } = render(<ChatPanel />);
    const writableButtons = screen
      .getByTestId('agent-review-actions')
      .querySelectorAll('button');
    const writableLabels = Array.from(writableButtons).map((b) => b.textContent);
    expect(screen.queryByText(/switch to editing/i)).not.toBeInTheDocument();
    unmount();

    render(<ChatPanel readOnly />);
    const readonlyButtons = screen
      .getByTestId('agent-review-actions')
      .querySelectorAll('button');
    const readonlyLabels = Array.from(readonlyButtons).map((b) => b.textContent);
    // Identical button set regardless of posture, and still no reviewer nudge.
    expect(readonlyLabels).toEqual(writableLabels);
    expect(readonlyLabels).toEqual(REVIEW_LABELS);
    expect(screen.queryByText(/switch to editing/i)).not.toBeInTheDocument();
  });

  it('a read-only viewer sees the buttons and clicking one fires sendMessage (ac-8)', async () => {
    tagAc(AC283(8));
    const user = userEvent.setup();
    render(<ChatPanel readOnly />);

    const block = screen.getByTestId('agent-review-actions');
    expect(within(block).getByRole('button', { name: 'Summarise Spec' })).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Summarise Spec' }));
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(typeof mockSendMessage.mock.calls[0][0]).toBe('string');
  });
});

// ── spec-360 issue-3: scaffold mode suppresses the panel's heading + grounding ─
// In scaffold mode the Scaffold Inspect aside already supplies the heading, and
// the code-grounding disclosure doesn't apply — so ChatPanel drops both its own
// "Spec assistant" heading and the grounding line, keeping only the Clear control.
describe('ChatPanel — scaffold mode chrome suppression (spec-360, ac-11)', () => {
  const AC360 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-360/acs/ac-${n}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      // scaffold mode lives without a bound doc (memex-scoped, like drift).
      docId: null,
      doc: null,
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
      isScaffoldMode: true,
    };
  });

  it('suppresses the "Spec assistant" heading and the grounding line', () => {
    tagAc(AC360(11));
    render(<ChatPanel />);
    expect(screen.queryByText('Spec assistant')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-grounding-line')).not.toBeInTheDocument();
  });

  it('still renders the Clear control once messages exist', () => {
    tagAc(AC360(11));
    mockChatState.messages = [
      { id: '1', role: 'user', content: 'hi', timestamp: new Date() },
    ];
    render(<ChatPanel />);
    expect(screen.getByText('Clear')).toBeInTheDocument();
    // Heading + grounding line stay suppressed even with messages.
    expect(screen.queryByText('Spec assistant')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-grounding-line')).not.toBeInTheDocument();
  });

  it('no Clear control before any message (idle scaffold panel)', () => {
    tagAc(AC360(11));
    render(<ChatPanel />);
    expect(screen.queryByText('Clear')).not.toBeInTheDocument();
  });

  it('spec mode (non-scaffold) keeps the heading + grounding line (back-compat)', () => {
    tagAc(AC360(11));
    mockChatState.isScaffoldMode = false;
    mockChatState.docId = 'doc-1';
    render(<ChatPanel />);
    expect(screen.getByText('Spec assistant')).toBeInTheDocument();
    expect(screen.getByTestId('chat-grounding-line')).toBeInTheDocument();
  });
});

// ── spec-360 issue-12: the STATIC assistant intro (no opening LLM turn) ─────
// In scaffold mode with an empty thread, ChatPanel renders a static intro card
// instead of firing a money-costing opening LLM turn. It explains what the
// assistant does (explain / navigate + admin authoring). It disappears the
// moment a conversation starts, and never shows outside scaffold mode.
describe('ChatPanel — static scaffold intro (spec-360 issue-12, ac-11)', () => {
  const AC360 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-360/acs/ac-${n}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      docId: null,
      doc: null,
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
      isScaffoldMode: true,
    };
  });

  it('renders the static intro in scaffold mode with no messages', () => {
    tagAc(AC360(11));
    render(<ChatPanel />);
    const intro = screen.getByTestId('agent-intro-scaffold');
    expect(intro).toBeInTheDocument();
    // It explains explain/navigate + admin authoring.
    expect(intro).toHaveTextContent(/explain/i);
    expect(intro).toHaveTextContent(/admin/i);
  });

  it('disappears once a conversation has started (messages exist)', () => {
    tagAc(AC360(11));
    mockChatState.messages = [{ id: '1', role: 'user', content: 'hi', timestamp: new Date() }];
    render(<ChatPanel />);
    expect(screen.queryByTestId('agent-intro-scaffold')).not.toBeInTheDocument();
  });

  it('is absent outside scaffold mode (a normal Spec chat)', () => {
    tagAc(AC360(11));
    mockChatState.isScaffoldMode = false;
    mockChatState.docId = 'doc-1';
    render(<ChatPanel />);
    expect(screen.queryByTestId('agent-intro-scaffold')).not.toBeInTheDocument();
  });

  // spec-389: collapsing the panel. The control is shown ONLY when the docking
  // shell provides a collapse handler (via ChatCollapseContext) — so a panel that
  // can't collapse shows nothing, and one that can fires the shell's handler.
  describe('collapse control (spec-389)', () => {
    it('shows no collapse control when the shell provides no handler', () => {
      render(<ChatPanel />);
      expect(screen.queryByTestId('chat-collapse')).not.toBeInTheDocument();
    });

    it('renders the collapse control and fires the shell handler on click', async () => {
      const onCollapse = vi.fn();
      const user = userEvent.setup();
      rtlRender(
        <MemoryRouter>
          <ChatCollapseProvider onCollapse={onCollapse}>
            <ChatPanel />
          </ChatCollapseProvider>
        </MemoryRouter>,
      );
      const btn = screen.getByTestId('chat-collapse');
      expect(btn).toHaveAttribute('aria-label', 'Collapse agent panel');
      await user.click(btn);
      expect(onCollapse).toHaveBeenCalledTimes(1);
    });
  });
});

// ── spec-482 (t-7 / t-9 / t-12): post-creation landing — grounding gate + landing
// telemetry. The grounding line hides once observed MCP traffic reads connected
// (ac-22); there is NO persistent handoff card (dec-7 revised, t-12 — it duplicated
// the agent recap and was ditched), so on the landing hop the only connect-prompting
// surface is the grounding line, which hides once connected (ac-20); the landing
// recap turn + telemetry still fire on landing (ac-4, ac-2).
describe('ChatPanel — post-creation landing (spec-482)', () => {
  const AC482 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-482/acs/ac-${n}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mockMcpToolCalled = false;
    mockChatState = {
      messages: [],
      isStreaming: false,
      error: null,
      docId: 'doc-1',
      doc: { status: 'specify' },
      openCommentCount: 0,
      contextChips: [],
      respondedToolIds: new Set(),
      isDriftMode: false,
    };
  });

  // Render with the creation→landing nav state NewSpecModal sets on the hop.
  function renderLanding() {
    return rtlRender(
      <MemoryRouter
        initialEntries={[{ pathname: '/ns/mx/specs/spec-1', state: { creationLanding: true } }]}
      >
        <ChatPanel />
      </MemoryRouter>,
    );
  }

  it('the grounding line shows when mcpToolCalled=false and hides when true (ac-22)', () => {
    tagAc(AC482(22));
    const { unmount } = render(<ChatPanel />);
    expect(screen.getByTestId('chat-grounding-line')).toBeInTheDocument();
    unmount();

    mockMcpToolCalled = true;
    render(<ChatPanel />);
    expect(screen.queryByTestId('chat-grounding-line')).not.toBeInTheDocument();
  });

  it('renders NO persistent handoff card on landing — connected or not (dec-7 revised, t-12)', () => {
    // The card was ditched (it duplicated the agent's own recap). Neither the
    // connected nor the not-connected landing renders any card surface; the handoff
    // is delivered conversationally by the landing turn + a render_handoff Copy block.
    mockMcpToolCalled = false;
    const { unmount } = renderLanding();
    expect(screen.queryByTestId('creation-landing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('post-creation-handoff-card')).not.toBeInTheDocument();
    unmount();

    mockMcpToolCalled = true;
    renderLanding();
    expect(screen.queryByTestId('creation-landing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('post-creation-handoff-card')).not.toBeInTheDocument();
  });

  it('on landing, the grounding line is the only connect-prompt and it hides once connected (ac-20)', () => {
    tagAc(AC482(20));
    // Not connected: the grounding line ("connect a coding agent") shows.
    mockMcpToolCalled = false;
    const { unmount } = renderLanding();
    expect(screen.getByTestId('chat-grounding-line')).toBeInTheDocument();
    unmount();

    // Connected: no permanent connect-prompting remains — the grounding line is gone
    // and there is no card to prompt either.
    mockMcpToolCalled = true;
    renderLanding();
    expect(screen.queryByTestId('chat-grounding-line')).not.toBeInTheDocument();
    expect(screen.queryByTestId('post-creation-handoff-card')).not.toBeInTheDocument();
  });

  it('fires the landing recap opening turn and spec.landing_shown telemetry once, on landing (ac-4, ac-2)', () => {
    tagAc(AC482(4));
    // ac-2: the landing recap turn firing IS the agent continuing the conversation
    // from creation (Option B seeded summary) rather than a cold restart.
    tagAc(AC482(2));
    renderLanding();

    expect(mockStartCreationLandingTurn).toHaveBeenCalledTimes(1);
    expect(mockTrack).toHaveBeenCalledTimes(1);
    expect(mockTrack).toHaveBeenCalledWith(
      'spec.landing_shown',
      expect.objectContaining({ phase: 'specify', mcpConnected: false }),
    );
  });

  it('a normal open (no creationLanding state) shows no landing card and fires no landing telemetry', () => {
    render(<ChatPanel />);
    expect(screen.queryByTestId('creation-landing')).not.toBeInTheDocument();
    expect(mockStartCreationLandingTurn).not.toHaveBeenCalled();
    expect(mockTrack).not.toHaveBeenCalled();
  });
});

// spec-578 t-10a (ac-29): the assistant opens on the Spec's next step, rendered from the
// SAME PhaseGate the page's gate line renders — so the two read word for word alike.
describe('spec-578 ac-29: the opening next step', () => {
  const gate = { target: 'verify' as const, groups: [{ ems: ['2 Tasks'], rest: 'must be completed' }], tail: '' };
  beforeEach(() => {
    mockChatState = {
      messages: [], isStreaming: false, error: null, docId: 'doc-1', doc: { status: 'build' },
      openCommentCount: 0, contextChips: [], respondedToolIds: new Set(), isDriftMode: false,
    };
  });

  it('an empty thread shows the next step in the gate line\'s own words', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-29');
    mockChatState.nextStep = gate;
    render(<ChatCollapseProvider onCollapse={vi.fn()}><ChatPanel isAuthenticated /></ChatCollapseProvider>);
    const card = screen.getByTestId('assistant-next-step');
    const { PhaseDirective } = await import('./PhaseDirective');
    const { container } = rtlRender(<PhaseDirective gate={gate} />);
    expect(within(card).getByTestId('phase-directive').textContent).toBe(container.textContent);
  });

  it('wears the prototype\'s chat: titled head, boxed collapse, a grey labelled card, a grey composer (t-14)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-52');
    mockChatState.nextStep = gate;
    render(<ChatCollapseProvider onCollapse={vi.fn()}><ChatPanel isAuthenticated /></ChatCollapseProvider>);
    expect(screen.getByRole('heading', { name: /Spec assistant/ })).toHaveClass('chat-heading');
    expect(screen.getByTestId('chat-collapse')).toHaveClass('chat-iconbtn');
    const card = screen.getByTestId('assistant-next-step');
    expect(card).toHaveClass('chat-bubble');
    expect(within(card).getByText('Next step')).toHaveClass('chat-bubble-who');
    expect(screen.getByTestId('chat-input')).toHaveClass('chat-composer');
  });

  it('the next step is the opening: no second, empty-thread line under it (t-14)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-29');
    mockChatState.nextStep = gate;
    render(<ChatCollapseProvider onCollapse={vi.fn()}><ChatPanel isAuthenticated /></ChatCollapseProvider>);
    expect(screen.getByTestId('assistant-next-step')).toBeInTheDocument();
    expect(screen.queryByText('Ask a question about this Spec...')).toBeNull();
  });

  it('shows no next step once the conversation starts, or when nothing blocks', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-29');
    mockChatState.nextStep = null;
    const { unmount } = render(<ChatCollapseProvider onCollapse={vi.fn()}><ChatPanel isAuthenticated /></ChatCollapseProvider>);
    expect(screen.queryByTestId('assistant-next-step')).toBeNull();
    unmount();
    mockChatState.nextStep = gate;
    mockChatState.messages = [{ id: 'm1', role: 'user', content: 'hi' } as ChatMessage];
    render(<ChatCollapseProvider onCollapse={vi.fn()}><ChatPanel isAuthenticated /></ChatCollapseProvider>);
    expect(screen.queryByTestId('assistant-next-step')).toBeNull();
  });
});

