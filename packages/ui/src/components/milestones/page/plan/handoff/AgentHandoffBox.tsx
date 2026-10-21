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
      className="space-y-1 rounded-lg border border-edge-subtle px-4 py-3"
    >
      <p className="text-sm text-secondary">Specs that don&apos;t exist yet are written by the people who build them.</p>
      <PromptButton
        buttonId={MILESTONE_PROMPT_BUTTON_ID}
        context={{ milestoneRef, tag, memex }}
        orgBlocks={orgBlocks}
        linkText="Copy prompt for a coding agent"
        sentence="to find the Specs that fit this milestone and draft the missing ones."
        sentenceLabel="Copy prompt for a coding agent to find the Specs that fit this milestone and draft the missing ones"
        onCopy={() => track('milestone.prompt_copied')}
      />
    </section>
  );
}
