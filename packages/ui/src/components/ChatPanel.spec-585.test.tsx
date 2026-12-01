// spec-585 t-7: the docked panel's Mindset branch keeps the Memex-owned openers in
// the new design's chat treatment. journey-89 caught the next-step card losing the
// `chat-bubble` / `chat-bubble-who` classes on Mindset — the grey labelled card of
// spec-578 ac-52 rendered flat against the panel.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ChatPanel } from './ChatPanel';
import { ChatCollapseProvider } from './chat/ChatCollapseContext';

const chatState = vi.hoisted(() => ({ specMapNavigation: false }));
const hostProps = vi.hoisted(() => ({ last: null as null | { pageContext?: Record<string, string> } }));

const gate = { target: 'verify' as const, groups: [{ ems: ['2 Tasks'], rest: 'must be completed' }], tail: '' };

vi.mock('./ChatContext', () => ({
  useChat: () => ({
    messages: [],
    isStreaming: false,
    error: null,
    docId: 'doc-1',
    doc: { status: 'build' },
    openCommentCount: 0,
    contextChips: [],
    respondedToolIds: new Set(),
    isDriftMode: false,
    nextStep: gate,
    sendMessage: vi.fn(),
    stopStreaming: vi.fn(),
    clearChat: vi.fn(),
    expectExternalAgent: vi.fn(),
    respondToUiTool: vi.fn(),
    startCreationLandingTurn: vi.fn(),
    specMapNavigation: chatState.specMapNavigation,
  }),
}));
vi.mock('../hooks/useMcpToolCalled', () => ({ useMcpToolCalled: () => false }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }) }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
vi.mock('../mindset/useMindsetConfig', () => ({
  useMindsetConfig: () => ({ status: 'on', engines: { spec: 'mindset' } }),
  orgGuidanceText: () => '',
}));
vi.mock('../mindset/MindsetAgentHost', () => ({
  MindsetAgentHost: (props: { pageContext?: Record<string, string> }) => {
    hostProps.last = props;
    return <div data-testid="mindset-agent-host" />;
  },
}));

describe('ChatPanel on Mindset — the next-step opener', () => {
  it('wears the grey labelled chat bubble, as on the legacy panel (spec-578 ac-52)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-52');
    render(
      <MemoryRouter>
        <ChatCollapseProvider onCollapse={vi.fn()}>
          <ChatPanel isAuthenticated />
        </ChatCollapseProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('chat-panel-mindset')).toBeInTheDocument();
    const card = screen.getByTestId('assistant-next-step');
    expect(card).toHaveClass('chat-bubble');
    expect(within(card).getByText('Next step')).toHaveClass('chat-bubble-who');
  });
});

// QA audit 2026-11-18: only the Spec map page acts on render_navigate. The legacy engine
// told the agent so per turn (specMapNavigation); the Mindset agent reads canNavigate.
describe('ChatPanel on Mindset — whether this page can navigate', () => {
  const renderPanel = () =>
    render(
      <MemoryRouter>
        <ChatCollapseProvider onCollapse={vi.fn()}>
          <ChatPanel isAuthenticated />
        </ChatCollapseProvider>
      </MemoryRouter>,
    );
  it('tells the Spec agent canNavigate=false on a page that ignores render_navigate', () => {
    chatState.specMapNavigation = false;
    renderPanel();
    expect(hostProps.last?.pageContext?.canNavigate).toBe('false');
  });
  it('and canNavigate=true on the Spec map page', () => {
    chatState.specMapNavigation = true;
    renderPanel();
    expect(hostProps.last?.pageContext?.canNavigate).toBe('true');
  });
  // spec-651 ac-8: there are no per-Spec roles, so the Spec agent is never sent a
  // `reviewer` value — every member gets the same agent.
  it('sends the Spec agent no reviewer value (spec-651)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-651/acs/ac-8');
    chatState.specMapNavigation = false;
    renderPanel();
    expect(hostProps.last?.pageContext).toBeDefined();
    expect(hostProps.last?.pageContext).not.toHaveProperty('reviewer');
  });
});
