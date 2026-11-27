// spec-578 t-10b (ac-28) — in the new Spec page's build lens, the shell's left column
// carries two tabs, Assistant | Detail: the page hands its item detail to the column
// (through a portal host the shell owns) so the four-column map keeps its width. A
// page that registers no detail (the reading lenses, the tabbed page) sees the column
// exactly as before; collapsed or in the desktop client there is no host, and the page
// keeps its detail inline.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, renderHook } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-28';

vi.mock('./ChatContext', () => ({ useChat: () => ({ isDriftMode: false }) }));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
// The panel's own collapse button, so a test can collapse an OPEN column.
vi.mock('./ChatPanel', async () => {
  const { useChatCollapse } = await import('./chat/ChatCollapseContext');
  return {
    ChatPanel: () => {
      const { onCollapse } = useChatCollapse();
      return (
        <div data-testid="chat-panel">
          <button type="button" onClick={() => onCollapse?.()}>collapse</button>
        </div>
      );
    },
  };
});
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div data-testid="resize-handle" />,
}));
const desktop = vi.hoisted(() => ({ on: false }));
vi.mock('../desktop/bridge', () => ({ isDesktopShell: () => desktop.on }));

import { DocumentShell } from './DocumentShell';
import { useAgentPanel } from './chat/agentPanel';

// spec-648: the column's open state is the shared per-agent store, closed on arrival.
// These cases start from an OPEN column unless they say otherwise.
function setSpecPanelOpen(open: boolean) {
  const { result } = renderHook(() => useAgentPanel('spec'));
  act(() => result.current.setOpen(open));
}
const specPanelOpen = () => renderHook(() => useAgentPanel('spec')).result.current.open;
import { useLeftColumn, useLeftColumnDetail } from './LeftColumn';


/** A page that hands the column a detail, the way the build map does. */
function DetailPage() {
  const { host } = useLeftColumnDetail();
  const { showTab } = useLeftColumn();
  const detail = <p data-testid="the-detail">dec-1 detail</p>;
  return (
    <div>
      <button type="button" onClick={() => showTab('detail')}>open detail</button>
      <button type="button" onClick={() => showTab('assistant')}>back to chat</button>
      {host ? createPortal(detail, host) : <div data-testid="inline">{detail}</div>}
    </div>
  );
}

function shell(page: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
      <DocumentShell>{page}</DocumentShell>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  setSpecPanelOpen(true);
  desktop.on = false;
});

describe('spec-578 ac-28: Assistant | Detail tabs in the left column', () => {
  it('a page with a detail gets the two tabs, Assistant first and selected', () => {
    tagAc(AC);
    shell(<DetailPage />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Spec assistant', 'Detail']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });

  it('the tabs are the prototype\'s segmented pair, each with its icon (t-14)', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-578/acs/ac-52');
    shell(<DetailPage />);
    expect(screen.getByRole('tablist', { name: 'Left column' })).toHaveClass('left-tabs');
    for (const t of screen.getAllByRole('tab')) expect(t.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('the Detail tab shows the page\'s detail; the assistant stays mounted, hidden', () => {
    tagAc(AC);
    shell(<DetailPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    expect(screen.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('the-detail')).toBeVisible();
    expect(screen.getByTestId('the-detail').closest('[data-testid="left-detail"]')).not.toBeNull();
    expect(screen.getByTestId('chat-panel')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'back to chat' }));
    expect(screen.getByTestId('chat-panel')).toBeVisible();
    // The tab bar itself switches too.
    fireEvent.click(screen.getByRole('tab', { name: 'Detail' }));
    expect(screen.getByTestId('the-detail')).toBeVisible();
  });

  it('a page without a detail sees the column as before: no tabs', () => {
    tagAc(AC);
    shell(<div data-testid="content">reading lens</div>);
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });

  it('collapsed (the panel is closed) there is no host: the page keeps its detail inline', () => {
    tagAc(AC);
    setSpecPanelOpen(false);
    shell(<DetailPage />);
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    expect(screen.getByTestId('inline')).toContainElement(screen.getByTestId('the-detail'));
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });

  it('in the desktop client there is no column and no host, as today', () => {
    tagAc(AC);
    desktop.on = true;
    shell(<DetailPage />);
    expect(screen.queryByTestId('chat-panel')).toBeNull();
    expect(screen.getByTestId('inline')).toContainElement(screen.getByTestId('the-detail'));
  });

  it('when the page leaves, the tabs go and the assistant is back', () => {
    tagAc(AC);
    const { rerender } = shell(<DetailPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    act(() => {
      rerender(
        <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
          <DocumentShell>
            <div>another lens</div>
          </DocumentShell>
        </MemoryRouter>,
      );
    });
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });

  it('the hidden assistant keeps its layout (visibility, not display), so its scroll follows a stream (#762 review L1)', () => {
    tagAc(AC);
    shell(<DetailPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    const chatPane = screen.getByTestId('chat-panel').parentElement!;
    expect(chatPane).not.toHaveAttribute('hidden');
    expect(chatPane).toHaveStyle({ visibility: 'hidden' });
    expect(chatPane).toHaveAttribute('aria-hidden', 'true');
  });

  // spec-588 dec-2 reversed the two #762 review tests that stood here (a selection while
  // collapsed left the tab alone; expanding always opened on the Assistant): asking for
  // a tab while collapsed now expands the column on it, and an expand keeps the tab last
  // shown. DocumentShell.spec-588.test.tsx pins the new behaviour.

  it('without a detail, the detail host is no tabpanel', () => {
    shell(<div>reading lens</div>);
    expect(screen.getByTestId('left-detail')).not.toHaveAttribute('role');
  });
});

