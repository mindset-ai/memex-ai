// spec-590 t-16 — the header's target date (ac-18).
//
// A target can be set at any time, with or without Specs. "Clear target date" is offered
// only in Plan: once started, a milestone's target can be changed but never cleared (a
// CHECK backs it on the server). The date is a calendar date, `YYYY-MM-DD`, read in GMT
// on the server (dec-6). Whatever the server refuses is shown as it says it.
// On the focus-trapped TagDialogShell.

import { useState, type FormEvent } from 'react';
import { TagDialogShell } from '../../TagDialogShell';
import { Button } from '../../ui/Button';
import { messageOf } from './messageOf';

export interface TargetDialogProps {
  targetDate: string | null;
  /** True in Plan only: a started milestone's target cannot be cleared. */
  canClear: boolean;
  onClose: () => void;
  onSave: (targetDate: string | null) => Promise<void>;
}

export function TargetDialog({ targetDate, canClear, onClose, onSave }: TargetDialogProps) {
  const [value, setValue] = useState(targetDate ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const write = async (next: string | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(next);
    } catch (err) {
      setError(messageOf(err, 'Could not save the target date.'));
      setSaving(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim().length === 0) {
      setError('Choose a date.');
      return;
    }
    void write(value.trim());
  };

  return (
    <TagDialogShell
      title="Target date"
      testId="milestone-target-dialog"
      onClose={onClose}
      footer={
        <>
          {canClear && targetDate && (
            <Button type="button" variant="ghost" size="sm" onClick={() => void write(null)} disabled={saving}>
              Clear target date
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" form="milestone-target-form" disabled={saving}>
            Save
          </Button>
        </>
      }
    >
      <form id="milestone-target-form" noValidate onSubmit={submit} className="space-y-1">
        <label htmlFor="milestone-target-input" className="block text-xs font-medium text-secondary">
          Target date
        </label>
        <input
          id="milestone-target-input"
          type="date"
          data-autofocus
          data-testid="milestone-target-input"
          className="w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        {error && (
          <p role="alert" className="text-sm text-status-danger-text">
            {error}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
