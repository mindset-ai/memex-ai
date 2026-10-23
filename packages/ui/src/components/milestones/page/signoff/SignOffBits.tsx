// spec-591 t-11 — the small pieces every Sign off dialog and list shares.
//
// - SignOffWarning: the warning Alert a sign-off dialog carries (the one severity rule:
//   status-warning tokens, never danger). A dialog that shows one confirms with
//   `variant="warning"`; one that doesn't, with the primary button.
// - SignOffNote: a gentle, unstyled line (Verify's note, the pause line): not a warning.
// - PausedPill: spec-589's amber "Paused" marker, in the same existing tokens as the
//   board card's (KanbanColumn's PausedPill, which is not exported). Its text says the
//   state; the who/when/why is the row's own line.
// - ReasonField: a labelled, required reason with its problem announced (role="alert")
//   and tied to the field, as StageReasonDialog's is.

import { forwardRef, type ReactNode } from 'react';

export function SignOffWarning({ children, testId = 'signoff-dialog-warning' }: { children: ReactNode; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
    >
      {children}
    </div>
  );
}

export function SignOffNote({ children, testId = 'signoff-dialog-note' }: { children: ReactNode; testId?: string }) {
  return (
    <p data-testid={testId} className="text-sm text-secondary">
      {children}
    </p>
  );
}

export function PausedPill() {
  return (
    <span
      data-testid="signoff-paused-pill"
      className="inline-flex items-center rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium leading-none text-status-warning-text"
    >
      Paused
    </span>
  );
}

export const FIELD =
  'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export interface ReasonFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  autoFocus?: boolean;
}

export const ReasonField = forwardRef<HTMLTextAreaElement, ReasonFieldProps>(function ReasonField(
  { id, label, value, onChange, error, autoFocus = false },
  ref,
) {
  const errorId = `${id}-error`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-secondary">
        {label}
      </label>
      <textarea
        ref={ref}
        id={id}
        data-autofocus={autoFocus ? true : undefined}
        required
        className={`${FIELD} min-h-16`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
    </div>
  );
});

/** A refusal the server sent, as it said it, announced. */
export function ServerError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-status-danger-text">
      {message}
    </p>
  );
}
