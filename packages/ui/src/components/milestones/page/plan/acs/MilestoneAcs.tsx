// spec-590 t-16 — Milestone acceptance (Design & UX § Plan): the milestone's own ACs,
// business acceptance signed off by the owner. Added with "+ Add milestone AC" and
// edited in place, through the milestone's own AC routes (addMilestoneAc /
// editMilestoneAc) — never a Spec's `acs`. Statements are plain text. A blank statement,
// or one over the server's cap (MILESTONE_AC_STATEMENT_MAX, read from @memex/shared,
// std-50), is stopped here; anything else the server refuses is shown as it says it.
// Every refusal is announced (role alert) and tied to the field.
//
// t-30 item 20: each AC is a row, not a card: the circle glyph (MapGlyph kind 'ac';
// pending ○ until accepted, settled ✓ once spec-591 accepts it), the statement, an
// "Open" pill while `acceptedAt` is null, and a muted sub-line "ac-N · The owner accepts
// it at sign-off". Accepting and its evidence are spec-591's. Edit stays, a quiet text
// action.

import { useState, type FormEvent } from 'react';
import {
  MILESTONE_AC_STATEMENT_MAX,
  addMilestoneAc,
  editMilestoneAc,
  type MilestoneAcView,
} from '../../../../../api/milestones';
import { MapGlyph } from '../../../../../spec-map/MapGlyph';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';
import { SectionHeading } from '../../SectionHeading';

export interface MilestoneAcsProps {
  handle: string;
  acs: readonly MilestoneAcView[];
  canWrite: boolean;
  onChanged: () => void;
}

const HELPER = 'Business acceptance, signed off by the owner.';
const NONE_YET = 'No acceptance criteria yet. These are business acceptance, signed off by the owner.';
const BLANK = 'Write the AC first.';
const TOO_LONG = `An AC must be at most ${MILESTONE_AC_STATEMENT_MAX.toLocaleString('en-GB')} characters.`;
const INPUT =
  'w-full rounded-md border border-edge bg-surface px-2.5 py-1.5 text-sm text-primary focus:outline-2 focus:outline-accent min-h-16';

export function MilestoneAcs({ handle, acs, canWrite, onChanged }: MilestoneAcsProps) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <section className="space-y-2" aria-labelledby="milestone-acs-heading" data-testid="milestone-acs">
      <SectionHeading id="milestone-acs-heading" helper={acs.length > 0 ? HELPER : undefined}>
        Milestone acceptance
      </SectionHeading>
      {acs.length === 0 && <p className="text-sm text-secondary">{NONE_YET}</p>}
      <ul>
        {acs.map((ac) =>
          editing === ac.handle ? (
            <li key={ac.id} className="border-b border-edge-subtle py-2.5">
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
            <AcRow key={ac.id} ac={ac} onEdit={canWrite ? () => setEditing(ac.handle) : undefined} />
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
          <Button type="button" variant="secondary" onClick={() => setAdding(true)}>
            + Add milestone AC
          </Button>
        ))}
    </section>
  );
}

function AcRow({ ac, onEdit }: { ac: MilestoneAcView; onEdit?: () => void }) {
  const open = ac.acceptedAt === null;
  return (
    <li
      data-testid="milestone-ac"
      className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-start gap-2.5 border-b border-edge-subtle py-2.5 text-sm"
    >
      <span className="pt-0.5">
        <MapGlyph kind="ac" state={open ? 'pending' : 'settled'} size={18} />
      </span>
      <div className="min-w-0">
        <p data-testid="milestone-ac-statement" className="whitespace-pre-wrap text-primary">
          {ac.statement}
        </p>
        <p data-testid="milestone-ac-sub" className="mt-0.5 text-xs text-muted">
          <span className="font-mono">{ac.handle}</span>
          {open && ' · The owner accepts it at sign-off'}
        </p>
      </div>
      <div className="flex flex-none items-center gap-2">
        {open && (
          <span
            data-testid="milestone-ac-open"
            className="rounded-full border border-status-neutral-border bg-status-neutral-bg px-2 py-0.5 text-[11px] font-medium text-status-neutral-text"
          >
            Open
          </span>
        )}
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${ac.handle}`}
            className="text-xs text-muted hover:text-primary focus-visible:text-primary"
          >
            Edit
          </button>
        )}
      </div>
    </li>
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
  const errorId = `${id}-error`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = statement.trim();
    if (trimmed.length === 0 || trimmed.length > MILESTONE_AC_STATEMENT_MAX) {
      setError(trimmed.length === 0 ? BLANK : TOO_LONG);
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
      <textarea
        id={id}
        className={INPUT}
        value={statement}
        onChange={(e) => setStatement(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoFocus
      />
      {error && (
        <p id={errorId} role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {submitText}
        </Button>
      </div>
    </form>
  );
}
