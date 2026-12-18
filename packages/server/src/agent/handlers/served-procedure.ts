// spec-697 dec-3 (ac-8) — what the server serves an agent behind a copy-prompt button.
//
// A copy-prompt button now puts one short line on the clipboard (`toButtonPrompt`), and
// never an Org's additions: they would make the line long again. The agent reads the
// procedure from the server instead, and the Org's additions ride with it here.
//
// Two kinds of button reach this module:
//   - a button with a procedure the server serves (the Spec's phase handoff, the
//     milestone's planning prompt): its procedure plus the Org's additions for it, which
//     is exactly `toButtonProcedure`;
//   - an item button on the same page whose line is the whole prompt (the Spec page's
//     "Resolve decisions & comments", the milestone pages' "Set a measure", and so on):
//     it has no procedure of its own to fetch, so the Org's additions for it are listed
//     under the page's served procedure, each under the line the person copies.
//
// The additions are cut out of `toButtonProcedure`'s own composition rather than
// filtered again here, so which Org blocks count for a button has one definition: the
// shared projection's.

import {
  BASE_SCAFFOLD,
  GET_PROMPT_PROSE,
  toButtonPrompt,
  toButtonProcedure,
  type GuidanceBlock,
} from "@memex/shared";

/** Which page's item buttons ride a served procedure. */
export type ServedScope = "spec" | "milestone";

/** The Scaffold surfaces whose buttons belong to each page and have no served procedure
 *  of their own. Read from the nodes' `surfaces`, so a button added to one of these
 *  surfaces is covered with no edit here. */
const ITEM_SURFACES: Readonly<Record<ServedScope, ReadonlySet<string>>> = {
  spec: new Set(["spec-page", "decision-panel"]),
  milestone: new Set(["milestones-rerank", "outcome-page"]),
};

/** The item-button tokens a served read can fill: the object's ref, never a placeholder
 *  the agent cannot resolve. A criterion's handle is not known from the page as a whole,
 *  so it reads as a generic "ac-N". */
function itemContext(scope: ServedScope, context: Record<string, unknown>): Record<string, unknown> {
  if (scope === "spec") return { ...context, spec: context.handle, ac: "ac-N", itemHandle: "ac-N" };
  const handle = String(context.milestoneRef ?? "").split("/").pop();
  return { ...context, ms: handle, outcomeRef: context.milestoneRef, memexRef: context.memex };
}

/** The Org's additions to `scope`'s item buttons, as one section, or null when the Org
 *  added nothing to them. */
export function itemButtonAdditions(
  scope: ServedScope,
  context: Record<string, unknown>,
  orgBlocks: readonly GuidanceBlock[] | undefined,
): string | null {
  if (!orgBlocks || orgBlocks.length === 0) return null;
  const surfaces = ITEM_SURFACES[scope];
  const ctx = itemContext(scope, context);
  const items: string[] = [];
  for (const node of BASE_SCAFFOLD.promptButtons) {
    if (!node.surfaces.some((s) => surfaces.has(s))) continue;
    const base = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId: node.id, context: ctx });
    const full = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId: node.id, context: ctx, orgBlocks });
    const line = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: node.id, context: ctx });
    if (base === null || full === null || line === null || full === base) continue;
    // toButtonProcedure joins base-first with a blank line, so what follows the base
    // and its separator is the Org's additions, in their order.
    items.push(GET_PROMPT_PROSE.orgAdditionsItem(line, full.slice(base.length).replace(/^\n\n/, "")));
  }
  if (items.length === 0) return null;
  return [GET_PROMPT_PROSE.orgAdditionsHeading(scope === "spec" ? "Spec" : "milestone"), ...items].join("\n\n");
}

/** What the server serves for a button with a procedure: `toButtonProcedure` (its text
 *  and the Org's additions for it), then the Org's additions to the same page's item
 *  buttons. Null when no node matches `buttonId`. */
export function servedProcedure(input: {
  scope: ServedScope;
  buttonId: string;
  context: Record<string, unknown>;
  orgBlocks?: readonly GuidanceBlock[];
}): string | null {
  const { scope, buttonId, context, orgBlocks } = input;
  const procedure = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId, context, orgBlocks });
  if (procedure === null) return null;
  const additions = itemButtonAdditions(scope, context, orgBlocks);
  return additions ? `${procedure}\n\n${additions}` : procedure;
}
