// spec-591 t-11 — a required reason in a sign-off dialog (Won't do, Move, Won't fix, and
// the reopen of "Reopen and create task"): trimmed, non-blank and at most the shared cap
// the server checks too (reasonProblem, std-50), checked before anything is sent. When it
// is wrong the problem is shown and focus goes back to the field.

import { useRef, useState } from 'react';
import { reasonProblem } from '../reasonProblem';

export function useReason(max: number) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  /** The trimmed reason, or null (with the problem shown) when it can't be sent. */
  const check = (): string | null => {
    const trimmed = value.trim();
    const problem = reasonProblem(trimmed, max);
    setError(problem);
    if (problem) {
      ref.current?.focus();
      return null;
    }
    return trimmed;
  };

  return { value, setValue, error, setError, ref, check };
}
