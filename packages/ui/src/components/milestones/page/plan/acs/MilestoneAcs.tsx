// spec-590 t-16 — Milestone acceptance (Design & UX § Plan): the milestone's own ACs,
// business acceptance signed off by the owner. Added with "+ Add milestone AC" and
// edited in place, through the milestone's own AC routes (addMilestoneAc /
// editMilestoneAc) — never a Spec's `acs`. Statements are plain text. A blank statement
// is stopped here; anything else the server refuses is shown as it says it.

import { useState, type FormEvent } from 'react';
import { addMilestoneAc, editMilestoneAc, type MilestoneAcView } from '../../../../../api/milestones';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';

export interface MilestoneAcsProps {
  handle: string;
  acs: readonly MilestoneAcView[];
  canWrite: boolean;
  onChanged: () => void;
}

const BLANK = 'Write the AC first.';
const INPUT =
  'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent min-h-16';

export function MilestoneAcs({ handle, acs, canWrite, onChanged }: MilestoneAcsProps) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <section className="space-y-2" aria-labelledby="milestone-acs-heading" data-testid="milestone-acs">
      <h2 id="milestone-acs-heading" className="text-base font-semibold text-heading">
        Milestone acceptance
      </h2>
      <p className="text-xs text-muted">Business acceptance, signed off by the owner</p>
      {acs.length === 0 && <p className="text-sm text-muted">No milestone ACs yet.</p>}
      <ul className="space-y-2">
        {acs.map((ac) =>
          editing === ac.handle ? (
            <li key={ac.id}>
              <StatementForm
                label={`Edit ${ac.handle}`}
                initial={ac.statement}
                submitText="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (statement) => {
                  await editMilestoneAc(handle, ac.handle, statement);
                  setEditing(null);
                  onChanged();
                }}
              />
            </li>
          ) : (
            <li
              key={ac.id}
              data-testid="milestone-ac"
              className="flex items-start gap-2 rounded-md border border-edge-subtle px-3 py-2 text-sm"
            >
              <span className="flex-none font-mono text-xs text-muted">{ac.handle}</span>
              <span className="flex-1 whitespace-pre-wrap text-primary">{ac.statement}</span>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => setEditing(ac.handle)}
                  aria-label={`Edit ${ac.handle}`}
                  className="flex-none text-xs text-muted hover:text-primary"
                >
                  Edit
                </button>
              )}
            </li>
          ),
        )}
      </ul>
      {canWrite &&
        (adding ? (
          <StatementForm
            label="New milestone AC"
            initial=""
            submitText="Add AC"
            onCancel={() => setAdding(false)}
            onSubmit={async (statement) => {
              await addMilestoneAc(handle, statement);
              setAdding(false);
              onChanged();
            }}
          />
        ) : (
          <Button type="button" variant="secondary" size="sm" onClick={() => setAdding(true)}>
            + Add milestone AC
          </Button>
        ))}
    </section>
  );
}

function StatementForm({
  label,
  initial,
  submitText,
  onCancel,
  onSubmit,
}: {
  label: string;
  initial: string;
  submitText: string;
  onCancel: () => void;
  onSubmit: (statement: string) => Promise<void>;
}) {
  const [statement, setStatement] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = `milestone-ac-${label.replace(/\W+/g, '-').toLowerCase()}`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (statement.trim().length === 0) {
      setError(BLANK);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(statement.trim());
    } catch (err) {
      setError(messageOf(err, 'Could not save the AC.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea id={id} className={INPUT} value={statement} onChange={(e) => setStatement(e.target.value)} autoFocus />
      {error && (
        <p role={error === BLANK ? undefined : 'alert'} className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {submitText}
        </Button>
      </div>
    </form>
  );
}
