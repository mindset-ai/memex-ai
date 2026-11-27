// spec-648 (ac-1, ac-10) — an action aimed at an agent whose panel is closed opens the
// panel, and a message sent in that instant is held for the panel instead of going to
// an engine nothing on screen shows (Discuss with Agent, Resolve, Refresh, a focus chip).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ token: 'test-token' }),
}));
vi.mock('../agent/llm-client', () => ({ setLlmAuthToken: vi.fn() }));
vi.mock('../agent/tool-client', () => ({
  setToolAuthToken: vi.fn(),
  executeToolRemote: vi.fn(),
}));
vi.mock('../agent/conversation-client', () => ({
  setConversationAuthToken: vi.fn(),
  saveConversation: vi.fn(),
  clearConversationRemote: vi.fn().mockResolvedValue(undefined),
}));
const mockInvoke = vi.fn(async () => ({ messages: [], docId: null }));
vi.mock('../agent/useAgentGraph', () => ({
  useAgentGraph: () => ({ invoke: mockInvoke, resume: vi.fn() }),
}));

import { ChatProvider, useChat } from './ChatContext';
import { registerAgentPanelHost, useAgentPanel } from './chat/agentPanel';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-648';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

let ctx: ReturnType<typeof useChat>;
function Capture() {
  ctx = useChat();
  return null;
}

function renderProvider() {
  return render(
    <ChatProvider>
      <Capture />
    </ChatProvider>,
  );
}

function specPanel() {
  return renderHook(() => useAgentPanel('spec')).result;
}

let withdraw: (() => void) | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  const panel = specPanel();
  act(() => panel.current.setOpen(false));
});

afterEach(() => {
  withdraw?.();
  withdraw = null;
});

describe('ChatContext — sends to a closed, docked agent (spec-648)', () => {
  it('opens the panel and holds the message for it, sending nothing yet', async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    withdraw = registerAgentPanelHost('spec');
    renderProvider();
    const panel = specPanel();
    expect(panel.current.open).toBe(false);

    await act(async () => {
      ctx.sendMessage('Resolve the open decisions');
    });

    expect(panel.current.open).toBe(true);
    expect(mockInvoke).not.toHaveBeenCalled();
    // The panel that mounts takes it, once.
    expect(ctx.takePendingSends()).toEqual(['Resolve the open decisions']);
    expect(ctx.takePendingSends()).toEqual([]);
  });

  it('sends straight through once a ChatPanel is mounted', async () => {
    tagAc(AC(10));
    withdraw = registerAgentPanelHost('spec');
    renderProvider();
    const detach = ctx.attachChatPanel();
    await act(async () => {
      ctx.sendMessage('hello');
    });
    detach();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(ctx.takePendingSends()).toEqual([]);
  });

  it('with no shell docking the agent, sends as before and opens nothing', async () => {
    tagAc(AC(10));
    renderProvider();
    await act(async () => {
      ctx.sendMessage('hello');
    });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(specPanel().current.open).toBe(false);
  });

  it('a focus chip opens the docked panel it is aimed at', () => {
    tagAc(AC(1));
    withdraw = registerAgentPanelHost('spec');
    renderProvider();
    act(() => ctx.addContextChip({ type: 'decision', id: 'd1', label: 'dec-1' }));
    expect(specPanel().current.open).toBe(true);
    expect(ctx.contextChips).toHaveLength(1);
  });
});
