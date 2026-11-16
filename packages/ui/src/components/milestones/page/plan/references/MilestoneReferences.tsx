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
//
// t-30 item 19: quiet rows, not cards. Under a thin rule and the REFERENCES label, each
// row is the kind (an accent label) · the linked label · the note, right-aligned and
// muted. The add is a text link naming what can be referenced.
//
// t-33: that link opens one inline row at the end of the list (AddReferenceRow), not a
// dialog. While it is open the link is not offered again; after a save or a cancel,
// focus goes back to it.

//
// spec-603 dec-1 (spec-590 issue-13): every write carries the revision the list was read
// at. If someone changed the milestone since, the server refuses it (409) and nothing is
// written; updateMilestoneList re-reads and re-applies only THIS edit (one add, one
// remove) to the fresh list, so the other person's change survives.

import { useEffect, useRef, useState } from 'react';
import { MILESTONE_REFERENCE_LIMITS, type MilestoneReference } from '../../../../../api/milestones';
import { updateMilestoneList } from '../../../../../api/milestoneListWrite';
import { messageOf } from '../../messageOf';
import { SectionHeading } from '../../SectionHeading';
import { AddReferenceRow } from './AddReferenceRow';
import { REFERENCE_KIND_LABELS, safeHref } from './referenceLink';

const ADD_REFERENCE = '+ Add a reference: a Claude artifact, a Markdown file, a doc or a link';

/** spec-608 t-9 (ac-7): the section's own helper, in the owner's approved words. */
const REFERENCES_HELPER = 'Links to the research and documents behind the need.';

export interface MilestoneReferencesProps {
  handle: string;
  references: readonly MilestoneReference[];
  /** The milestone's revision the references were read at (spec-603 dec-1). */
  revision: number;
  canWrite: boolean;
  onChanged: () => void;
}

const sameReference = (a: MilestoneReference, b: MilestoneReference) =>
  a.kind === b.kind && a.label === b.label && a.url === b.url && (a.note ?? '') === (b.note ?? '');

export function MilestoneReferences({ handle, references, revision, canWrite, onChanged }: MilestoneReferencesProps) {
  const [list, setList] = useState<readonly MilestoneReference[]>(references);
  const revisionRef = useRef(revision);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addLinkRef = useRef<HTMLButtonElement>(null);
  const capRef = useRef<HTMLParagraphElement>(null);
  const returnFocus = useRef(false);
  const full = list.length >= MILESTONE_REFERENCE_LIMITS.count;

  // The server's list wins whenever nothing of ours is in flight.
  useEffect(() => {
    if (savingRef.current) return;
    setList(references);
    revisionRef.current = revision;
  }, [references, revision]);

  // The add link is back once the row closes: give it focus then. After the save that
  // reaches 50 it is gone, so focus goes to the line saying why instead.
  useEffect(() => {
    if (adding || !returnFocus.current) return;
    returnFocus.current = false;
    (addLinkRef.current ?? capRef.current)?.focus();
  }, [adding]);

  const closeRow = () => {
    returnFocus.current = true;
    setAdding(false);
  };

  /** Apply `edit` to the list as last written (or, on a conflict, as re-read) and write
   *  it on its revision; throws the server's refusal. */
  const write = async (edit: (from: readonly MilestoneReference[]) => readonly MilestoneReference[]) => {
    savingRef.current = true;
    setSaving(true);
    try {
      const { updated, value } = await updateMilestoneList(
        handle,
        { revision: revisionRef.current, value: list },
        { apply: edit, read: (m) => m.references, patch: (v) => ({ references: [...v] }) },
      );
      setList(value);
      revisionRef.current = updated.revision;
      onChanged();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const remove = async (index: number) => {
    if (savingRef.current) return;
    setError(null);
    const target = list[index];
    if (!target) return;
    try {
      // By value, not index: on a re-read the reference may sit elsewhere in the list.
      await write((from) => {
        const at = from.findIndex((r) => sameReference(r, target));
        return at < 0 ? from : from.filter((_, i) => i !== at);
      });
    } catch (err) {
      setError(messageOf(err, 'Could not remove the reference.'));
    }
  };

  /** Throws the server's refusal, which the row shows inline. */
  const add = async (reference: MilestoneReference) => {
    if (savingRef.current) return;
    await write((from) => [...from, reference]);
    closeRow();
  };

  return (
    <section
      className="space-y-1.5 border-t border-edge-subtle pt-3"
      aria-labelledby="milestone-references-heading"
      data-testid="milestone-references"
    >
      <SectionHeading id="milestone-references-heading" level={3} helper={REFERENCES_HELPER}>
        References
      </SectionHeading>
      {list.length === 0 && <p className="text-sm text-muted">No references yet.</p>}
      <ul>
        {list.map((r, i) => (
          <ReferenceItem
            key={`${i}-${r.url}`}
            reference={r}
            disabled={saving}
            onRemove={canWrite ? () => void remove(i) : undefined}
          />
        ))}
        {canWrite && adding && <AddReferenceRow busy={saving} onSave={add} onCancel={closeRow} />}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
      {canWrite && !full && !adding && (
        <button
          ref={addLinkRef}
          type="button"
          onClick={() => setAdding(true)}
          disabled={saving}
          className="text-xs font-semibold text-accent hover:underline disabled:opacity-50 disabled:no-underline"
        >
          {ADD_REFERENCE}
        </button>
      )}
      {canWrite && full && (
        <p ref={capRef} tabIndex={-1} className="text-xs text-muted">
          {`A milestone has at most ${MILESTONE_REFERENCE_LIMITS.count} references.`}
        </p>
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
    <li
      data-testid="milestone-reference"
      className="grid grid-cols-1 gap-x-2.5 gap-y-0.5 py-1.5 text-sm sm:grid-cols-[100px_minmax(0,1fr)] sm:items-baseline"
    >
      <span data-testid="milestone-reference-kind" className="text-[11px] font-semibold text-accent">
        {REFERENCE_KIND_LABELS[reference.kind] ?? reference.kind}
      </span>
      {/* Label and note share one wrapping cell, never two grid tracks: an `auto` track
          for the note grows to the note's full width and starves the label down to a
          letter-wide column. Here a note too long to sit beside the label wraps below it. */}
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="min-w-0 font-medium text-accent hover:underline wrap-break-word"
          >
            {reference.label}
          </a>
        ) : (
          <span className="min-w-0 font-medium text-primary wrap-break-word">{reference.label}</span>
        )}
        <span className="ml-auto flex min-w-0 items-baseline justify-end gap-2">
          {reference.note && (
            <span
              data-testid="milestone-reference-note"
              className="whitespace-pre-wrap text-right text-xs text-muted wrap-break-word"
            >
              {reference.note}
            </span>
          )}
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
        </span>
      </div>
    </li>
  );
}
