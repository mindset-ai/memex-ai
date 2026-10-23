// spec-591 t-11 — what a sign-off dialog hands back to the Sign off view once its act has
// committed: where focus goes (the dialog's row may be gone after the reload), a line for
// the polite announcer, and the server's notes and std-53 warnings, shown as sent.

/** The section whose heading takes focus after a settle. */
export type SettleFocus = 'specs' | 'issues';

export interface Settled {
  focus: SettleFocus;
  announce: string;
  notes: readonly string[];
  /** std-53: the act stands, but a step after its commit did not. Never retried. */
  warnings: readonly string[];
}

export function settled(focus: SettleFocus, announce: string, reply: { notes?: readonly string[]; warnings?: readonly string[] }): Settled {
  return { focus, announce, notes: reply.notes ?? [], warnings: reply.warnings ?? [] };
}
