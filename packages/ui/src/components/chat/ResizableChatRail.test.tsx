// spec-389 t-1 (dec-1): the shared drag-resizable chat rail. Pins that the rail
// docks its children, exposes a resize handle, and persists its width under the
// per-surface storage key (ac-1 shared affordance, ac-5 single-sourced).

import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { ResizableChatRail } from './ResizableChatRail';
import { useChatCollapse } from './ChatCollapseContext';
import { AskButton } from './AskButton';
import { useAgentPanel, type AgentPanelId } from './agentPanel';

// A stand-in for ChatPanel: surfaces the rail-provided collapse handler so the
// test can drive the collapse exactly as the real header button does.
function CollapseTrigger() {
  const { onCollapse } = useChatCollapse();
  return (
    <button data-testid="trigger-collapse" onClick={onCollapse}>
      collapse
    </button>
  );
}

const AC_VISUAL = 'mindset-prod/memex-building-itself/specs/spec-389/acs/ac-1';
const AC_SINGLE_SOURCED =
  'mindset-prod/memex-building-itself/specs/spec-389/acs/ac-5';
const AC_CLOSED_ON_ARRIVAL = 'mindset-prod/memex-building-itself/specs/spec-648/acs/ac-1';
const AC_STORE = 'mindset-prod/memex-building-itself/specs/spec-648/acs/ac-10';

function setAgentOpen(agent: AgentPanelId, open: boolean) {
  const { result } = renderHook(() => useAgentPanel(agent));
  act(() => result.current.setOpen(open));
}

beforeEach(() => {
  window.localStorage.clear();
  // spec-648: the rails start closed; these width cases look at an OPEN rail.
  for (const agent of ['standards', 'issues', 'scaffold'] as const) setAgentOpen(agent, true);
});

describe('ResizableChatRail — shared drag-resizable rail (ac-1, ac-5)', () => {
  it('docks its children and renders a resize separator', () => {
    tagAc(AC_VISUAL);
    render(
      <ResizableChatRail
        agent="standards"
        storageKey="standards-chat-width"
        testId="standards-assistant-panel"
        handleTestId="standards-chat-resize"
      >
        <div>panel content</div>
      </ResizableChatRail>,
    );
    expect(screen.getByTestId('standards-assistant-panel')).toBeInTheDocument();
    expect(screen.getByText('panel content')).toBeInTheDocument();
    const handle = screen.getByTestId('standards-chat-resize');
    expect(handle).toHaveAttribute('role', 'separator');
    expect(handle).toHaveAttribute('aria-orientation', 'vertical');
  });

  it('persists the rail width under the surface-specific storage key', () => {
    tagAc(AC_SINGLE_SOURCED);
    render(
      <ResizableChatRail agent="issues" storageKey="issues-chat-width">
        <div>issues panel</div>
      </ResizableChatRail>,
    );
    // Default width (384) is written on mount under the given key.
    expect(window.localStorage.getItem('issues-chat-width')).toBe('384');
  });

  it('restores a previously-saved, in-range width', () => {
    tagAc(AC_SINGLE_SOURCED);
    window.localStorage.setItem('scaffold-chat-width', '500');
    render(
      <ResizableChatRail agent="scaffold" storageKey="scaffold-chat-width" testId="rail">
        <div>scaffold panel</div>
      </ResizableChatRail>,
    );
    expect(screen.getByTestId('rail')).toHaveStyle({ width: '500px' });
  });

  it('falls back to the default when the saved width is out of range', () => {
    tagAc(AC_SINGLE_SOURCED);
    window.localStorage.setItem('x-chat-width', '99999');
    render(
      <ResizableChatRail agent="standards" storageKey="x-chat-width" testId="rail2">
        <div>panel</div>
      </ResizableChatRail>,
    );
    expect(screen.getByTestId('rail2')).toHaveStyle({ width: '384px' });
  });
});

describe('ResizableChatRail — closed until Ask opens it (spec-648)', () => {
  it('renders nothing on arrival — no panel, no strip — so the page has the width', () => {
    tagAc(AC_CLOSED_ON_ARRIVAL);
    setAgentOpen('skills', false);
    render(
      <ResizableChatRail agent="skills" storageKey="skills-chat-width" testId="rail">
        <CollapseTrigger />
      </ResizableChatRail>,
    );
    expect(screen.queryByTestId('rail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rail-collapsed')).not.toBeInTheDocument();
  });

  it('Ask opens it, the panel collapse closes it, and nothing is persisted', async () => {
    tagAc(AC_CLOSED_ON_ARRIVAL);
    tagAc(AC_STORE);
    setAgentOpen('skills', false);
    const user = userEvent.setup();
    render(
      <>
        <AskButton agent="skills" />
        <ResizableChatRail agent="skills" storageKey="skills-chat-width" testId="rail">
          <CollapseTrigger />
        </ResizableChatRail>
      </>,
    );
    await user.click(screen.getByTestId('ask-agent-button'));
    expect(screen.getByTestId('rail')).toBeInTheDocument();
    await user.click(screen.getByTestId('trigger-collapse'));
    expect(screen.queryByTestId('rail')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('skills-chat-width:collapsed')).toBeNull();
  });

  it('the state is per agent: opening one rail leaves another closed', () => {
    tagAc(AC_STORE);
    setAgentOpen('skills', true);
    setAgentOpen('drift', false);
    render(
      <>
        <ResizableChatRail agent="skills" storageKey="a" testId="skills-rail">
          <div />
        </ResizableChatRail>
        <ResizableChatRail agent="drift" storageKey="b" testId="drift-rail">
          <div />
        </ResizableChatRail>
      </>,
    );
    expect(screen.getByTestId('skills-rail')).toBeInTheDocument();
    expect(screen.queryByTestId('drift-rail')).not.toBeInTheDocument();
  });

  it('Ask for a rail agent hides below md with its desktop-only rail; the Spec Ask does not', () => {
    tagAc(AC_STORE);
    render(
      <>
        <AskButton agent="standards" />
        <AskButton agent="spec" />
      </>,
    );
    const [rail, spec] = screen.getAllByTestId('ask-agent-button');
    expect(rail.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(rail.className).toContain('md:inline-flex');
    expect(spec.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(spec.className).toContain('inline-flex');
  });
});
