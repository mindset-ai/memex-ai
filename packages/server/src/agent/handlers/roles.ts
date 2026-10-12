// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import {
  z,
} from "zod";
import {
  buildDocRef,
} from "../../mcp/refs.js";
import {
  promoteToEditor,
  demoteToReviewer,
  resolveRole,
  listEditors,
  type DocRole,
} from "../../services/doc-members.js";
import {
  assign,
  unassign,
} from "../../services/doc-assignees.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  type ReadView,
  VERBOSE_FIELD,
  reqCtx,
  resolveRefArg,
  type ToolSpec,
} from "./tool-contract.js";
import { getUserByEmail, getUserById } from "../../services/users.js";
import { claimVerb, unclaimVerb } from "./checkout.js";

// ── Moved here from shared.ts by spec-546 t-2: this file is the symbol's only
// consumer, so it lives with its consumer and is private [per std-51].
// spec-118: resolve a tool's USER target. Tools accept either an email
// (contains '@' — resolved against the users table) or a user UUID (looked up
// to confirm it exists). There is no separate user-lookup tool; callers pass an
// email or id directly. A miss is a ValidationError so Claude can correct the
// argument rather than silently mutating the wrong user.
// Resolve an email-or-uuid user argument to the user record. Returns id + email
// so callers can render the EMAIL in terse output — std-10 forbids raw UUIDs in
// the response body, so handlers must never echo the resolved id.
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

// spec-511 t-11: one function per verb of the folded `role` tool, so each body runs
// straight through to its single write (the spec-560 post-commit guard). claim /
// unclaim live with the checkout machinery (./checkout.ts).
const setVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const role = (input.role as DocRole | undefined) ?? "editor";
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "spec") {
    throw new ValidationError(
      `role(verb: \"set\") expects a Spec ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const target = await resolveUserArg(input.user as string, "user");
  const who = target.email ?? "(unknown)";
  const specRef = buildDocRef(slugs, doc);
  if (role === "editor") {
    await promoteToEditor(memexId, doc.id, target.id, reqCtx(ctx));
    if (ctx.verbose) {
      return `Promoted ${who} to editor on ${specRef}.`;
    }
    return `ref: ${specRef} user=${who} role=editor`;
  }
  await demoteToReviewer(memexId, doc.id, target.id, reqCtx(ctx));
  if (ctx.verbose) {
    return `Demoted ${who} to reviewer on ${specRef} (editor row removed; falls back to the reviewer default).`;
  }
  return `ref: ${specRef} user=${who} role=reviewer`;
};

const assignVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "spec") {
    throw new ValidationError(
      `role(verb: \"assign\") expects a Spec ref; got ${resolved.entity.kind}.`,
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

const unassignVerb: VerbHandler = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "spec") {
    throw new ValidationError(
      `role(verb: \"unassign\") expects a Spec ref; got ${resolved.entity.kind}.`,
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

const ROLE_VERBS: Readonly<Record<string, VerbHandler>> = {
  set: setVerb,
  assign: assignVerb,
  unassign: unassignVerb,
  claim: claimVerb,
  unclaim: unclaimVerb,
};

export const rolesTools: ToolSpec[] = [
  {
    name: "role",
    annotations: { title: "Spec roles, assignment and checkout", readOnlyHint: false, destructiveHint: false },
    description:
      "Change who holds what on a Spec (verb one of set, assign, unassign, claim, unclaim). Every verb " +
      "takes the Spec's `ref`; identify a user by email or user id.\n" +
      "- set: set a user's role — 'editor' (promote, idempotent) or 'reviewer' (demote: the editor row " +
      "goes and the user falls back to the implicit reviewer default), e.g. role({ verb: 'set', ref, " +
      "user: 'dev@acme.com', role: 'reviewer' }). `user` is required; `role` defaults to 'editor'. Role is " +
      "independent of assignment, and there is no last-editor lock.\n" +
      "- assign: assign a user (ticket-style 'who is moving this Spec now'), e.g. role({ verb: 'assign', " +
      "ref }). Omit `user` to self-assign. Idempotent; never changes a role; a Spec may have several " +
      "assignees.\n" +
      "- unassign: remove a user's assignment, e.g. role({ verb: 'unassign', ref, user }). `user` is " +
      "required (no self-default on the removing path). Idempotent; the role is untouched.\n" +
      "- claim: check the Spec out for the thread you're working in, binding this session to it so your " +
      "in-flow edits are attributed to it. Rarely needed by hand — editing anything on a Spec checks it " +
      "out for you. Use it to take over a Spec a colleague recently held (always succeeds; you get a " +
      "heads-up), or to bind a Spec you'll build in a different thread. Idempotent.\n" +
      "- unclaim: release your checkout — the explicit check-in. A no-op if you weren't the holder.\n" +
      "Reading a Spec's roles is get(view: 'roles').",
    schema: {
      verb: z
        .enum(["set", "assign", "unassign", "claim", "unclaim"])
        .describe("set | assign | unassign | claim | unclaim — the operation on the Spec."),
      ref: z.string().describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      user: z
        .string()
        .optional()
        .describe(
          "Target user — an email (e.g. `dev@acme.com`) or a user id. Required for set and unassign; " +
            "optional for assign (defaults to you); unused by claim / unclaim.",
        ),
      role: z
        .enum(["editor", "reviewer"])
        .optional()
        .describe("set only: 'editor' (promote) or 'reviewer' (demote). Defaults to 'editor'."),
      verbose: VERBOSE_FIELD,
    },
    // Dispatch on the verb explicitly: the in-app path does not run this zod schema
    // (spec-511 issue-5), so an absent or unknown verb is refused here.
    handler: async (input, ctx) => {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const run =
        typeof input.verb === "string" && Object.hasOwn(ROLE_VERBS, input.verb)
          ? ROLE_VERBS[input.verb]
          : undefined;
      if (!run) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`role\` — use one of set, assign, unassign, claim, unclaim.`,
        );
      }
      return run(input, ctx);
    },
  },

  // ── Standards (named verbs) — RESTORED (spec-143 dec-1) ───
  // The `search_standards` spec that lived here is REMOVED (b-34 D-5);
  // `search_memex({ kind: 'standard' })` is the replacement and the
  // migration-map entry catches old callers. The standards-only verbs
  // (standard(verb: "flag-drift"), standard(verb: "propose-change")) were re-enabled by spec-143 dec-1
  // (the half of spec-63 dec-6 that was blocked on the standards tooling
  // returning) and registered in the shared tool manifest (std-16). Their
  // write path lives in services/standards.ts and enforces the standards-only
  // invariant via loadOwnedStandard.
];

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `get_spec_roles` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const rolesView: ReadView = {
  annotations: { title: "Get Spec roles", readOnlyHint: true, destructiveHint: false },
  description:
    "List the editors of a Spec (the elevated members) and report the caller's own resolved role. " +
    "Reviewers are implicit — they hold no row, so they are not enumerated; a Spec with no editors " +
    "lists none. Read-only: querying never writes a member row.",
  schema: {
    ref: z.string().describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
    verbose: VERBOSE_FIELD,
  },
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "spec") {
      throw new ValidationError(
        `get_spec_roles expects a Spec ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs } = resolved;
    const [editors, myRole] = await Promise.all([
      listEditors(memexId, doc.id),
      resolveRole(memexId, doc.id, ctx.userId),
    ]);
    const specRef = buildDocRef(slugs, doc);
    // Label by name/email only — never the user id (std-10: no raw UUIDs).
    const label = (e: { name: string | null; email: string | null }) =>
      e.name ?? e.email ?? "(unknown)";
    if (ctx.verbose) {
      const header = `# Roles on ${specRef}\n\nYour role: ${myRole}\n\n## Editors (${editors.length})`;
      if (editors.length === 0) {
        return `${header}\n\n_No editors — every member is an implicit reviewer._`;
      }
      const lines = editors.map((e) => `- ${label(e)} (${e.email ?? "no email"}) — editor`);
      return `${header}\n\n${lines.join("\n")}`;
    }
    const names = editors.map(label).join(", ");
    return `ref: ${specRef} — ${editors.length} editor${editors.length === 1 ? "" : "s"}${
      editors.length ? `: ${names}` : ""
    } (your role: ${myRole})`;
  },
};
