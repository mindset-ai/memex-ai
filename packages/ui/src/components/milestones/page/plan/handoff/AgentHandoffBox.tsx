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
// (Button's 'agent-outline'). Its visible label is the node's own, "Plan this
// milestone's Specs" (std-23: the label is template metadata, never a page prop), so the
// highlighted words name the action and the handover wording stays plain prose (std-34).

import { PromptButton } from '../../../../PromptButton';
import { useOrgScaffoldBlocks } from '../../../../../hooks/useOrgScaffoldBlocks';
import { useTelemetry } from '../../../../../hooks/useTelemetry';

/** The Scaffold node this box copies (packages/shared/src/scaffold-data.ts). */
export const MILESTONE_PROMPT_BUTTON_ID = 'plan-milestone-specs';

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
      aria-label="Specs for a coding agent"
      data-testid="milestone-agent-handoff"
      className="space-y-2 rounded-lg border border-dashed border-agent/55 bg-agent/[0.04] px-4 py-3.5"
    >
      <p className="text-sm">
        <strong className="font-semibold text-heading">
          Specs that don&apos;t exist yet are written by the people who build them.
        </strong>
      </p>
      <p className="text-sm text-secondary">
        Copy the prompt for an engineer&apos;s coding agent. It hands the agent the need; the agent reads the milestone
        and the code, checks which Specs already exist, and drafts the rest with them.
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
