// spec-588 — the left column collapses without rebuilding the page (dec-1), and a page
// that asks for a tab while the column is collapsed expands it on that tab (dec-2).
//
// dec-1: the shell renders ONE tree, open or collapsed, so a page under it mounts once
// and keeps its state (lens, selection, scroll) across any number of toggles. Before
// spec-588 the collapsed and open shells placed the page at different positions, and
// React rebuilt it on every toggle.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-588';
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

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
// jsdom has no layout, so the panel library's sizing is out of reach here: the mock
// keeps its tree shape (the thing dec-1 is about) and drops sizing.
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div data-testid="resize-handle" />,
}));
const desktop = vi.hoisted(() => ({ on: false }));
vi.mock('../desktop/bridge', () => ({ isDesktopShell: () => desktop.on }));

import { DocumentShell } from './DocumentShell';
import { useLeftColumn, useLeftColumnDetail } from './LeftColumn';

const SPEC_KEY = 'memex:doc-chat-collapsed:spec';
let mounts = 0;

/** A page with state of its own, which a rebuild would lose. */
function StatefulPage() {
  const [lens, setLens] = useState('specify');
  useEffect(() => {
    mounts += 1;
  }, []);
  return (
    <div>
      <button type="button" onClick={() => setLens('build')}>read build</button>
      <p data-testid="lens">{lens}</p>
    </div>
  );
}

/** A page that hands the column a detail, the way the build map does. */
function DetailPage() {
  const { host } = useLeftColumnDetail();
  const { showTab } = useLeftColumn();
  const detail = <p data-testid="the-detail">dec-1 detail</p>;
  return (
    <div>
      <button type="button" onClick={() => showTab('detail')}>open detail</button>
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

const collapse = () => fireEvent.click(screen.getByText('collapse'));
const expand = () => fireEvent.click(screen.getByTestId('doc-chat-collapsed'));

beforeEach(() => {
  window.localStorage.clear();
  desktop.on = false;
  mounts = 0;
});

describe('spec-588 dec-1: one tree, open or collapsed', () => {
  it('a page under the shell mounts once and keeps its state across collapse and expand', () => {
    tagAc(ac(6));
    tagAc(ac(1));
    tagAc(ac(2));
    shell(<StatefulPage />);
    fireEvent.click(screen.getByRole('button', { name: 'read build' }));
    collapse();
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    expect(screen.getByTestId('lens')).toHaveTextContent('build');
    expand();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
    collapse();
    expand();
    expect(screen.getByTestId('lens')).toHaveTextContent('build');
    expect(mounts).toBe(1);
  });

  it('a page that starts collapsed also survives the expand', () => {
    tagAc(ac(6));
    window.localStorage.setItem(SPEC_KEY, '1');
    shell(<StatefulPage />);
    fireEvent.click(screen.getByRole('button', { name: 'read build' }));
    expand();
    expect(screen.getByTestId('lens')).toHaveTextContent('build');
    expect(mounts).toBe(1);
  });

  it('the collapsed preference persists both ways and is honoured on load', () => {
    tagAc(ac(7));
    const first = shell(<StatefulPage />);
    collapse();
    expect(window.localStorage.getItem(SPEC_KEY)).toBe('1');
    first.unmount();
    const second = shell(<StatefulPage />);
    expect(screen.getByTestId('doc-chat-collapsed')).toBeInTheDocument();
    expand();
    expect(window.localStorage.getItem(SPEC_KEY)).toBe('0');
    second.unmount();
    shell(<StatefulPage />);
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('the desktop-hosted shell renders no column and no strip, even with a stored collapse', () => {
    tagAc(ac(8));
    desktop.on = true;
    window.localStorage.setItem(SPEC_KEY, '1');
    shell(<StatefulPage />);
    expect(screen.queryByTestId('chat-panel')).toBeNull();
    expect(screen.queryByTestId('doc-chat-collapsed')).toBeNull();
    expect(screen.getByTestId('lens')).toBeInTheDocument();
  });
});

describe('spec-588 dec-2: a tab asked for while collapsed expands the column on it', () => {
  it('showTab while collapsed expands the column on that tab, and persists the expand', () => {
    tagAc(ac(9));
    window.localStorage.setItem(SPEC_KEY, '1');
    shell(<DetailPage />);
    expect(screen.getByTestId('inline')).toContainElement(screen.getByTestId('the-detail'));
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    expect(screen.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('the-detail').closest('[data-testid="left-detail"]')).not.toBeNull();
    expect(screen.queryByTestId('inline')).toBeNull();
    expect(window.localStorage.getItem(SPEC_KEY)).toBe('0');
  });

  it('collapse then expand by its own control shows the tab that was showing', () => {
    tagAc(ac(12));
    shell(<DetailPage />);
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    collapse();
    expand();
    expect(screen.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('the-detail')).toBeVisible();
  });

  it('a column collapsed on the Assistant tab expands on the Assistant tab', () => {
    tagAc(ac(12));
    shell(<DetailPage />);
    collapse();
    expand();
    expect(screen.getByRole('tab', { name: 'Spec assistant' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });
});
