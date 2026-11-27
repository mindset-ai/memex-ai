// spec-651: the assignment verbs of the `spec` tool — assign / unassign. Moved here
// from the removed `role` tool (agent/handlers/roles.ts (deleted), spec-511 t-11) when per-Spec
// roles went: everyone in a Memex can edit every Spec, so the role verb had nothing
// left to set, while assignment (doc_assignees — who is working on a Spec) stays.
// lifecycle.ts dispatches them; claim / unclaim live with the checkout machinery
// (./checkout.ts). Bodies unchanged from the `role` tool.

import { buildDocRef } from "../../mcp/refs.js";
import { assign, unassign } from "../../services/doc-assignees.js";
import { ValidationError } from "../../types/errors.js";
import { reqCtx, resolveRefArg, type ToolSpec } from "./tool-contract.js";
import { getUserByEmail, getUserById } from "../../services/users.js";

// spec-118: resolve a tool's USER target. Tools accept either an email (contains
// '@' — resolved against the users table) or a user UUID (looked up to confirm it
// exists). A miss is a ValidationError so Claude can correct the argument rather
// than silently mutating the wrong user. Returns id + email so callers render the
// EMAIL in terse output — std-10 forbids raw UUIDs in the response body.
async function resolveUserArg(
  value: string,
  argName: string,
): Promise<{ id: string; email: string | null }> {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(`${argName} is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.includes("@")) {
    const user = await getUserByEmail(trimmed);
    if (!user) throw new ValidationError(`No user found for email '${trimmed}'.`);
    return { id: user.id, email: user.email };
  }
  const user = await getUserById(trimmed);
  if (!user) throw new ValidationError(`No user found for id '${trimmed}'.`);
  return { id: user.id, email: user.email };
}

type VerbHandler = ToolSpec["handler"];

export const assignVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "spec") {
    throw new ValidationError(
      `spec(verb: \"assign\") expects a Spec ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const userArg = input.user as string | undefined;
  const target = userArg
    ? await resolveUserArg(userArg, "user")
    : { id: ctx.userId, email: null };
  const who = target.email ?? "(you)";
  await assign(memexId, doc.id, target.id, ctx.userId, reqCtx(ctx));
  const specRef = buildDocRef(slugs, doc);
  if (ctx.verbose) {
    return `Assigned ${who} to ${specRef}.`;
  }
  return `ref: ${specRef} assigned=${who}`;
};

export const unassignVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "spec") {
    throw new ValidationError(
      `spec(verb: \"unassign\") expects a Spec ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const target = await resolveUserArg(input.user as string, "user");
  const who = target.email ?? "(unknown)";
  await unassign(memexId, doc.id, target.id, reqCtx(ctx));
  const specRef = buildDocRef(slugs, doc);
  if (ctx.verbose) {
    return `Unassigned ${who} from ${specRef}.`;
  }
  return `ref: ${specRef} unassigned=${who}`;
};
