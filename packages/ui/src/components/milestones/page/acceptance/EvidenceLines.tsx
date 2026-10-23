// spec-591 t-12 — a milestone AC's evidence lines (Design & UX § Milestone acceptance;
// dec-2, dec-7; ac-10, ac-34). The lines are the server's `evidenceLines`, shown as sent:
// "From Specs: spec-N · <phase> · n of N ACs verified" per covering Spec ("… · left the
// milestone" once it has left), "n earlier notes not shown", then "Added by <name>,
// <date>: <note>" per note; or "No evidence yet. The owner accepts it." Every line is
// plain text with its http(s) links made clickable (LinkifiedText), never HTML.
//
// The notes are the tail of the lines, in `evidence` order (services/milestones/
// ac-reads.ts builds them that way), which is how a line finds its note for Remove.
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

/** The note each line shows, by line index; lines without one are absent. */
function notesByLine(ac: MilestoneAcView): ReadonlyMap<number, MilestoneAcView['evidence'][number]> {
  const offset = ac.evidenceLines.length - ac.evidence.length;
  if (offset < 0) return new Map();
  return new Map(ac.evidence.map((note, i) => [offset + i, note]));
}

export function EvidenceLines({ milestoneHandle, ac, removerUserId, onChanged }: EvidenceLinesProps) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A removal keeps Remove disabled until the reload brings a different set of notes.
  const noteKey = ac.evidence.map((n) => n.id).join(',');
  useEffect(() => setRemoving(false), [noteKey]);
  if (ac.evidenceLines.length === 0) return null;
  const notes = notesByLine(ac);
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
        {ac.evidenceLines.map((line, i) => {
          const note = notes.get(i);
          return (
            <li key={i} data-testid="milestone-ac-evidence-line" className="whitespace-pre-wrap break-words">
              <span data-line-text>
                <LinkifiedText text={line} />
              </span>
              {note && canRemove(note.authorUserId) && (
                <>
                  {' · '}
                  <button
                    type="button"
                    onClick={() => void remove(note.id)}
                    disabled={removing}
                    aria-label={`Remove your note on ${ac.handle}`}
                    className="text-muted hover:text-primary focus-visible:text-primary disabled:opacity-40"
                  >
                    Remove
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}
