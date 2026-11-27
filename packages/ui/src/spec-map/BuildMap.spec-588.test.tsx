// spec-588 dec-2 — the build map inside the real shell with the left column COLLAPSED.
// From `lg`, selecting an item expands the column on its Detail tab (an ordinary
// expand) and nothing renders beside the map; clearing the selection leaves
// the column open. Below `lg` the detail stays under the map and no column expands.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Decision } from '../api/types';
import type { SpecViewModel } from './specViewModel';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-588';
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn(), isDriftMode: false }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
// The panel's own collapse button, so a test can collapse an OPEN column.
vi.mock('../components/ChatPanel', async () => {
  const { useChatCollapse } = await import('../components/chat/ChatCollapseContext');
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
  Separator: () => <div />,
}));
const desktop = vi.hoisted(() => ({ on: false }));
vi.mock('../desktop/bridge', () => ({ isDesktopShell: () => desktop.on }));

import { DocumentShell } from '../components/DocumentShell';
import { BuildMap } from './BuildMap';
import { useAgentPanel } from '../components/chat/agentPanel';

// spec-648: the column's open state is the shared per-agent store (no localStorage).
function specPanel() {
  return renderHook(() => useAgentPanel('spec')).result.current;
}
const specPanelOpen = () => specPanel().open;
const resolved = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] } as unknown as Decision;
const model = {
  doc: { id: 'doc', status: 'build' },
  sections: [], qaReports: [], decisions: [resolved], acs: [], tasks: [], issues: [], links: [],
  commentsByItemId: new Map(),
} as unknown as SpecViewModel;

/** The viewport width the `lg` query answers for. */
function viewport(wide: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width') ? wide : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function collapsedShell() {
  const panel = specPanel();
  act(() => panel.setOpen(false));
  return render(
    <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
      <DocumentShell>
        <BuildMap model={model} canEdit canWrite />
      </DocumentShell>
    </MemoryRouter>,
  );
}
const node = (handle: string) => screen.getByRole('button', { name: new RegExp(`^${handle}\\b`) });
const original = window.matchMedia;

beforeEach(() => {
  window.localStorage.clear();
  desktop.on = false;
});
afterEach(() => {
  window.matchMedia = original;
});

describe('spec-588 dec-2: a selection while collapsed', () => {
  it('from lg, expands the column on Detail with the item, nothing beside the map, and the expand persists', () => {
    tagAc(ac(9));
    tagAc(ac(3));
    tagAc(ac(4));
    viewport(true);
    collapsedShell();
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    fireEvent.click(node('dec-1'));
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true');
    const detail = screen.getByRole('region', { name: 'dec-1' });
    expect(screen.getByTestId('left-detail')).toContainElement(detail);
    expect(screen.getAllByRole('region', { name: 'dec-1' })).toHaveLength(1);
    expect(specPanelOpen()).toBe(true);
    // The Assistant stays one click away.
    fireEvent.click(screen.getByRole('tab', { name: 'Spec assistant' }));
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });

  it('clearing the selection (Escape, or a second click) leaves the column open', () => {
    tagAc(ac(10));
    viewport(true);
    collapsedShell();
    fireEvent.click(node('dec-1'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    fireEvent.click(node('dec-1'));
    fireEvent.click(node('dec-1'));
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    expect(specPanelOpen()).toBe(true);
  });

  it('from lg, collapsing the column again keeps the selection but shows no detail beside the map', () => {
    tagAc(ac(4));
    viewport(true);
    collapsedShell();
    fireEvent.click(node('dec-1'));
    expect(screen.getByTestId('left-detail')).toContainElement(screen.getByRole('region', { name: 'dec-1' }));
    // Collapse from the Detail tab: the control is in the tab bar (dec-3).
    fireEvent.click(screen.getByRole('button', { name: 'Collapse agent panel' }));
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    expect(node('dec-1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('region', { name: 'dec-1' })).toBeNull();
  });

  it('below lg, the detail stays inline and no column expands', () => {
    tagAc(ac(11));
    viewport(false);
    collapsedShell();
    fireEvent.click(node('dec-1'));
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
    expect(screen.queryByTestId('left-detail')).toBeNull();
    expect(specPanelOpen()).toBe(false);
  });

  it('in the desktop shell, the detail stays inline and no column appears', () => {
    tagAc(ac(11));
    viewport(true);
    desktop.on = true;
    collapsedShell();
    fireEvent.click(node('dec-1'));
    expect(screen.queryByTestId('chat-panel')).toBeNull();
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
  });
});
