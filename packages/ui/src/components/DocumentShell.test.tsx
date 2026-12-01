// spec-648 (ac-1, ac-10): the Spec assistant in DocumentShell is CLOSED on arrival and
// opens on demand. Its open state is the shared per-agent store, not localStorage: the
// Ask button for the same agent opens it, the panel's collapse control closes it, a
// stored preference from before spec-648 is ignored, and an opened panel stays open
// when the page under it changes (a new shell mounts for the next Spec).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-648';
const AC_CLOSED_ON_ARRIVAL = `${SPEC}/acs/ac-1`;
const AC_STORE = `${SPEC}/acs/ac-10`;

vi.mock('./AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ canWrite: true }),
}));
vi.mock('./ChatPanel', async () => {
  const { useChatCollapse } = await import('./chat/ChatCollapseContext');
  return {
    ChatPanel: () => {
      const { onCollapse } = useChatCollapse();
      return (
        <div data-testid="chat-panel">
          <button type="button" data-testid="chat-collapse" onClick={onCollapse}>
            collapse
          </button>
        </div>
      );
    },
  };
});
// react-resizable-panels measures layout — render its parts as plain wrappers so
// the open branch mounts cleanly in jsdom.
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div data-testid="resize-handle" />,
}));

import { DocumentShell } from './DocumentShell';
import { AskButton } from './chat/AskButton';
import { useAgentPanel } from './chat/agentPanel';

function renderShell(withAsk = true) {
  return render(
    <MemoryRouter>
      {withAsk && <AskButton agent="spec" />}
      <DocumentShell>
        <div data-testid="content">page</div>
      </DocumentShell>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  // The store outlives a render by design; start every case from a closed panel.
  const { result } = renderHook(() => useAgentPanel('spec'));
  act(() => result.current.setOpen(false));
});

describe('DocumentShell — the Spec assistant opens on demand (spec-648)', () => {
  it('arrives closed: the page renders and the assistant does not', () => {
    tagAc(AC_CLOSED_ON_ARRIVAL);
    renderShell();
    expect(screen.getByTestId('content')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('ask-agent-button')).toHaveAttribute('aria-pressed', 'false');
  });

  it('a pre-spec-648 stored "open" preference does not open it', () => {
    tagAc(AC_STORE);
    window.localStorage.setItem('memex:doc-chat-collapsed:spec', '0');
    renderShell();
    expect(screen.queryByTestId('chat-panel')).not.toBeInTheDocument();
  });

  it('the Ask button opens it and the panel collapse closes it, writing nothing to localStorage', () => {
    tagAc(AC_CLOSED_ON_ARRIVAL);
    tagAc(AC_STORE);
    renderShell();
    fireEvent.click(screen.getByTestId('ask-agent-button'));
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
    expect(screen.getByTestId('ask-agent-button')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('chat-collapse'));
    expect(screen.queryByTestId('chat-panel')).not.toBeInTheDocument();
    expect(Object.keys(window.localStorage).filter((k) => k.includes('collapsed'))).toEqual([]);
  });

  it('landing on a just-created Spec (spec-482 creationLanding) opens it for the recap', () => {
    tagAc(AC_CLOSED_ON_ARRIVAL);
    render(
      <MemoryRouter initialEntries={[{ pathname: '/ns/mx/specs/spec-1', state: { creationLanding: true } }]}>
        <DocumentShell>
          <div data-testid="content">page</div>
        </DocumentShell>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('an opened assistant stays open on the next page that mounts the shell', () => {
    tagAc(AC_STORE);
    const first = renderShell();
    fireEvent.click(screen.getByTestId('ask-agent-button'));
    first.unmount();
    // The next Spec: a fresh shell, no Ask click.
    renderShell(false);
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });
});
