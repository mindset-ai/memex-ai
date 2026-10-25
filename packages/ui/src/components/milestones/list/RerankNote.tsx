// spec-592 t-10 — the note after a re-rank, with its follow-up (Design & UX § The re-rank
// follow-up; ac-4, ac-25).
//
// Ranking a milestone moves only the milestone: the note says so (spec-590's wording, from
// useMilestoneRanking) and hands the board work to a coding agent through the shared
// <PromptButton> (std-23). The prompt prose is the `reorder-boards-after-rerank`
// prompt_button node in @memex/shared, never text in this file; the note passes only its
// context — the Memex's ref, the milestone's canonical ref and the position the server
// reported — so the copied prompt resolves in whichever workspace it is pasted (std-22).
// It takes PromptButton's sentence form so the highlighted words read as the Spec's
// copy, "Copy prompt: reorder the boards to match" (the action), while the handover,
// "Paste it into a coding agent connected to Memex.", stays plain unhighlighted prose and
// names no MCP step (std-34 cl-4). The node's own label, "Reorder the boards to match",
// titles the copy dialog. The dialog, its "Copied" confirmation and the agent accent come
// with the button; the Org's appends for it come from useOrgScaffoldBlocks, as on the
// milestone page. The note's dismiss stays.

import { PromptButton } from '../../PromptButton';
import { useOrgScaffoldBlocks } from '../../../hooks/useOrgScaffoldBlocks';
import { getCurrentTenant } from '../../../utils/tenantUrl';
import { memexRef, milestoneCanonicalRef } from '../page/milestoneLinks';
import type { MilestoneRerankNote } from './useMilestoneRanking';

/** The Scaffold node this note copies (packages/shared/src/scaffold-data.ts). */
export const RERANK_PROMPT_BUTTON_ID = 'reorder-boards-after-rerank';

/** The highlighted action words (Design & UX § The re-rank follow-up). */
const COPY_LINK_TEXT = 'Copy prompt: reorder the boards to match';
/** The handover, unhighlighted (std-34 cl-4). */
const HANDOVER = 'Paste it into a coding agent connected to Memex.';

export interface RerankNoteProps {
  note: MilestoneRerankNote;
  onDismiss: () => void;
}

export function RerankNote({ note, onDismiss }: RerankNoteProps) {
  const orgBlocks = useOrgScaffoldBlocks();
  const tenant = getCurrentTenant();
  const context = {
    memexRef: memexRef(tenant),
    milestoneRef: milestoneCanonicalRef(tenant, note.handle),
    position: note.position,
  };
  return (
    <div
      data-testid="milestones-rerank-note"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-sm text-secondary"
    >
      <div className="min-w-0 space-y-1">
        <p>{note.text}</p>
        <PromptButton
          buttonId={RERANK_PROMPT_BUTTON_ID}
          context={context}
          orgBlocks={orgBlocks}
          linkText={COPY_LINK_TEXT}
          sentence={
            <span data-testid="milestones-rerank-helper" className="text-xs text-muted">
              {HANDOVER}
            </span>
          }
          sentenceLabel={`${COPY_LINK_TEXT}. ${HANDOVER}`}
        />
      </div>
      <button type="button" onClick={onDismiss} className="text-xs text-muted hover:text-primary">
        Dismiss
      </button>
    </div>
  );
}
