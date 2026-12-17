// spec-592 t-10 — the note after a re-rank, with its follow-up (Design & UX § The re-rank
// follow-up; ac-4, ac-25).
//
// Ranking a milestone moves only the milestone: the note says so (spec-590's wording, from
// useMilestoneRanking) and hands the board work to a coding agent through the shared
// copy-prompt button (std-23). spec-697: the link is the node's own label, "Reorder the
// boards to match"; a click copies one line, "Reorder the board to match the milestone
// order", and the card beside the link shows it. The rule for doing it is served by Memex
// to the agent, so the line names no Memex or milestone. The handover after the link stays
// plain unhighlighted prose and names no MCP step (std-34 cl-4). The note's dismiss stays.

import { CopyPromptButton } from '../../CopyPromptButton';
import type { MilestoneRerankNote } from './useMilestoneRanking';

/** The Scaffold node this note copies (packages/shared/src/scaffold-data.ts). */
export const RERANK_PROMPT_BUTTON_ID = 'reorder-boards-after-rerank';

/** The handover after the link, unhighlighted (std-34 cl-4). */
const HANDOVER = 'copies a line to paste into a coding agent connected to Memex.';

export interface RerankNoteProps {
  note: MilestoneRerankNote;
  onDismiss: () => void;
}

export function RerankNote({ note, onDismiss }: RerankNoteProps) {
  return (
    <div
      data-testid="milestones-rerank-note"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-sm text-secondary"
    >
      <div className="min-w-0 space-y-1">
        <p>{note.text}</p>
        <CopyPromptButton
          buttonId={RERANK_PROMPT_BUTTON_ID}
          context={{}}
          form="sentence"
          sentence={
            <span data-testid="milestones-rerank-helper" className="text-xs text-muted">
              {HANDOVER}
            </span>
          }
        />
      </div>
      <button type="button" onClick={onDismiss} className="text-xs text-muted hover:text-primary">
        Dismiss
      </button>
    </div>
  );
}
