// spec-page redesign — what every block of the Spec page shares: the Spec as read, who
// is writing, the one comment composer open at a time, and how to re-read and report.
import { createContext, useContext } from 'react';
import type { GuidanceBlock } from '@memex/shared';
import type { SpecViewModel } from '../spec-map/specViewModel';
import type { SpecActivityRow } from '../api/insights';

export interface SpecPageContext {
  model: SpecViewModel;
  canWrite: boolean;
  authorName: string;
  /** The Org's enabled prompt appends, composed into every prompt (std-23). */
  orgBlocks: readonly GuidanceBlock[];
  /** The Spec's activity, newest first (null until first read). */
  activity: SpecActivityRow[] | null;
  /** The current time, ticking, for "3 min ago". */
  now: number;
  /** Whether this person's coding agent has reached Memex over MCP. */
  agentConnected: boolean;
  /** The item whose comment composer is open, or null. */
  composingOn: string | null;
  setComposingOn: (itemId: string | null) => void;
  /** Re-read the Spec after a write this page made. */
  reload: () => void;
  /** A short status line, read out to screen readers. */
  toast: (message: string) => void;
  /** Show a prompt to copy by hand, when the browser refuses the clipboard. */
  showPrompt: (text: string) => void;
}

export const SpecPageCtx = createContext<SpecPageContext | null>(null);

export function useSpecPage(): SpecPageContext {
  const ctx = useContext(SpecPageCtx);
  if (!ctx) throw new Error('useSpecPage must be used inside the Spec page');
  return ctx;
}
