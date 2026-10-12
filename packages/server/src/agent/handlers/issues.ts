// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import {
  z,
} from "zod";
import {
  buildChildRef,
  buildDocRef,
  memexSlugsById,
} from "../../mcp/refs.js";
import {
  createDocDraft,
} from "../../services/documents.js";
import {
  createIssue,
  listIssuesForSpec,
  getIssue as getIssueById,
  updateIssue,
  updateIssueStatus,
  convertIssueToTask,
  kickTaskToIssue,
  ISSUE_TYPES,
  isIssueType,
  type IssueType,
  type IssueStatus,
} from "../../services/issues.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  searchMemex,
  formatSearchResults,
} from "../../services/memex-search.js";
import {
  resolveEmbeddingProvider,
} from "../../services/embedding-provider.js";
import {
  suggestActiveSpecsForIssue,
} from "./related-issues.js";
import {
  type ReadView,
  MEMEX_DESC,
  VERBOSE_FIELD,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";


type IssueVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

const registerVerb: IssueVerb = async (input, ctx) => {
  const specRef = input.spec_ref as string | undefined;
  const title = input.title as string;
  const body = input.body as string;
  const type = input.type as IssueType;
  const severity = (input.severity as string | undefined) ?? null;
  const promoteToSpecOpt = input.promote_to_spec === true;

  if (!isIssueType(type)) {
    throw new ValidationError(
      `issue(verb: "register"): invalid type '${type}'. Must be one of: ${ISSUE_TYPES.join(", ")}.`,
    );
  }

  // ── Homed path: a Spec ref was supplied — create the Issue under it. ──
  if (specRef) {
    const resolved = await resolveRefArg(ctx, specRef, "spec_ref");
    if (resolved.entity.kind !== "spec") {
      throw new ValidationError(
        `issue(verb: "register"): spec_ref must resolve to a Spec; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs } = resolved;
    const created = await createIssue({
      memexId,
      docId: doc.id,
      title,
      body,
      type,
      severity,
      source: "agent",
      createdByUserId: ctx.userId,
    });
    const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: created.seq });
    if (ctx.verbose) {
      return `Registered Issue ${issueRef} (${type}, status=${created.status}) on ${doc.handle}: "${title}".`;
    }
    return `ref: ${issueRef} [${type}, ${created.status}]`;
  }

  // ── Homeless path: NO Spec ref. We never silently invent a home (std-5). ──
  const memexId = await ctx.resolveMemex(input.memex as string | undefined);

  // Option (1): promote — turn the issue into its OWN new root Spec, persist no
  // Issue row (ac-28: root Spec, parent_doc_id NULL, no orphan Issue).
  if (promoteToSpecOpt) {
    const spec = await createDocDraft(
      memexId,
      title,
      body,
      "spec",
      undefined,
      undefined,
      ctx.userId,
      reqCtx(ctx),
    );
    const slugs = await memexSlugsById(memexId);
    const specRefOut = slugs ? buildDocRef(slugs, spec) : spec.handle;
    if (ctx.verbose) {
      return `Turned the issue into a new root Spec ref: ${specRefOut} "${spec.title}". No Issue row was persisted — the issue is now the Spec.`;
    }
    return `Spec created from issue: ref: ${specRefOut} "${spec.title}".`;
  }

  // No promote flag → return the two-option assist. PERSIST NOTHING (ac-25/ac-26).
  // Option (2) ranking is delegated to suggestActiveSpecsForIssue (below) so the
  // vector-path ranking + active-only filter (ac-27) is testable in isolation.
  const provider = resolveEmbeddingProvider();
  const activeSpecHits = await suggestActiveSpecsForIssue(
    memexId,
    title,
    body,
    provider,
    5,
  );

  const optionTwo =
    activeSpecHits.length > 0
      ? activeSpecHits
          .map(
            (h, i) =>
              `   ${i + 1}. ${h.path} — "${h.title}" (${h.status}) — call issue(verb: "register") again with spec_ref: "${h.path}"`,
          )
          .join("\n")
      : "   (no active Spec matched the issue text — use option 1, or name a spec_ref explicitly)";

  return (
    `No Spec ref supplied — an Issue is never persisted without a home. ` +
    `Nothing was created. Pick where this Issue lives:\n\n` +
    `(1) Turn it into its OWN new Spec — call issue(verb: "register") again with promote_to_spec: true ` +
    `(creates a root Spec seeded from the issue; no separate Issue row).\n\n` +
    `(2) Link it to the best-suited active Spec — call issue(verb: "register") again with one of these spec_ref values:\n` +
    optionTwo
  );
};

const updateVerb: IssueVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "issue") {
    throw new ValidationError(
      `issue(verb: "update") expects an issue ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const updated = await updateIssue(memexId, entity.row.id, {
    title: input.title as string | undefined,
    body: input.body as string | undefined,
    severity: input.severity as string | undefined,
  });
  const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: updated.seq });
  const sev = updated.severity ? `, ${updated.severity}` : "";
  if (ctx.verbose) {
    return `Updated Issue ${issueRef} [${updated.type}, ${updated.status}${sev}] "${updated.title}".`;
  }
  return `ref: ${issueRef} [${updated.type}, ${updated.status}${sev}]`;
};

const resolveVerb: IssueVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolution = input.resolution as "resolved" | "wont_fix";
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "issue") {
    throw new ValidationError(
      `issue(verb: "resolve") expects an issue ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const updated = await updateIssueStatus(memexId, entity.row.id, resolution);
  const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: updated.seq });
  if (ctx.verbose) {
    return `Resolved Issue ${issueRef} → status=${updated.status} "${updated.title}".`;
  }
  return `ref: ${issueRef} [${updated.type}, ${updated.status}]`;
};

const convertVerb: IssueVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "issue") {
    throw new ValidationError(
      `issue(verb: "convert-to-task") expects an issue ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const result = await convertIssueToTask(memexId, entity.row.id, reqCtx(ctx));
  const taskRef = buildChildRef(slugs, doc, { type: "tasks", seq: result.task.seq });
  const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: result.issue.seq });
  if (ctx.verbose) {
    return (
      `Converted Issue ${issueRef} → Task ${taskRef} "${result.task.title}" (status=not_started). ` +
      `Minted a verifying implementation AC and linked it. The Issue is now status=converted; it ` +
      `auto-resolves when the Task is complete and the AC's latest test event passes.`
    );
  }
  return `ref: ${taskRef} [task, not_started] (from issue ${issueRef}, now converted)`;
};

const RESOLUTIONS = ["resolved", "wont_fix"] as const;

// What each verb cannot do without, and what it refuses rather than ignores, checked
// before any lookup or write: the folded schema makes every argument optional, and the
// in-app path does not run the zod schema at all (spec-511 issue-5). An argument meant
// for another verb is refused — dropping a `resolution` on update, or a `title` on
// resolve, would let an agent report a change that never landed. `status` is in no
// verb's schema, but the MCP schema is loose and the old update_issue habit is to send
// it, so every verb refuses it by name: an Issue closes only through resolve.
const ISSUE_VERBS: Readonly<
  Record<string, { run: IssueVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  register: { run: registerVerb, needs: ["title", "body", "type"], forbids: ["ref", "resolution", "status"] },
  update: {
    run: updateVerb,
    needs: ["ref"],
    forbids: ["spec_ref", "memex", "type", "promote_to_spec", "resolution", "status"],
  },
  resolve: {
    run: resolveVerb,
    needs: ["ref", "resolution"],
    forbids: ["spec_ref", "memex", "title", "body", "type", "severity", "promote_to_spec", "status"],
  },
  "convert-to-task": {
    run: convertVerb,
    needs: ["ref"],
    forbids: ["spec_ref", "memex", "title", "body", "type", "severity", "promote_to_spec", "resolution", "status"],
  },
};

export const issuesTools: ToolSpec[] = [
  {
    // spec-511 t-12: folded from register_issue / update_issue / resolve_issue /
    // convert_issue_to_task (now MCP aliases). The reads (list_issues, get_issue,
    // search_issues) stay their own tools [per std-54 cl-2], and kick_task_to_issue
    // stays its own tool because it hard-deletes a Task (cl-3). Every allow-list
    // and the phase gate decide per (tool, verb): a reviewer may only register, and
    // convert-to-task alone is build-phase (it mints a Task).
    name: "issue",
    annotations: { title: "Issue", readOnlyHint: false, destructiveHint: false },
    description:
      "Manage a Spec's Issues — bugs and todos (verb one of register, update, resolve, convert-to-task).\n" +
      "- register: raise an Issue against a Spec. Pass `spec_ref` to home it on that Spec as a whole (it does " +
      "NOT anchor to a section/decision/task); an Issue may be raised in ANY Spec status (no phase guard). " +
      "**Every Issue must be bound to a Spec — a homeless Issue is never persisted (mindset-prod/memex-building-itself/standards/std-5, " +
      "no silent default home).** If you OMIT `spec_ref`, this persists NOTHING and returns a two-option assist: (1) turn the " +
      "issue into its OWN new root Spec (call again with `promote_to_spec: true`), or (2) link it to the " +
      "best-suited active Spec from a ranked list (call again with that `spec_ref`). " +
      "e.g. issue({ verb: 'register', spec_ref: '<ns>/<mx>/specs/spec-N', title, body, type: 'bug' }).\n" +
      "- update: change an Issue's `title`, `body` and/or `severity`. Status changes go through resolve.\n" +
      "- resolve: close an Issue with `resolution: 'resolved'` (addressed) or `'wont_fix'` (deliberately not).\n" +
      "- convert-to-task (build phase): pull an open Issue into an agent Task in ONE atomic operation — it " +
      "creates the Task (seeded from the Issue), mints a verifying implementation AC parented to the Issue, " +
      "links the Task to it, and sets the Issue → converted. A bug-Issue's AC starts RED: write the failing " +
      "reproduction test first, then fix until it goes GREEN — the Issue auto-resolves when the Task is " +
      "complete AND the AC's latest test event passes. Partial failure rolls everything back.",
    schema: {
      verb: z
        .enum(["register", "update", "resolve", "convert-to-task"])
        .describe("register: raise one. update: edit its fields. resolve: close it. convert-to-task: pull it into a Task."),
      ref: z
        .string()
        .optional()
        .describe("update / resolve / convert-to-task (required): the Issue, e.g. `mindset/main/specs/spec-N/issues/issue-N`."),
      memex: z.string().optional().describe(
        "register: " + MEMEX_DESC + " (not needed if `spec_ref` is provided — the Memex is inferred from the Spec).",
      ),
      spec_ref: z.string().optional().describe(
        "register: canonical ref to the parent Spec, e.g. `mindset/main/specs/spec-N`. OMIT to receive the " +
        "homeless-issue assist (no Issue is persisted) instead of creating one.",
      ),
      title: z.string().optional().describe("register (required) / update: one-line summary of the bug/todo."),
      body: z.string().optional().describe(
        "register (required) / update: the detail — for a bug, the symptom + reproduction/context; for a todo, " +
        "the work to be done. Carry enough structure that the Issue can be pulled into a Task without re-discovery.",
      ),
      type: z.enum(["bug", "todo"]).optional().describe(
        "register (required): `bug` (closes the bug→failing-AC→green-AC→resolved loop) or `todo` (forward-looking human-level backlog).",
      ),
      severity: z.string().optional().describe(
        "register / update: free-text severity (e.g. low / medium / high / critical).",
      ),
      promote_to_spec: z.boolean().optional().describe(
        "register — homeless-issue option (1): with NO `spec_ref`, create a new root Spec (parent_doc_id NULL) " +
        "seeded from the issue title/body and persist NO Issue row (the issue becomes the Spec). " +
        "Ignored when `spec_ref` is set.",
      ),
      resolution: z.enum(RESOLUTIONS).optional().describe(
        "resolve (required): `resolved` (addressed) or `wont_fix` (deliberately not addressed).",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(ISSUE_VERBS, input.verb)
          ? ISSUE_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`issue\` — use one of register, update, resolve, convert-to-task.`,
        );
      }
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      if (missing.length > 0) {
        throw new ValidationError(
          `\`issue(verb: "${input.verb as string}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        // register homes the Issue on a Spec with `spec_ref`; `ref` names an existing Issue.
        const hint =
          input.verb === "register" && supplied.includes("ref")
            ? " To home the Issue on a Spec, pass the Spec's ref as `spec_ref`."
            : supplied.includes("status") && input.verb !== "resolve"
              ? " To close an Issue, call `issue(verb: \"resolve\")` with a `resolution`."
              : "";
        throw new ValidationError(
          `\`issue(verb: "${input.verb as string}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")}.${hint}`,
        );
      }
      if (input.resolution !== undefined && !(RESOLUTIONS as readonly unknown[]).includes(input.resolution)) {
        throw new ValidationError(
          `\`issue(verb: "resolve")\`: resolution must be one of ${RESOLUTIONS.join(", ")}; got ${JSON.stringify(input.resolution)}.`,
        );
      }
      return verb.run(input, ctx);
    },
  },
  {
    name: "list_issues",
    annotations: { title: "List issues", readOnlyHint: true, destructiveHint: false },
    description:
      "List the Issues registered on a Spec, optionally filtered by `type` ('bug' | 'todo') or " +
      "`status` ('open' | 'converted' | 'resolved' | 'wont_fix'). Ordered by `issue-N` handle.",
    schema: {
      ref: z.string().describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      type: z.enum(["bug", "todo"]).optional().describe("Filter by Issue type."),
      status: z
        .enum(["open", "converted", "resolved", "wont_fix"])
        .optional()
        .describe("Filter by Issue status."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const type = input.type as IssueType | undefined;
      const status = input.status as IssueStatus | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "spec") {
        throw new ValidationError(
          `list_issues expects a Spec ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;
      const rows = await listIssuesForSpec(memexId, doc.id, { type, status });
      if (rows.length === 0) {
        return `No Issues on ${slugs.namespace}/${slugs.memex}/specs/${doc.handle} matching the filter.`;
      }
      const lines = rows.map((r) => {
        const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: r.seq });
        const sev = r.severity ? `, ${r.severity}` : "";
        return `- ref: ${issueRef} [${r.type}, ${r.status}${sev}] "${r.title}"`;
      });
      return `${rows.length} Issue${rows.length === 1 ? "" : "s"}\n${lines.join("\n")}`;
    },
  },
  {
    name: "kick_task_to_issue",
    annotations: { title: "Kick task to issue", readOnlyHint: false, destructiveHint: true },
    description:
      "Up-bridge (the FOURTH escalation shape): when an agent Task hits agent-impossible work that " +
      "needs offline / human / external action, push it back up into a human Todo Issue and DELETE the " +
      "dead Task — the durable record becomes the Issue. Pass `reason` describing the offline work " +
      "needed. If the Task originated from an issue→task conversion, the ORIGIN Issue is reverted " +
      "converted→open (with the reason folded in) instead of creating a duplicate — one Issue, not two.",
    schema: {
      ref: z.string().describe("Canonical ref to the agent Task, e.g. `mindset/main/specs/spec-N/tasks/t-N`."),
      reason: z.string().describe(
        "Why the agent cannot complete this Task — the offline / human / external work that's needed.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const reason = input.reason as string;
      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "task") {
        throw new ValidationError(
          `kick_task_to_issue expects a task ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs, entity } = resolved;
      const result = await kickTaskToIssue(memexId, entity.row.id, reason);
      const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: result.issue.seq });
      if (ctx.verbose) {
        return result.reverted
          ? `Kicked Task t-${(entity.row as { seq: number }).seq} back: reverted its origin Issue ${issueRef} → open (note folded in) and deleted the Task. One Issue, not two.`
          : `Kicked Task t-${(entity.row as { seq: number }).seq} back: created open todo Issue ${issueRef} "${result.issue.title}" on ${doc.handle} and deleted the Task.`;
      }
      return `ref: ${issueRef} [todo, open]${result.reverted ? " (reverted origin)" : ""} (task deleted)`;
    },
  },
  {
    name: "search_issues",
    annotations: { title: "Search issues", readOnlyHint: true, destructiveHint: false },
    description:
      "Search Issues across the Memex — a scoped wrapper over the unified search restricted to " +
      "`kind: 'issue'`. Returns cross-spec Issue matches ranked by RRF over FTS + vector arms: an " +
      "Issue registered on one Spec is discoverable from another. Excludes archived/paused content " +
      "by default. Use this to spot a pre-existing Issue overlapping work in flight before raising a duplicate.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      query: z.string().describe("Free-text query over Issue title + body."),
      includeArchived: z
        .boolean()
        .optional()
        .describe("Include Issues on archived/paused Specs. Default false."),
      limit: z
        .number()
        .int()
        .positive()
        .max(50)
        .optional()
        .describe("Cap on hits returned. Default 8."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const memex = input.memex as string | undefined;
      const query = input.query as string;
      const includeArchived = input.includeArchived as boolean | undefined;
      const limit = input.limit as number | undefined;

      const memexId = await ctx.resolveMemex(memex);
      const provider = resolveEmbeddingProvider();
      const hits = await searchMemex(memexId, query, {
        kind: "issue",
        includeArchived,
        limit,
        provider,
      });
      return formatSearchResults(query, hits, { verbose: ctx.verbose });
    },
  },

  // ── Roles + assignment (spec-118) ─────────────────────────
  // Per-Spec roles (editor | reviewer) and ticket-style assignment are TWO
  // independent axes (dec-3). Role decides capability + UI posture on a single
  // Spec and sits ABOVE the org access gate (std-4) — it never narrows read
  // access. Storage carries only elevated rows: an 'editor' row exists or the
  // member resolves to the implicit 'reviewer' default, so reading never writes
  // a row, promote is an idempotent INSERT, demote is a DELETE, and a Spec may
  // hold zero editors (dec-5/dec-6, ac-16). Assignment is a separate relation —
  // assigning never implies a role and is allowed for any active org member,
  // including a reviewer (ac-12). Every write flows through mutate() and emits
  // on the unified bus (std-8, ac-20). Tenancy is 404-not-403 via the service
  // layer (std-7). A USER target is given as an email or a user id.
];

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `get_issue` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const issueContentView: ReadView = {
  annotations: { title: "Get issue", readOnlyHint: true, destructiveHint: false },
  description:
    "Get a single Issue by canonical ref. Returns the type, status, severity, title, and " +
    "(in verbose mode) the body.",
  schema: {
    ref: z.string().describe("Canonical ref to the Issue, e.g. `mindset/main/specs/spec-N/issues/issue-N`."),
    verbose: VERBOSE_FIELD,
  },
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "issue") {
      throw new ValidationError(
        `get_issue expects an issue ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs, entity } = resolved;
    // Re-fetch through the service so tenancy is asserted in the service layer
    // (std-7) rather than relied on from the resolver alone.
    const issue = await getIssueById(memexId, entity.row.id);
    const issueRef = buildChildRef(slugs, doc, { type: "issues", seq: issue.seq });
    const sev = issue.severity ? `, ${issue.severity}` : "";
    if (ctx.verbose) {
      return `ref: ${issueRef} [${issue.type}, ${issue.status}${sev}] "${issue.title}"\n\n${issue.body}`;
    }
    return `ref: ${issueRef} [${issue.type}, ${issue.status}${sev}] "${issue.title}"`;
  },
};
