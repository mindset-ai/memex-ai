// spec-590 t-16 — the coding-agent handoff box (Design & UX § Copy prompt for a coding
// agent; ac-4, ac-41).
//
// Specs that do not exist yet are written by the people who build them, in their coding
// agent. The box hands over the Scaffold's prompt through the existing <PromptButton>
// (std-23): the prompt prose is the `plan-milestone-specs` prompt_button node in
// @memex/shared, never text in this file, and the page passes only its context — the
// milestone's full ref, its tag and the Memex — so the copied prompt is portable (std-22).
// The copy dialog and the violet agent accent come with the button; the Org's own
// appends for this button (std-23's Org extension) come from useOrgScaffoldBlocks, as on
// the Spec page, so an Org's guidance reaches the copied prompt.
// A copy is tracked as milestone.prompt_copied, with no props (the registry's wording).
//
// t-30 item 24: the box takes the prototype's styling, which follows std-23's violet agent
// accent: a dashed agent-tinted border and a faint agent wash, the bold line, then the
// explanation, then the PromptButton in its button form, as a dashed agent outline
// (Button's 'agent-outline'). Its visible label is the node's own, "Copy prompt: find and
// draft the Specs" (std-23: the label is template metadata, never a page prop), so the
// highlighted words name the action and the handover wording stays plain prose (std-34).
//
// spec-608 t-9 (ac-7): the owner's plain copy (2026-11-02). The bold line is the box's
// title and its accessible name; the explanation says what the prompt does for someone who
// has never seen a Spec. The button's words, "Copy prompt: find and draft the Specs", are
// the node's label in the Scaffold (std-23), so they changed there, not here.

import { PromptButton } from '../../../../PromptButton';
import { useOrgScaffoldBlocks } from '../../../../../hooks/useOrgScaffoldBlocks';
import { useTelemetry } from '../../../../../hooks/useTelemetry';

/** The Scaffold node this box copies (packages/shared/src/scaffold-data.ts). */
export const MILESTONE_PROMPT_BUTTON_ID = 'plan-milestone-specs';

const TITLE_ID = 'milestone-agent-handoff-title';

export interface AgentHandoffBoxProps {
  /** `<ns>/<mx>/milestones/ms-N`. */
  milestoneRef: string;
  /** The milestone's tag, `scope::value`. */
  tag: string;
  /** `<ns>/<mx>`. */
  memex: string;
}

export function AgentHandoffBox({ milestoneRef, tag, memex }: AgentHandoffBoxProps) {
  const { track } = useTelemetry(true);
  const orgBlocks = useOrgScaffoldBlocks();
  return (
    <section
      aria-labelledby={TITLE_ID}
      data-testid="milestone-agent-handoff"
      className="space-y-2 rounded-lg border border-dashed border-agent/55 bg-agent/[0.04] px-4 py-3.5"
    >
      <p className="text-sm">
        <strong id={TITLE_ID} className="font-semibold text-heading">
          Find and draft this milestone&apos;s Specs with a coding agent
        </strong>
      </p>
      <p className="text-sm text-secondary">
        Copy this prompt into a coding agent connected to Memex. It reads the need and the code, finds the Specs that
        already exist, and drafts the ones still missing for you to review.
      </p>
      <PromptButton
        buttonId={MILESTONE_PROMPT_BUTTON_ID}
        variant="agent-outline"
        context={{ milestoneRef, tag, memex }}
        orgBlocks={orgBlocks}
        onCopy={() => track('milestone.prompt_copied')}
      />
    </section>
  );
}
