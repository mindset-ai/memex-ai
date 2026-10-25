// spec-592 t-10 — the note after a re-rank, with its follow-up (Design & UX § The re-rank
// follow-up; ac-4, ac-25).
//
// Ranking a milestone moves only the milestone: the note says so (spec-590's wording, from
// useMilestoneRanking) and hands the board work to a coding agent through the shared
// <PromptButton> (std-23). The prompt prose is the `reorder-boards-after-rerank`
// prompt_button node in @memex/shared, never text in this file; the note passes only its
// context — the Memex's ref, the milestone's canonical ref and the position the server
// reported — so the copied prompt resolves in whichever workspace it is pasted (std-22).
// The button's label is the node's own; the helper text beside it names the handover
// and no MCP step (std-34). The copy dialog, its "Copied" confirmation and the violet
// agent accent come with the button; the Org's appends for it come from
// useOrgScaffoldBlocks, as on the milestone page. The note's dismiss stays.

import { PromptButton } from '../../PromptButton';
import { useOrgScaffoldBlocks } from '../../../hooks/useOrgScaffoldBlocks';
import { getCurrentTenant } from '../../../utils/tenantUrl';
import { memexRef, milestoneCanonicalRef } from '../page/milestoneLinks';
import type { MilestoneRerankNote } from './useMilestoneRanking';

/** The Scaffold node this note copies (packages/shared/src/scaffold-data.ts). */
export const RERANK_PROMPT_BUTTON_ID = 'reorder-boards-after-rerank';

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
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <span>{note.text}</span>
        <span className="flex flex-wrap items-center gap-2">
          <PromptButton
            buttonId={RERANK_PROMPT_BUTTON_ID}
            variant="agent-outline"
            context={context}
            orgBlocks={orgBlocks}
          />
          <span data-testid="milestones-rerank-helper" className="text-xs text-muted">
            Paste it into a coding agent connected to Memex.
          </span>
        </span>
      </div>
      <button type="button" onClick={onDismiss} className="text-xs text-muted hover:text-primary">
        Dismiss
      </button>
    </div>
  );
}
