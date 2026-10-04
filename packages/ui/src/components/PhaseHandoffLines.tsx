import type { ReactNode } from 'react';
import { HANDOFF_BUTTON_BY_PHASE, type GuidanceBlock } from '@memex/shared';
import type { SpecStatus } from '../api/types';
import { getCurrentTenant } from '../utils/tenantUrl';
import { PromptButton } from './PromptButton';

// The Spec phase block's coding-agent handoff lines — the review handoff for a
// non-editor in Specify and the phase's own prompt for an editor — shared by the
// tabbed Spec page (DocDocument) and the new Spec page (spec-578 dec-18), so the
// two designs cannot offer different prompts for the same phase. Prose stays in
// the Scaffold (std-23); this file only picks the node and the trailing sentence.

/** The page context every Spec handoff prompt interpolates. */
export interface SpecHandoffContext {
  namespace: string;
  memex: string;
  handle: string;
  title: string;
  url: string;
}

/** The handoff context for a Spec, read from the current tenant (std-2 path URL). */
export function specHandoffContext(doc: { handle: string; title: string }): SpecHandoffContext {
  const tenant = getCurrentTenant();
  return {
    namespace: tenant?.namespace ?? '',
    memex: tenant?.memex ?? '',
    handle: doc.handle,
    title: doc.title,
    url: `${window.location.origin}/${tenant?.namespace ?? ''}/${tenant?.memex ?? ''}/specs/${doc.handle}`,
  };
}

export function PhaseHandoffLines({
  phase,
  canEdit,
  context: handoffContext,
  orgBlocks,
}: {
  /** The Spec's CURRENT phase — never the browsed tab or level. */
  phase: SpecStatus;
  /** Write access in the editor posture. */
  canEdit: boolean;
  context: SpecHandoffContext;
  orgBlocks: readonly GuidanceBlock[];
}) {
  // spec-283 dec-4: the four review-ACTION buttons (Summarise / Security /
  // Design / Architecture) that used to live here have moved into the agent's
  // idle/empty state (ChatPanel) — they're static scaffold prompts that need no
  // page context, so the agent fires them directly. Only the review-HANDOFF
  // line (below) stays on the page, because it interpolates page-level context.

  // spec-203 dec-1: the handoff node id is sourced from the single shared
  // HANDOFF_BUTTON_BY_PHASE map — the SAME map the in-chat footer projection
  // (`toHandoffEssence`) selects through — so the copy button and the footer
  // can never drift on which handoff belongs to a phase. The map also encodes
  // the "draft / done → no handoff" rule (those phases are absent), so an absent
  // id collapses the whole line to null.
  const handoffButtonId = HANDOFF_BUTTON_BY_PHASE[phase];
  const handoff: {
    buttonId: string;
    sentence: ReactNode;
    /** The clickable words — they lead the line and name the prompt (issue-4). */
    linkText?: string;
    /** Plain-text FULL sentence for the accessible name (needed when sentence is a node). */
    sentenceLabel?: string;
  } | null =
    !handoffButtonId
      ? null
      :
    // spec-164 issue-1: draft shows NO handoff line. Originally spec-159 ac-17
    // shared the specify handoff between draft and specify (one arm,
    // `phase === 'draft' || phase === 'specify'`). But dec-3 gates the Decisions &
    // ACs panels in draft behind an empty-state directive ("Move this spec to
    // Specify to start capturing Decisions and ACs.") — the draft posture is to
    // invite the move to Specify FIRST. A coding-agent prompt to "create
    // Decisions and ACs" while in draft contradicts that gate-the-invitation
    // principle, so draft now yields null (no handoff); specify keeps the
    // plan-handoff Scaffold node (the BASE_SCAFFOLD PromptButtonNode id is
    // unchanged — it's a stable scaffold id, not a phase value).
    // spec-182 issue-4: the hyperlink LEADS each handoff line and NAMES its
    // prompt ("Copy the Specify prompt …"), so adjacent handoff lines are
    // distinguishable from the blue text alone — the old shape buried the
    // purpose at the end of two near-identical "Copy and paste this prompt…"
    // sentences. Link names match the tab bar's phase display names.
    phase === 'specify'
      ? {
          buttonId: handoffButtonId,
          // "*Copy the Specify prompt* into your coding agent to create
          // **Decisions** and **ACs**, **grounded in the code**." — entities
          // bold. "ACs" stays abbreviated: the Rubicon line above already spells
          // out "Acceptance Criteria (ACs)" in full. spec-409: the grounding tail
          // signals the specify prompt now also drives code-grounding.
          linkText: 'Copy the Specify prompt',
          sentence: (
            <>
              into your coding agent to create{' '}
              <strong className="font-semibold">Decisions</strong> and{' '}
              <strong className="font-semibold">ACs</strong>,{' '}
              <strong className="font-semibold">grounded in the code</strong>.
            </>
          ),
          sentenceLabel:
            'Copy the Specify prompt into your coding agent to create Decisions and ACs, grounded in the code.',
        }
      : phase === 'build'
        ? {
            buttonId: handoffButtonId,
            // "*Copy the Build prompt* into your coding agent to complete
            // the **Tasks** and build this spec."
            linkText: 'Copy the Build prompt',
            sentence: (
              <>
                into your coding agent to complete the{' '}
                <strong className="font-semibold">Tasks</strong> and build this spec.
              </>
            ),
            sentenceLabel:
              'Copy the Build prompt into your coding agent to complete the Tasks and build this spec.',
          }
        : phase === 'verify'
          ? {
              buttonId: handoffButtonId,
              // "*Copy the Verify prompt* into your coding agent to verify
              // this spec against its **ACs**." — "ACs" stays abbreviated: the
              // Rubicon line above already spells out "Acceptance Criteria
              // (ACs)" in full.
              linkText: 'Copy the Verify prompt',
              sentence: (
                <>
                  into your coding agent to verify this spec against its{' '}
                  <strong className="font-semibold">ACs</strong>.
                </>
              ),
              sentenceLabel:
                'Copy the Verify prompt into your coding agent to verify this spec against its ACs.',
            }
          : null; // done → no handoff line

  return (
    <>
      {/* spec-283 dec-4: the four review ACTIONS have moved off the page
          into the agent's idle/empty state (ChatPanel) — the page no
          longer carries the "Review actions" disclosure or the button
          row. What STAYS is the coding-agent review-HANDOFF line: it
          interpolates {namespace}/{memex}/{handle}/{title}/{url} — page
          context the generic agent panel doesn't carry — and serves the
          distinct "conduct the review in your own coding agent" workflow.
          spec-287 dec-2 SUPERSEDES spec-283 dec-4's "ungated, both
          postures" clause: one prompt per posture in Specify. The review
          handoff is now gated to NON-editors (!canEdit) — reviewers and
          read-only viewers — while the editor sees the phase handoff
          below (canEdit) and NOT this line. spec-287 dec-1: the link is
          Title Case ("Copy the Review prompt"), matching the
          Specify/Build/Verify family. spec-182 issue-4: the link leads
          each line and names its prompt. */}
      {phase === 'specify' && !canEdit && (
        <div data-testid="review-handoff-line">
          <PromptButton
            buttonId="review-handoff"
            context={handoffContext}
            orgBlocks={orgBlocks}
            linkText="Copy the Review prompt"
            sentence="into your coding agent if you prefer to conduct the review from there."
            sentenceLabel="Copy the Review prompt into your coding agent if you prefer to conduct the review from there."
          />
        </div>
      )}
      {/* spec-159 ac-17: the next-action handoff line — a "Copy a prompt
          to …" sentence keyed to the CURRENT phase; absent at `done`.
          spec-182 issue-2 amends ac-17's "renders for every viewer":
          the prompt's CONTENT drives state changes and building, so the
          line is an editor affordance — gated on canEdit. The review
          handoff above stays for both postures (dec-3: reviewing is the
          reviewer's own workflow). */}
      {canEdit && handoff && (
        <div data-testid="phase-handoff-line">
          <PromptButton
            buttonId={handoff.buttonId}
            context={handoffContext}
            orgBlocks={orgBlocks}
            /* spec-282 dec-5(A): the three phase handoffs copy a short
               get_prompt stub — the coding agent fetches the full prompt
               itself. The review handoff above is NOT stubbed. */
            stub
            sentence={handoff.sentence}
            linkText={handoff.linkText}
            sentenceLabel={handoff.sentenceLabel}
          />
        </div>
      )}
    </>
  );
}
