// spec-599 t-5 — the confirm button of a tag dialog, in one place: press once, the action
// runs, the dialog closes on success; a failure stays in the dialog as the server's plain
// reason with the button live again to retry (spec-418 ac-34). A refusal the page answers
// with a different dialog (a stale page meeting TAG_CARRIED_BY_SPECS or
// TAG_MILESTONE_BOUND) resolves the action instead, and the page swaps the dialog itself.

import { useState } from 'react';

export interface DialogAction {
  submitting: boolean;
  /** The server's plain reason for the last failure, or null. */
  error: string | null;
  run: () => Promise<void>;
}

export function useDialogAction(action: () => Promise<void>, onDone: () => void): DialogAction {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return { submitting, error, run };
}
