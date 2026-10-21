// spec-590 t-16 — the need's references (dec-5, ac-17, c-30).
//
// Each reference is plain text: its kind, its label and its note are React text
// children — never markdown, never HTML — and its link is an <a href> built from the
// stored, server-normalised URL, opened in a new tab with rel="noopener noreferrer". A
// URL that is somehow not http(s) is shown as text and never linked: the server refuses
// them on write, and this is the second line of defence.
//
// The REST PATCH replaces the whole list, so a write must start from the list as last
// written, not from props the page has not reloaded yet: the list shown is local, taken
// from props whenever no write is in flight, and every write builds on it. One write at
// a time: while one is in flight, Remove and "+ Add a reference" are disabled. At 50 the
// add is no longer offered, and the line says why.

import { useEffect, useRef, useState } from 'react';
import {
  MILESTONE_REFERENCE_LIMITS,
  updateMilestone,
  type MilestoneReference,
} from '../../../../../api/milestones';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';
import { ReferenceDialog } from './ReferenceDialog';
import { REFERENCE_KIND_LABELS, safeHref } from './referenceForm';

export interface MilestoneReferencesProps {
  handle: string;
  references: readonly MilestoneReference[];
  canWrite: boolean;
  onChanged: () => void;
}

export function MilestoneReferences({ handle, references, canWrite, onChanged }: MilestoneReferencesProps) {
  const [list, setList] = useState<readonly MilestoneReference[]>(references);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = list.length >= MILESTONE_REFERENCE_LIMITS.count;

  // The server's list wins whenever nothing of ours is in flight.
  useEffect(() => {
    if (!savingRef.current) setList(references);
  }, [references]);

  /** Write `next`, built from the list as last written; throws the server's refusal. */
  const write = async (next: readonly MilestoneReference[]) => {
    savingRef.current = true;
    setSaving(true);
    try {
      await updateMilestone(handle, { references: [...next] });
      setList(next);
      onChanged();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const remove = async (index: number) => {
    if (savingRef.current) return;
    setError(null);
    try {
      await write(list.filter((_, i) => i !== index));
    } catch (err) {
      setError(messageOf(err, 'Could not remove the reference.'));
    }
  };

  return (
    <section className="space-y-2" aria-labelledby="milestone-references-heading" data-testid="milestone-references">
      <h3 id="milestone-references-heading" className="text-sm font-semibold text-heading">
        References
      </h3>
      {list.length === 0 && <p className="text-sm text-muted">No references yet.</p>}
      <ul className="space-y-2">
        {list.map((r, i) => (
          <ReferenceItem
            key={`${i}-${r.url}`}
            reference={r}
            disabled={saving}
            onRemove={canWrite ? () => void remove(i) : undefined}
          />
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      {canWrite && !full && (
        <Button type="button" variant="secondary" size="sm" onClick={() => setAdding(true)} disabled={saving}>
          + Add a reference
        </Button>
      )}
      {canWrite && full && (
        <p className="text-xs text-muted">{`A milestone has at most ${MILESTONE_REFERENCE_LIMITS.count} references.`}</p>
      )}
      {adding && (
        <ReferenceDialog
          existingCount={list.length}
          onClose={() => setAdding(false)}
          onSave={async (reference) => {
            if (savingRef.current) return;
            await write([...list, reference]);
            setAdding(false);
          }}
        />
      )}
    </section>
  );
}

function ReferenceItem({
  reference,
  disabled,
  onRemove,
}: {
  reference: MilestoneReference;
  disabled: boolean;
  onRemove?: () => void;
}) {
  const href = safeHref(reference.url);
  return (
    <li data-testid="milestone-reference" className="rounded-md border border-edge-subtle px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <span className="mr-2 text-[11px] font-medium uppercase tracking-wide text-muted">
            {REFERENCE_KIND_LABELS[reference.kind] ?? reference.kind}
          </span>
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-accent hover:underline wrap-break-word"
            >
              {reference.label}
            </a>
          ) : (
            <span className="font-medium text-primary">{reference.label}</span>
          )}
          {reference.note && <p className="whitespace-pre-wrap text-secondary">{reference.note}</p>}
        </div>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            disabled={disabled}
            aria-label={`Remove reference ${reference.label}`}
            className="flex-none text-xs text-muted hover:text-primary disabled:opacity-50"
          >
            Remove
          </button>
        )}
      </div>
    </li>
  );
}
