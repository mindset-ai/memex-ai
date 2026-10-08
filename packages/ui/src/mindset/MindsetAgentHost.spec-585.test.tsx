// spec-585 t-4: the one host for a Mindset agent, against the in-repo fake element
// (the same double the e2e journeys use). The server calls are stubbed; the claims
// are about what the host does with the element.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ExternalAgent } from '../components/ChatContext';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-585';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const bridge = vi.hoisted(() => ({ agent: null as ExternalAgent | null, expected: [] as boolean[] }));
const track = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  fetchAgentContext: vi.fn(async () => ({ memex: 'acme/main', specRef: 'acme/main/specs/spec-7', phase: 'build' })),
  fetchToolDefinitions: vi.fn(async () => [
    { name: 'get_doc', description: 'Read', inputSchema: { type: 'object' } },
    { name: 'render_confirmation', description: 'x', inputSchema: { type: 'object' } },
  ]),
  fetchAgentSession: vi.fn(async () => ({ session: 's', enabledFeatures: [] })),
  executeAgentTool: vi.fn(async () => 'spec-7 body'),
  fetchConversationPointer: vi.fn(async () => null as string | null),
  saveConversationPointer: vi.fn(async () => {}),
  clearConversationPointer: vi.fn(async () => {}),
}));

vi.mock('./api', () => api);
// One stable object, like the real ChatContext's useCallback'd functions — a fresh
// function per render would re-run every effect keyed on it.
const chat = vi.hoisted(() => ({
  registerExternalAgent: (a: ExternalAgent) => {
    bridge.agent = a;
    return () => {
      if (bridge.agent === a) bridge.agent = null;
    };
  },
  expectExternalAgent: (e: boolean) => {
    bridge.expected.push(e);
  },
  navigateSurface: () => {},
  offerToolResult: () => {},
}));
vi.mock('../components/ChatContext', () => ({
  useChat: () => chat,
}));
vi.mock('../components/ThemeContext', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { MindsetAgentHost } from './MindsetAgentHost';

const CONFIG = { status: 'on' as const, fake: true, engines: {} as never };

beforeEach(() => {
  bridge.agent = null;
  bridge.expected = [];
  track.mockClear();
  if (window.__mindsetFake) {
    window.__mindsetFake.configureCount = 0;
    window.__mindsetFake.toolCalls = [];
  }
});

async function mounted(pageContext: Record<string, string> = { focus: 'dec-1' }) {
  const view = render(<MindsetAgentHost config={CONFIG} mode="spec" docId="d1" subject="d1" pageContext={pageContext} />);
  await waitFor(() => expect(window.__mindsetFake?.configureCount).toBe(1));
  return view;
}

describe('configure once, then update in place', () => {
  it('configures the element once with the page tools and the merged situational awareness', async () => {
    tagAc(AC(12));
    tagAc(AC(26));
    await mounted();
    const el = document.querySelector('mindset-agent')!;
    expect(el.getAttribute('agent')).toBe('memex-spec');
    expect(window.__mindsetFake!.pageToolNames).toEqual(['get_doc', 'render_confirmation']);
    expect(window.__mindsetFake!.situationalAwareness).toEqual({
      memex: 'acme/main',
      specRef: 'acme/main/specs/spec-7',
      phase: 'build',
      focus: 'dec-1',
    });
  });

  it('a view change updates situational awareness without re-configuring', async () => {
    tagAc(AC(12));
    tagAc(AC(26));
    const view = await mounted();
    view.rerender(<MindsetAgentHost config={CONFIG} mode="spec" docId="d1" subject="d1" pageContext={{ focus: 't-4' }} />);
    await waitFor(() => expect(window.__mindsetFake!.situationalAwareness.focus).toBe('t-4'));
    expect(window.__mindsetFake!.configureCount).toBe(1);
  });

  it('getSession hands the session-route body to the element, unchanged', async () => {
    tagAc(AC(12));
    await mounted();
    await waitFor(() => expect(api.fetchAgentSession).toHaveBeenCalledWith('memex-spec', undefined));
  });

  it('follows the dark theme on the element', async () => {
    tagAc(AC(15));
    await mounted();
    expect(document.querySelector('mindset-agent')!.className).toBe('dark');
  });
});

describe('the ChatContext bridge', () => {
  it("registers while mounted, so the page's existing sendMessage reaches the agent", async () => {
    tagAc(AC(3));
    await mounted();
    expect(bridge.expected).toContain(true);
    await waitFor(() => expect(bridge.agent).not.toBeNull());
    window.__mindsetFake!.queue([{ tool: 'get_doc', args: { ref: 'acme/main/specs/spec-7' } }, { say: 'Read it.' }]);
    act(() => bridge.agent!.send('What is open?'));
    await waitFor(() => expect(screen.getByText('Read it.')).toBeTruthy());
    expect(api.executeAgentTool).toHaveBeenCalledWith('spec', 'get_doc', { ref: 'acme/main/specs/spec-7' }, { docId: 'd1', tenant: undefined });
  });

  // spec-585 t-7 (journey-61): a send queued while the host is still loading (the
  // post-creation landing seed) must survive loading → ready. Releasing the
  // expectation on that transition dropped ChatContext's queue, so the landed Spec
  // agent never got its opening turn. Only unmount (or unavailable) may release it.
  it('keeps expecting the agent across loading → ready, so a queued send is not dropped', async () => {
    tagAc(AC(3));
    const view = await mounted();
    await waitFor(() => expect(bridge.agent).not.toBeNull());
    expect(bridge.expected).not.toContain(false);
    view.unmount();
    expect(bridge.expected.at(-1)).toBe(false);
  });

  it('Clear forgets the pointer and starts a fresh conversation — a new configure() with no id', async () => {
    tagAc(AC(29));
    api.fetchConversationPointer.mockResolvedValueOnce('conv-old');
    await mounted();
    await waitFor(() => expect(bridge.agent).not.toBeNull());
    act(() => bridge.agent!.clear());
    await waitFor(() => expect(window.__mindsetFake!.configureCount).toBe(2));
    expect(api.clearConversationPointer).toHaveBeenCalledWith('memex-spec', 'd1', undefined);
    expect(document.querySelector('mindset-agent')!.getAttribute('conversation-id')).toBeNull();
  });
});

describe('resume (dec-5)', () => {
  it('mounts with the stored conversation id, so the thread resumes', async () => {
    tagAc(AC(28));
    api.fetchConversationPointer.mockResolvedValueOnce('conv-42');
    await mounted();
    expect(api.fetchConversationPointer).toHaveBeenCalledWith('memex-spec', 'd1', undefined);
    expect(document.querySelector('mindset-agent')!.getAttribute('conversation-id')).toBe('conv-42');
  });

  it('stores every id the element announces, a replacement included', async () => {
    tagAc(AC(28));
    await mounted();
    act(() => {
      document.querySelector('mindset-agent')!.dispatchEvent(
        new CustomEvent('mindset:conversation', {
          detail: { type: 'conversation_id', conversationId: 'conv-new', replacedConversationId: 'conv-old', replacedBecause: 'discarded' },
          bubbles: true,
        }),
      );
    });
    await waitFor(() => expect(api.saveConversationPointer).toHaveBeenCalledWith('memex-spec', 'd1', 'conv-new', undefined));
  });

  it('a one-shot surface (resume off) neither reads nor writes a pointer', async () => {
    tagAc(AC(28));
    api.fetchConversationPointer.mockClear();
    api.saveConversationPointer.mockClear();
    render(<MindsetAgentHost config={CONFIG} mode="creation" subject="new-spec" resume={false} />);
    await waitFor(() => expect(window.__mindsetFake?.configureCount).toBe(1));
    expect(api.fetchConversationPointer).not.toHaveBeenCalled();
  });
});

describe('telemetry and failure', () => {
  it('emits one agent.run_finished per run, counts and enums only', async () => {
    tagAc(AC(19));
    await mounted();
    await waitFor(() => expect(bridge.agent).not.toBeNull());
    window.__mindsetFake!.queue([{ tool: 'get_doc' }, { tool: 'get_doc' }, { say: 'Done.' }]);
    act(() => bridge.agent!.send('secret question text'));
    await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
    const [name, props] = track.mock.calls[0];
    expect(name).toBe('agent.run_finished');
    expect(props).toMatchObject({ mode: 'spec', agent: 'memex-spec', toolCalls: 2, outcome: 'ok' });
    expect(JSON.stringify(props)).not.toContain('secret');
  });

  it('an invalid-auth error replaces the agent with the unavailable state, without an MCP-only instruction', async () => {
    tagAc(AC(16));
    await mounted();
    act(() => {
      document.querySelector('mindset-agent')!.dispatchEvent(
        new CustomEvent('mindset:error', { detail: { code: 'invalid-auth', message: 'x' }, bubbles: true }),
      );
    });
    const unavailable = await screen.findByTestId('mindset-agent-unavailable');
    expect(unavailable.textContent).toMatch(/unavailable/i);
    expect(unavailable.textContent).not.toMatch(/mcp|install|connect/i);
  });

  it('a failed turn says so plainly, and the next run clears it', async () => {
    tagAc(AC(16));
    await mounted();
    const el = document.querySelector('mindset-agent')!;
    act(() => {
      el.dispatchEvent(new CustomEvent('mindset:error', { detail: { code: 'turn-failed', message: 'x' }, bubbles: true }));
    });
    const note = await screen.findByTestId('mindset-turn-failed');
    expect(note.textContent).not.toMatch(/mcp|install/i);
    act(() => {
      el.dispatchEvent(new CustomEvent('mindset:runtime-event', { detail: { type: 'run_started' }, bubbles: true }));
    });
    await waitFor(() => expect(screen.queryByTestId('mindset-turn-failed')).toBeNull());
  });

  it('a session/context failure at mount is the unavailable state too', async () => {
    tagAc(AC(16));
    api.fetchAgentContext.mockRejectedValueOnce(new Error('502'));
    render(<MindsetAgentHost config={CONFIG} mode="issues" subject="issues" />);
    expect(await screen.findByTestId('mindset-agent-unavailable')).toBeTruthy();
  });

  it('agents off renders unavailable without loading anything', async () => {
    tagAc(AC(36));
    render(<MindsetAgentHost config={{ status: 'off', engines: {} as never }} mode="skills" subject="skills" />);
    expect(await screen.findByTestId('mindset-agent-unavailable')).toBeTruthy();
  });
});
