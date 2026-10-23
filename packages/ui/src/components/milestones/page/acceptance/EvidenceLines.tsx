// spec-591 t-12 — a milestone AC's evidence lines (Design & UX § Milestone acceptance;
// dec-2, dec-7; ac-10, ac-34). The lines are the server's `evidenceLines`, shown as sent:
// "From Specs: spec-N · <phase> · n of N ACs verified" per covering Spec ("… · left the
// milestone" once it has left), "n earlier notes not shown", then "Added by <name>,
// <date>: <note>" per note; or "No evidence yet. The owner accepts it." Every line is
// plain text with its http(s) links made clickable (LinkifiedText), never HTML.
//
// The notes are rendered from `ac.evidence`, each by its id, so Remove always names the
// note it sits on. The other lines (covering Specs, "n earlier notes not shown", "No
// evidence yet") are `evidenceLines` less the notes' own lines: the server writes each
// note's line as its `text` (services/milestones/ac-reads.ts), and the lines carry no kind,
// so the split is by that text, not by position. Covering-Spec lines come first, as the
// server orders them.
// Remove shows only on the signed-in person's own note (its author id equals theirs) and
// only where the caller allows edits: the server enforces the same rule (dec-7), so this
// only spares a refusal. A removed note leaves the page; its row stays in the audit trail.

import { useEffect, useState } from 'react';
import { removeMilestoneAcEvidence, type MilestoneAcView } from '../../../../api/milestones';
import { refusalOf } from './acceptanceText';
import { LinkifiedText } from './LinkifiedText';

export interface EvidenceLinesProps {
  milestoneHandle: string;
  ac: MilestoneAcView;
  /**
   * The signed-in person's user id where they may remove their own notes; null for a
   * read-only list (a dialog, a read-only visitor, Done).
   */
  removerUserId: string | null;
  /** Reload the milestone after a removal. */
  onChanged: () => void;
}

type Note = MilestoneAcView['evidence'][number];

/** `evidenceLines` without the notes' own lines (each removed once, by its text). */
function headLines(ac: MilestoneAcView): string[] {
  const owed = new Map<string, number>();
  for (const note of ac.evidence) owed.set(note.text, (owed.get(note.text) ?? 0) + 1);
  return ac.evidenceLines.filter((line) => {
    const left = owed.get(line) ?? 0;
    if (left === 0) return true;
    owed.set(line, left - 1);
    return false;
  });
}

export function EvidenceLines({ milestoneHandle, ac, removerUserId, onChanged }: EvidenceLinesProps) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A removal keeps Remove disabled until the reload brings a different set of notes.
  const noteKey = ac.evidence.map((n) => n.id).join(',');
  useEffect(() => setRemoving(false), [noteKey]);
  const heads = headLines(ac);
  if (heads.length === 0 && ac.evidence.length === 0) return null;
  const canRemove = (authorUserId: string | null) =>
    removerUserId !== null && removerUserId.length > 0 && authorUserId === removerUserId;

  const remove = async (noteId: string) => {
    if (removing) return;
    setRemoving(true);
    setError(null);
    try {
      await removeMilestoneAcEvidence(milestoneHandle, ac.handle, noteId);
    } catch (err) {
      const refusal = refusalOf(err, 'Could not remove the note.');
      setError(refusal.message);
      setRemoving(false);
      if (refusal.stale) onChanged();
      return;
    }
    // Stays disabled until the reload takes the note away.
    onChanged();
  };

  return (
    <div className="mt-1 space-y-0.5">
      <ul className="space-y-0.5 text-xs text-secondary">
        {heads.map((line, i) => (
          <li key={`line-${i}`} data-testid="milestone-ac-evidence-line" className="whitespace-pre-wrap break-words">
            <span data-line-text>
              <LinkifiedText text={line} />
            </span>
          </li>
        ))}
        {ac.evidence.map((note) => (
          <NoteLine
            key={note.id}
            note={note}
            acHandle={ac.handle}
            removable={canRemove(note.authorUserId)}
            removing={removing}
            onRemove={() => void remove(note.id)}
          />
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}

function NoteLine({
  note,
  acHandle,
  removable,
  removing,
  onRemove,
}: {
  note: Note;
  acHandle: string;
  removable: boolean;
  removing: boolean;
  onRemove: () => void;
}) {
  return (
    <li data-testid="milestone-ac-evidence-line" data-note-id={note.id} className="whitespace-pre-wrap break-words">
      <span data-line-text>
        <LinkifiedText text={note.text} />
      </span>
      {removable && (
        <>
          {' · '}
          <button
            type="button"
            onClick={onRemove}
            disabled={removing}
            aria-label={`Remove your note on ${acHandle}`}
            className="text-muted hover:text-primary focus-visible:text-primary disabled:opacity-40"
          >
            Remove
          </button>
        </>
      )}
    </li>
  );
}
