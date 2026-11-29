// spec-371: the spec-checkout verbs — claim / unclaim (spec-511 t-11: verbs of `role`;
// spec-651: verbs of `spec`, since the `role` tool was removed; formerly the tools
// claim_spec / unclaim_spec).
//
// A claim is the EXPLICIT checkout that binds a thread to a Spec. Server-side it
// stamps the durable, single-holder CHECKOUT record on the spec's own documents
// row (checked_out_by/at/thread, dec-5) — NOT the presence plane (the merged v1's
// mistake; presence is ephemeral viewing and untouched here). Explicit claim
// ALWAYS succeeds and takes over, even when another user holds it within the
// collision window — it returns a who/when heads-up but never errors or blocks
// (dec-11, ac-22). The durable thread→Spec binding the edit hook reads still lives
// in the CLIENT marker (the plugin watches these very tool calls).

import { ValidationError } from "../../types/errors.js";
import {
  getCheckout,
  collisionAgainst,
  stampCheckout,
  describeCollision,
  releaseCheckout,
} from "../../services/checkout.js";
import {
  resolveRefArg,
  isDocLikeKind,
  type ToolSpec,
  type ToolCtx,
} from "./tool-contract.js";

async function resolveSpec(ctx: ToolCtx, ref: string, tool: string) {
  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind) || resolved.doc.docType !== "spec") {
    throw new ValidationError(
      `${tool} expects a Spec ref (e.g. .../specs/spec-N); got ${resolved.entity.kind}/${resolved.doc.docType}.`,
    );
  }
  return resolved;
}

// spec-511 t-11 / spec-651: the checkout verbs of the `spec` tool (agent/handlers/lifecycle.ts
// dispatches `claim` and `unclaim` here). The retired names claim_spec / unclaim_spec
// reach them as MCP aliases.
type VerbHandler = ToolSpec["handler"];

export const claimVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const { doc } = await resolveSpec(ctx, ref, 'spec(verb: "claim")');
  // Compute the collision BEFORE we overwrite the holder, for the heads-up.
  const collision = collisionAgainst(await getCheckout(doc.id), ctx.userId);
  // Explicit claim ALWAYS takes over — never errors, even on a collision (ac-22).
  await stampCheckout({ docId: doc.id, userId: ctx.userId, thread: ctx.sessionId ?? null });
  let heads = "";
  if (collision) {
    const { holderName, minutesAgo } = await describeCollision(collision);
    heads =
      ` Heads-up: ${holderName} checked this out ${minutesAgo} minute${minutesAgo === 1 ? "" : "s"} ago` +
      ` — you've taken it over. Coordinate with them if you'll collide.`;
  }
  return (
    `ref: ${ref} — checked out for this thread; your in-flow edits are attributed to it ` +
    `until you unclaim or it's taken over.${heads}`
  );
};

export const unclaimVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const { doc } = await resolveSpec(ctx, ref, 'spec(verb: "unclaim")');
  await releaseCheckout(doc.id, ctx.userId);
  return `ref: ${ref} — released; this thread is no longer checked out.`;
};
