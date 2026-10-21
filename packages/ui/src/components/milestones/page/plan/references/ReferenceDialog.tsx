// spec-590 t-16 — the "Add a reference" dialog: kind, label, link and an optional note.
// On the focus-trapped TagDialogShell (Escape closes, focus returns to the opener). The
// client checks mirror the server's (referenceForm.ts); a refusal the server still sends
// is shown as returned, and the dialog stays open with what was typed.

import { useState, type FormEvent } from 'react';
import type { MilestoneReference } from '../../../../../api/milestones';
import { TagDialogShell } from '../../../../TagDialogShell';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';
import {
  REFERENCE_KIND_LABELS,
  REFERENCE_KINDS,
  toReference,
  validateReference,
  type ReferenceErrors,
  type ReferenceValues,
} from './referenceForm';

export interface ReferenceDialogProps {
  existingCount: number;
  onClose: () => void;
  onSave: (reference: MilestoneReference) => Promise<void>;
}

const INPUT =
  'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent';

export function ReferenceDialog({ existingCount, onClose, onSave }: ReferenceDialogProps) {
  const [values, setValues] = useState<ReferenceValues>({ kind: 'link', label: '', url: '', note: '' });
  const [errors, setErrors] = useState<ReferenceErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof ReferenceValues>(key: K, value: ReferenceValues[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const found = validateReference(values, existingCount);
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    try {
      await onSave(toReference(values));
    } catch (err) {
      setServerError(messageOf(err, 'Could not add the reference.'));
      setSaving(false);
    }
  };

  const fieldError = (key: keyof ReferenceErrors) =>
    errors[key] ? (
      <p id={`milestone-reference-${key}-error`} className="text-xs text-status-danger-text">
        {errors[key]}
      </p>
    ) : null;
  const describedBy = (key: keyof ReferenceErrors) => (errors[key] ? `milestone-reference-${key}-error` : undefined);

  return (
    <TagDialogShell
      title="Add a reference"
      testId="milestone-reference-dialog"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" form="milestone-reference-form" disabled={saving}>
            Add reference
          </Button>
        </>
      }
    >
      <form id="milestone-reference-form" noValidate onSubmit={submit} className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="milestone-reference-kind" className="block text-xs font-medium text-secondary">
            Kind
          </label>
          <select
            id="milestone-reference-kind"
            className={INPUT}
            value={values.kind}
            onChange={(e) => set('kind', e.target.value as ReferenceValues['kind'])}
          >
            {REFERENCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {REFERENCE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="milestone-reference-label" className="block text-xs font-medium text-secondary">
            Label
          </label>
          <input
            id="milestone-reference-label"
            data-autofocus
            className={INPUT}
            value={values.label}
            onChange={(e) => set('label', e.target.value)}
            aria-invalid={errors.label ? true : undefined}
            aria-describedby={describedBy('label')}
          />
          {fieldError('label')}
        </div>
        <div className="space-y-1">
          <label htmlFor="milestone-reference-url" className="block text-xs font-medium text-secondary">
            Link
          </label>
          <input
            id="milestone-reference-url"
            type="url"
            inputMode="url"
            placeholder="https://"
            className={INPUT}
            value={values.url}
            onChange={(e) => set('url', e.target.value)}
            aria-invalid={errors.url ? true : undefined}
            aria-describedby={describedBy('url')}
          />
          {fieldError('url')}
        </div>
        <div className="space-y-1">
          <label htmlFor="milestone-reference-note" className="block text-xs font-medium text-secondary">
            Note (optional)
          </label>
          <textarea
            id="milestone-reference-note"
            className={`${INPUT} min-h-16`}
            value={values.note}
            onChange={(e) => set('note', e.target.value)}
            aria-invalid={errors.note ? true : undefined}
            aria-describedby={describedBy('note')}
          />
          {fieldError('note')}
        </div>
        {fieldError('form')}
        {serverError && (
          <p role="alert" className="text-sm text-status-danger-text">
            {serverError}
          </p>
        )}
      </form>
    </TagDialogShell>
  );
}
