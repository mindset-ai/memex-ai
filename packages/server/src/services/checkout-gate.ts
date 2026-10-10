// spec-371 rework — the checkout-enforcement GATE (dec-11). It sits at the single
// tool-dispatch seam (services/spec-traffic.ts runToolWithSpecTraffic), so EVERY
// spec-mutating tool call — MCP or in-app agent — passes through it BEFORE the
// handler writes.
//
// On a spec mutation by user U:
//   free / held by U / last held by another user beyond the window
//        → IMPLICIT checkout-or-refresh, then proceed (the developer is never
//          asked to claim first — no nudge, ac-5/ac-20).
//   held by ANOTHER user WITHIN the window
//        → throw an AGENT-ACTIONABLE takeover error (who + how-long-ago + the
//          exact role(verb: "claim") call to retry). Nothing is hard-blocked: an
//          explicit claim is not gated and always takes over (ac-7/ac-22).

import { ValidationError } from "../types/errors.js";
import { buildDocRef } from "../mcp/refs.js";
import {
  getCheckout,
  collisionAgainst,
  stampCheckout,
  describeCollision,
} from "./checkout.js";
import {
  operationAllowed,
  operationSet,
  type ToolCtx,
} from "../agent/handlers/tool-contract.js";

// The spec-mutating operations subject to the gate — `"<tool>:<verb>"`, so a
// fold that puts a gated and an ungated verb in one tool keeps them apart
// (spec-511 t-8, dec-6). The checkout VERBS themselves
// (role:claim / role:unclaim) are deliberately ABSENT — explicit checkout is never
// gated (ac-22). create_doc is absent — making a new doc isn't editing a spec.
//
// `set_sensitive` is ABSENT ON PURPOSE too (spec-535 dec-6) — do not "fix" this by
// adding it. The gate throws a takeover error when another user has held the Spec
// for less than the collision window; applied to that tool it would mean an agent
// that notices a Spec is dangerous WHILE a colleague is working it must seize that
// colleague's checkout in order to post the warning about them. The mechanism built
// to stop people stepping on each other would require stepping on someone to use,
// and it would fail at exactly the moment the warning is worth most.
//
// It belongs with the claim / unclaim verbs above for the same structural reason:
// it is a meta-operation about the work (is this dangerous, who to ask), not an
// edit OF the work. It changes no Spec content, it is idempotent, and anyone with
// write access can reverse it.
export const GATED_SPEC_OPERATIONS = operationSet([
  // phase move + title/tags. spec-511 t-12: update_doc's verb, and the retired
  // publish_spec now lands here too, so publishing a draft is gated like any move.
  "spec:update",
  "section:update",
  // spec-511 t-12: edit (spec-503's edit_section, never added here when it shipped)
  // and restore edit the Spec's body like update / delete do.
  "section:edit",
  "section:add",
  "section:retitle",
  "section:delete",
  "section:restore",
  "create_decision:create",
  "update_decision:update",
  "resolve_decision:resolve",
  "delete_decision:delete",
  "approve_candidate:approve",
  "reject_candidate:reject",
  "clause:add",
  "clause:edit",
  "clause:delete",
  "clause:restore",
  "create_task:create",
  "update_task:update",
  "delete_task:delete",
  "create_ac:create",
  "update_ac:update",
  "delete_ac:delete",
  "link_ac_to_decision:link",
  "write_qa_report:write-qa-report",
  "ground_spec:ground",
]);

// spec-511: the operations whose success checks a Spec out for the calling thread
// — every gated mutation plus the explicit claim — and the one that releases it.
// The MCP surface turns these into the checkout signal the memex-checkout plugin
// reads (mcp/checkout-signal.ts).
const CLAIM_OPERATIONS = operationSet(["role:claim"]);
const RELEASE_OPERATIONS = operationSet(["role:unclaim"]);

/** What a SUCCESSFUL call does to the thread's checkout: arm, release, or nothing. */
export function checkoutEffectOf(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): "arm" | "release" | null {
  if (operationAllowed(RELEASE_OPERATIONS, toolName, input)) return "release";
  if (isCheckoutGated(toolName, input) || operationAllowed(CLAIM_OPERATIONS, toolName, input)) return "arm";
  return null;
}

/** Is this call subject to the checkout gate? Decided per (tool, verb). */
export function isCheckoutGated(toolName: string, input: Readonly<Record<string, unknown>>): boolean {
  return operationAllowed(GATED_SPEC_OPERATIONS, toolName, input);
}

/**
 * Enforce the checkout gate for a spec-mutating tool call, BEFORE its handler
 * writes (dec-11), and return the canonical ref of the Spec it checked out — null
 * when it checked nothing out. A no-op for non-gated operations, refs that don't
 * resolve, and non-spec docs. Throws a ValidationError (surfaced to the agent verbatim) on a
 * recent-colleague collision; otherwise stamps the implicit checkout/refresh.
 */
export async function enforceCheckoutGate(
  toolName: string,
  input: Record<string, unknown>,
  ctx: ToolCtx,
  now: number = Date.now(),
): Promise<string | null> {
  if (!isCheckoutGated(toolName, input)) return null;
  const ref = input.ref;
  if (typeof ref !== "string" || ref.length === 0) return null;

  let resolved;
  try {
    resolved = await ctx.resolveRef(ref);
  } catch {
    return null; // unresolvable → let the handler raise its own clean error
  }
  if (resolved.doc.docType !== "spec") return null; // only specs are gated

  const docId = resolved.doc.id;
  const collision = collisionAgainst(await getCheckout(docId), ctx.userId, now);
  if (collision) {
    const { holderName, minutesAgo } = await describeCollision(collision);
    throw new ValidationError(
      `${holderName} checked this spec out ${minutesAgo} minute${minutesAgo === 1 ? "" : "s"} ago. ` +
        `Ask the user whether to take it over; if they confirm, call role({ verb: "claim", ref: "${ref}" }) ` +
        `and retry this edit. (Memex never blocks — claiming always succeeds; this is just so you ` +
        `don't unknowingly step on a colleague's in-flight work.)`,
    );
  }
  // Free / mine / stale → implicit checkout or refresh (ac-5, ac-20). This is
  // ADVISORY: a failed stamp (e.g. a transient context whose user isn't a
  // persisted row) must NEVER break the user's mutation — the non-negotiable is
  // "never hard-blocked" (ac-7). The collision REJECTION above is the only thing
  // that ever stops a mutation; the implicit stamp is best-effort.
  try {
    await stampCheckout({ docId, userId: ctx.userId, thread: ctx.sessionId ?? null, now: new Date(now) });
  } catch {
    /* advisory checkout stamp — swallow; the mutation proceeds regardless */
  }
  // spec-511: the Spec this call checked out — what the checkout signal names.
  // Not "the last ref the handler resolved": create_ac and link_ac_to_decision
  // resolve a second Spec's decision after this one.
  return buildDocRef(resolved.slugs, resolved.doc);
}
