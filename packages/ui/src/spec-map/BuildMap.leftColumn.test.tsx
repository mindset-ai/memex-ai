// spec-578 t-10b (ac-28) — the build map inside the real shell: an item's detail opens
// in the left column's Detail tab, and "Focus chat" brings the Assistant tab back with
// the chip set (dec-7). Outside a shell column (desktop, collapsed — BuildMap.test) the
// detail stays beside the map.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Decision } from '../api/types';
import type { SpecViewModel } from './specViewModel';

const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-28';

const chat = vi.hoisted(() => ({ addContextChip: vi.fn() }));
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ ...chat, isDriftMode: false }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => <div data-testid="chat-panel" /> }));
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div />,
}));

import { DocumentShell } from '../components/DocumentShell';
import { BuildMap } from './BuildMap';
import { useAgentPanel } from '../components/chat/agentPanel';

const openDecision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'open', options: [] } as unknown as Decision;
const task = { id: 't1', seq: 1, title: 'Wire it', status: 'in_progress' };
const model = {
  doc: { id: 'doc', status: 'build' },
  sections: [], qaReports: [], decisions: [openDecision], acs: [], tasks: [task], issues: [], links: [],
  commentsByItemId: new Map(),
} as unknown as SpecViewModel;

function inShell() {
  return render(
    <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
      <DocumentShell>
        <BuildMap model={model} canWrite />
      </DocumentShell>
    </MemoryRouter>,
  );
}
const node = (handle: string) => screen.getByRole('button', { name: new RegExp(`^${handle}\\b`) });

beforeEach(() => {
  window.localStorage.clear();
  chat.addContextChip.mockClear();
  // spec-648: the column arrives closed; these cases start from an opened one.
  const { result } = renderHook(() => useAgentPanel('spec'));
  act(() => result.current.setOpen(true));
});

describe('spec-578 ac-28: the build map hands its detail to the left column', () => {
  it('the column shows Assistant | Detail, and Detail invites a selection before one is made', () => {
    tagAc(AC);
    inShell();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Spec assistant', 'Detail']);
    fireEvent.click(screen.getByRole('tab', { name: 'Detail' }));
    expect(within(screen.getByTestId('left-detail')).getByText(/select an item to see it here/i)).toBeVisible();
  });

  it('clicking a node opens its detail in the Detail tab, not beside the map', () => {
    tagAc(AC);
    inShell();
    fireEvent.click(node('dec-1'));
    expect(screen.getByRole('tab', { name: 'Detail' })).toHaveAttribute('aria-selected', 'true');
    const detail = screen.getByRole('region', { name: 'dec-1' });
    expect(screen.getByTestId('left-detail')).toContainElement(detail);
    expect(screen.getByTestId('chat-panel')).not.toBeVisible();
  });

  it('"Focus chat" brings the Assistant forward with the chip set', () => {
    tagAc(AC);
    inShell();
    fireEvent.click(node('t-1'));
    fireEvent.click(screen.getByTestId('focus-chat'));
    expect(chat.addContextChip).toHaveBeenCalledWith(expect.objectContaining({ type: 'task', id: 't1' }));
    expect(screen.getByRole('tab', { name: 'Spec assistant' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('chat-panel')).toBeVisible();
  });
});
