// spec-648 (ac-1, ac-10): whether each in-app agent's panel is open.
//
// Every page with an agent arrives with its panel CLOSED; the page header's Ask button
// (AskButton) opens it beside the page, and the panel's own collapse control closes it.
// The state is per agent and lives in this module, not in a component and not in
// localStorage:
//   - not in a component, because the Ask button (in the page header) and the shell
//     that docks the panel (ResizableChatRail / DocumentShell) are different subtrees,
//     and because the state must outlive a route change — a panel opened on one
//     Standards page stays open while you move to the next one (the same agent);
//   - not in localStorage, because a stored "open" would make the next visit arrive
//     open, which is exactly what this Spec removes. A reload closes everything.
//
// std-38 is untouched: which ChatPanel renders and which mode it runs in are still
// decided by the page (its Opening*Controller); this only decides whether it is shown.

import { useCallback, useSyncExternalStore } from 'react';

/** The in-app agents that dock beside a page. One open/closed state each. */
export type AgentPanelId = 'standards' | 'skills' | 'drift' | 'issues' | 'scaffold' | 'spec';

const openAgents = new Set<AgentPanelId>();
const listeners = new Set<() => void>();
// The shells mounted right now that dock each agent (ResizableChatRail, DocumentShell).
// A send or a focus aimed at an agent whose panel is closed opens it only when a shell
// is there to show it (ChatContext).
const hosts = new Map<AgentPanelId, number>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setAgentOpen(agent: AgentPanelId, open: boolean): void {
  if (openAgents.has(agent) === open) return;
  if (open) openAgents.add(agent);
  else openAgents.delete(agent);
  for (const listener of listeners) listener();
}

export interface AgentPanelState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** One agent's panel state, shared by every component that names the same agent. */
export function useAgentPanel(agent: AgentPanelId): AgentPanelState {
  const open = useSyncExternalStore(
    subscribe,
    () => openAgents.has(agent),
    () => false,
  );
  const setOpen = useCallback((next: boolean) => setAgentOpen(agent, next), [agent]);
  return { open, setOpen };
}

/**
 * A shell that docks `agent`'s panel announces itself while it is mounted. Returns the
 * matching withdrawal, for a useEffect cleanup.
 */
export function registerAgentPanelHost(agent: AgentPanelId): () => void {
  hosts.set(agent, (hosts.get(agent) ?? 0) + 1);
  return () => {
    const n = (hosts.get(agent) ?? 1) - 1;
    if (n <= 0) hosts.delete(agent);
    else hosts.set(agent, n);
  };
}

/**
 * Whether a mounted shell docks `agent`'s panel; when one does, the panel is opened if
 * it is closed. Every action aimed at an agent (Discuss, Resolve, a focus chip) goes
 * through this (ChatContext), so a panel that starts closed (spec-648) never swallows
 * the action it was asked for. False means no shell here shows that agent.
 */
export function revealAgentPanel(agent: AgentPanelId): boolean {
  if (!hosts.has(agent)) return false;
  setAgentOpen(agent, true);
  return true;
}
