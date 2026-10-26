// spec-592 t-1 — the one warn pill the Milestones surfaces share (spec-592's Paused,
// spec-593's "N changes need a reason"; the joint row layout, c-14). The app's existing
// status-warning tokens, as spec-589's Paused pill on the board card (KanbanColumn) and
// Sign off's (SignOffBits) use them: a plain span, never a control or a link, whose words
// say the state, so colour is never the only signal.

import type { ReactNode } from 'react';

export interface WarnPillProps {
  /** The pill's words: the state, in full. */
  children: ReactNode;
  testId: string;
  /** Optional hover line; the words must already make sense without it. */
  title?: string;
  /** For a parent that reads the pill's place (e.g. a row's meta line order). */
  part?: string;
}

export function WarnPill({ children, testId, title, part }: WarnPillProps) {
  return (
    <span
      data-testid={testId}
      data-meta-part={part}
      title={title}
      className="inline-flex shrink-0 items-center rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium leading-none text-status-warning-text"
    >
      {children}
    </span>
  );
}
