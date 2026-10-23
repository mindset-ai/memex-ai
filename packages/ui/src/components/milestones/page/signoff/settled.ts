// spec-591 t-11 — what a sign-off dialog hands back to the Sign off view once its act has
// committed: where focus goes (the dialog's row may be gone after the reload), a line for
// the polite announcer, and the server's notes and std-53 warnings, shown as sent.

/** The section that takes focus after a settle. */
export type SettleFocus = 'specs' | 'issues';

/** Which act settled it: the kinds of std-35's `milestone.leftover_settled` (t-15). */
export type SettleKind = 'wont_do' | 'move' | 'wont_fix' | 'task' | 'spec';

export interface Settled {
  kind: SettleKind;
  focus: SettleFocus;
  announce: string;
  notes: readonly string[];
  /** std-53: the act stands, but a step after its commit did not. Never retried. */
  warnings: readonly string[];
}

/** A Spec act returns focus to Specs left; every issue act to the open issues. */
function focusFor(kind: SettleKind): SettleFocus {
  return kind === 'wont_do' || kind === 'move' ? 'specs' : 'issues';
}

export function settled(
  kind: SettleKind,
  announce: string,
  reply: { notes?: readonly string[]; warnings?: readonly string[] },
): Settled {
  return { kind, focus: focusFor(kind), announce, notes: reply.notes ?? [], warnings: reply.warnings ?? [] };
}
