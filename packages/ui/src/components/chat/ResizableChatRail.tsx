// spec-389 t-1 (dec-1): the shared drag-resizable chat rail. Extracted from the
// scaffold-inspect surface (spec-360) into ONE reusable component so every
// surface that docks an in-app agent (scaffold, standards, issues) gets the same
// drag-resizable rail (ac-1/ac-5) instead of a copy per page. Width is clamped
// and persisted under a per-surface storage key. Desktop only (`hidden md:flex`).
//
// spec-648: the rail is CLOSED until the page's Ask button opens it. Closed means
// absent — no strip — so the page has the whole width; the open state is the shared
// per-agent store (agentPanel.ts), never localStorage, so every visit arrives closed.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChatCollapseProvider } from './ChatCollapseContext';
import { registerAgentPanelHost, useAgentPanel, type AgentPanelId } from './agentPanel';
// spec-415 (dec-2): the width bounds now live in one shared module so the rail floor
// and the drift panel's floor (DocumentShell.tsx) can't diverge again.
import { CHAT_MIN_W, CHAT_DEFAULT_W, CHAT_MAX_W } from './chatPanelWidth';

export interface ResizableChatRailProps {
  /** Which agent this rail docks — the Ask button for the same agent opens it. */
  agent: AgentPanelId;
  /** Per-surface localStorage key, e.g. 'scaffold-chat-width', 'standards-chat-width'. */
  storageKey: string;
  /** The chat panel (or any rail content) to dock. */
  children: ReactNode;
  /** Optional testid on the rail container (e.g. 'standards-assistant-panel'). */
  testId?: string;
  /** Optional testid on the drag handle. */
  handleTestId?: string;
}

export function ResizableChatRail({
  agent,
  storageKey,
  children,
  testId,
  handleTestId,
}: ResizableChatRailProps) {
  const { open, setOpen } = useAgentPanel(agent);
  // While mounted this rail is where `agent` shows, so an action aimed at the agent
  // (Discuss, a focus chip) may open it.
  useEffect(() => registerAgentPanelHost(agent), [agent]);
  const [chatWidth, setChatWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return CHAT_DEFAULT_W;
    const saved = Number(window.localStorage.getItem(storageKey));
    return Number.isFinite(saved) && saved >= CHAT_MIN_W && saved <= CHAT_MAX_W
      ? saved
      : CHAT_DEFAULT_W;
  });

  useEffect(() => {
    window.localStorage.setItem(storageKey, String(chatWidth));
  }, [storageKey, chatWidth]);

  const startChatResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = chatWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.min(
          CHAT_MAX_W,
          Math.max(CHAT_MIN_W, startW + ev.clientX - startX),
        );
        setChatWidth(next);
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
      };
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    },
    [chatWidth],
  );

  // Closed → nothing. After all hooks so the hook order stays stable (rules of hooks).
  if (!open) return null;

  return (
    <aside
      data-testid={testId}
      style={{ width: chatWidth }}
      className="relative hidden md:flex shrink-0 flex-col min-h-0 border-r border-edge"
    >
      <div className="flex-1 min-h-0">
        <ChatCollapseProvider onCollapse={() => setOpen(false)}>
          {children}
        </ChatCollapseProvider>
      </div>
      {/* Drag handle — resize the chat rail. Sits over the right border with a
          wider hit area; highlights on hover/drag. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chat panel"
        data-testid={handleTestId}
        onMouseDown={startChatResize}
        className="absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize transition-colors hover:bg-accent/40"
      />
    </aside>
  );
}
