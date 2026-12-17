// spec-590 t-16 — the coding-agent handoff box (Design & UX § Copy prompt for a coding
// agent; ac-4, ac-41).
//
// Specs that do not exist yet are written by the people who build them, in their coding
// agent. The box hands over through the shared copy-prompt button (std-23): the prompt is
// the `plan-milestone-specs` prompt_button node in @memex/shared, never text in this file.
// spec-697: a click copies one line, "Plan the Specs for ms-N", and the card beside the
// button shows it; Memex serves the agent the procedure, with the Org's appends, when it
// fetches the milestone's prompt. A copy is tracked as milestone.prompt_copied, with no
// props (the registry's wording).
//
// t-30 item 24: the box takes the prototype's styling, which follows std-23's violet agent
// accent: a dashed agent-tinted border and a faint agent wash, the bold line, then the
// explanation, then the button as a dashed agent outline (Button's 'agent-outline'). Its
// visible label is the node's own, "Find and draft the Specs" (std-23: the label is
// template metadata, never a page prop), so the words name the action and the handover
// wording stays plain prose (std-34).
//
// spec-608 t-9 (ac-7): the owner's plain copy (2026-11-02). The bold line is the box's
// title and its accessible name; the explanation says what the prompt does for someone who
// has never seen a Spec. The button's words, "Find and draft the Specs", are the node's
// label in the Scaffold (std-23), so they change there, not here.

import { CopyPromptButton } from '../../../../CopyPromptButton';
import { usePromptObject } from '../../../../../hooks/usePromptObject';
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
  const objectOf = usePromptObject();
  // spec-697: the clipboard carries one line, "Plan the Specs for ms-N"; the server serves
  // the procedure (and the Org's appends) when the agent fetches the milestone's prompt.
  const handle = milestoneRef.split('/').pop() ?? milestoneRef;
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
        The button copies one line for a coding agent connected to Memex. The agent reads the need and the code,
        finds the Specs that already exist, and drafts the ones still missing for you to review.
      </p>
      <CopyPromptButton
        buttonId={MILESTONE_PROMPT_BUTTON_ID}
        variant="agent-outline"
        context={{ ms: objectOf(handle, `milestones/${handle}`), milestoneRef, tag, memex }}
        onCopy={() => track('milestone.prompt_copied')}
      />
    </section>
  );
}
