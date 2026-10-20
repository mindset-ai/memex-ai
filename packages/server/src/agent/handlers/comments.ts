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
} from "../../mcp/refs.js";
import {
  addComment,
  addAnchoredComment,
  addDecisionComment,
  addTaskComment,
  listComments,
  listDecisionComments,
  listTaskComments,
  listCommentsForDoc,
  reviewDocComments,
  resolveComment,
  getCommentTarget,
  getCommentReference,
  type CommentPointer,
  type CommentExtras,
  type ListCommentsOptions,
} from "../../services/comments.js";
import {
  COMMENT_TYPES,
  type CommentType,
} from "../../types/roles.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  formatComment,
  formatCommentList,
  formatDocComments,
  formatReviewComments,
  formatDocStatusHeader,
  type CommentReferenceLookup,
} from "../../formatting/formatters.js";
import {
  type ReadView,
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";

// ── Moved here from shared.ts by spec-546 t-2: this file is the symbol's only
// consumer, so it lives with its consumer and is private [per std-51].
const COMMENT_TYPE_DESC =
  `Comment taxonomy. Pick one of: ${COMMENT_TYPES.join(", ")}. ` +
  "Use `plan` before coding, `progress` for in-flight notes, `issue` for blockers, `deferred` for skipped work, " +
  "`question` when you need a human, `cross_reference` for observations whose action lives elsewhere (combine with exactly one of referenceBriefId / referenceStandardId / referenceDecisionId / referenceTaskId), " +
  "`readiness_check` for execution-plan READY/NOT READY assessments, `plan_revision` after re-submitting a plan, `drift` for standard drift findings.";

// Per dec-4 of doc-20: terse `list_comments` emits one line per comment with
// the canonical ref + type + status + a 50-char content snippet. Per b-36 T-2
// comments are path-addressable (`.../comments/c-N`), so the ref is the stable
// reference an agent pastes back into a follow-up call.
const COMMENT_SNIPPET_LEN = 50;

function formatTerseComment(
  c: {
    seq: number;
    commentType: string;
    resolvedAt: Date | null;
    content: string;
  },
  slugs: { namespace: string; memex: string } | null,
  doc: import("../../db/schema.js").Doc,
): string {
  const status = c.resolvedAt ? "resolved" : "open";
  const oneLine = c.content.replace(/\s+/g, " ").trim();
  const snippet =
    oneLine.length > COMMENT_SNIPPET_LEN
      ? `${oneLine.slice(0, COMMENT_SNIPPET_LEN)}…`
      : oneLine;
  const ref = slugs
    ? buildChildRef(slugs, doc, { type: "comments", seq: c.seq })
    : `c-${c.seq}`;
  return `(ref: ${ref}) [${c.commentType}, ${status}] "${snippet}"`;
}

function formatDocCommentsTerse(
  result: {
    sections: {
      section: { sectionType: string; title?: string | null; id: string };
      comments: { seq: number; commentType: string; resolvedAt: Date | null; content: string }[];
    }[];
    decisions: {
      decision: { seq: number };
      comments: { seq: number; commentType: string; resolvedAt: Date | null; content: string }[];
    }[];
    tasks: {
      task: { seq: number };
      comments: { seq: number; commentType: string; resolvedAt: Date | null; content: string }[];
    }[];
  },
  slugs: { namespace: string; memex: string } | null,
  doc: import("../../db/schema.js").Doc,
): string[] {
  const lines: string[] = [];
  for (const sg of result.sections) {
    const label = `section ${sg.section.title ?? sg.section.sectionType}`;
    for (const c of sg.comments) {
      lines.push(`- ${formatTerseComment(c, slugs, doc)} on ${label}`);
    }
  }
  for (const dg of result.decisions) {
    const label = `dec-${dg.decision.seq}`;
    for (const c of dg.comments) {
      lines.push(`- ${formatTerseComment(c, slugs, doc)} on ${label}`);
    }
  }
  for (const tg of result.tasks) {
    const label = `t-${tg.task.seq}`;
    for (const c of tg.comments) {
      lines.push(`- ${formatTerseComment(c, slugs, doc)} on ${label}`);
    }
  }
  return lines;
}

type CommentVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

const addVerb: CommentVerb = async (input, ctx) => {
  const ref = input.ref as string;
  // spec-126 change-10: attribute the comment to the acting user when the
  // in-app agent set ctx.userName (it acts on the signed-in human's behalf).
  // MCP/unknown callers keep the historic 'Memex agent' / source='agent'.
  const actingUser = ctx.userName;
  const authorName =
    (input.authorName as string | undefined) ?? actingUser ?? "Memex agent";
  const content = input.content as string;
  const type = input.type as CommentType | undefined;
  const referenceRef = input.referenceRef as string | undefined;
  const anchorOffset = input.anchorOffset as number | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (
    resolved.entity.kind !== "section" &&
    resolved.entity.kind !== "decision" &&
    resolved.entity.kind !== "task"
  ) {
    throw new ValidationError(
      `comment(verb: "add") expects a section, decision, or task ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;

  const extras: CommentExtras = {
    // human when the in-app agent acts for a signed-in user (change-10);
    // agent otherwise (MCP / no bound human) — preserves the v0 semantics.
    source: actingUser ? "human" : "agent",
    ...(type !== undefined ? { type } : {}),
  };
  if (referenceRef !== undefined) {
    const xref = await resolveRefArg(ctx, referenceRef, "referenceRef");
    switch (xref.entity.kind) {
      case "spec":
        // referenceBriefId column predates the Spec → Spec rename and is
        // kept stable to avoid a schema/data migration; the value is a
        // Spec doc id.
        extras.referenceBriefId = xref.entity.row.id;
        break;
      case "standard":
        extras.referenceStandardId = xref.entity.row.id;
        break;
      case "decision":
        extras.referenceDecisionId = xref.entity.row.id;
        break;
      case "task":
        extras.referenceTaskId = xref.entity.row.id;
        break;
      default:
        throw new ValidationError(
          `referenceRef must resolve to a spec, standard, decision, or task; got ${xref.entity.kind}.`,
        );
    }
  }

  // spec-100: anchoring only applies to section targets. Reject the
  // combination early rather than silently dropping the offset.
  if (anchorOffset !== undefined && resolved.entity.kind !== "section") {
    throw new ValidationError(
      `anchorOffset is only valid when commenting on a section; got ${resolved.entity.kind}.`,
    );
  }

  let comment;
  if (resolved.entity.kind === "section") {
    comment =
      anchorOffset !== undefined
        ? await addAnchoredComment(
            memexId,
            resolved.entity.row.id,
            authorName,
            content,
            anchorOffset,
            extras,
          )
        : await addComment(memexId, resolved.entity.row.id, authorName, content, extras);
  } else if (resolved.entity.kind === "decision") {
    comment = await addDecisionComment(
      memexId,
      resolved.entity.row.id,
      authorName,
      content,
      extras,
    );
  } else {
    comment = await addTaskComment(memexId, resolved.entity.row.id, authorName, content, extras);
  }

  if (ctx.verbose) {
    return `${formatDocStatusHeader(doc)}\n\n${formatComment(comment)}`;
  }
  const commentRef = buildChildRef(slugs, doc, { type: "comments", seq: comment.seq });
  return `Comment added (ref: ${commentRef}).`;
};

const resolveVerb: CommentVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolution = input.resolution as string | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "comment") {
    throw new ValidationError(
      `comment(verb: "resolve") expects a comment ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const comment = await resolveComment(memexId, entity.row.id, resolution, reqCtx(ctx));
  if (ctx.verbose) {
    return `${formatDocStatusHeader(doc)}\n\nComment resolved.\n${formatComment(comment)}`;
  }
  const commentRef = buildChildRef(slugs, doc, { type: "comments", seq: comment.seq });
  return `Comment resolved (ref: ${commentRef}).`;
};

// What each verb cannot do without, and what it refuses rather than ignores, checked
// before any lookup or write: the folded schema leaves each verb's arguments optional. An
// argument meant for the other verb is refused — silently dropping a `content` on resolve, or a
// `resolution` on add, would let an agent report text that was never stored.
const COMMENT_VERBS: Readonly<
  Record<string, { run: CommentVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  add: { run: addVerb, needs: ["ref", "content"], forbids: ["resolution", "status"] },
  resolve: {
    run: resolveVerb,
    needs: ["ref"],
    forbids: ["content", "authorName", "type", "referenceRef", "anchorOffset"],
  },
};

export const commentsTools: ToolSpec[] = [
  {
    // spec-511 t-12: folded from add_comment / update_comment (now MCP aliases).
    // A reviewer's allowance names both verbs (comment:add, comment:resolve); the
    // drift mode names only comment:resolve — both are checked per (tool, verb).
    name: "comment",
    annotations: { title: "Comment", readOnlyHint: false, destructiveHint: false },
    description:
      "Comment on a Spec's sections, decisions, and tasks (verb one of add, resolve).\n" +
      "- add: post a comment. `ref` is a canonical ref to a section, decision, or task. When called via MCP the " +
      "comment is stamped `source='agent'` automatically. **Use type=`question` when you hit a knowledge gap the " +
      "codebase can't answer** — surface it to the user this way rather than producing plausible-looking code. " +
      "e.g. comment({ verb: 'add', ref: '<ns>/<mx>/specs/spec-N/sections/s-M', content, type: 'question' }).\n" +
      "- resolve: close a comment after addressing it. `ref` is the comment's canonical ref; include a " +
      "`resolution` describing what was done. e.g. comment({ verb: 'resolve', ref: '<ns>/<mx>/specs/spec-N/comments/c-K', resolution }).",
    schema: {
      verb: z.enum(["add", "resolve"]).describe("add: post a comment. resolve: close one by its ref."),
      ref: z
        .string()
        .describe(
          "add: the comment's target — a section, decision, or task (e.g. `mindset/main/specs/spec-N/sections/s-N`, `.../decisions/dec-N`, `.../tasks/t-N`). resolve: the comment itself (`.../comments/c-N`).",
        ),
      authorName: z
        .string()
        .optional()
        .describe("add: display name for the comment author. Defaults to the signed-in user in the app, 'Memex agent' otherwise."),
      content: z.string().optional().describe("add (required): comment body (markdown)."),
      type: z
        .enum(COMMENT_TYPES as readonly [string, ...string[]])
        .optional()
        .describe(`add: ${COMMENT_TYPE_DESC}`),
      referenceRef: z
        .string()
        .optional()
        .describe(
          "add: cross-reference target — canonical ref to a spec, standard, decision, or task. Use only with type=cross_reference.",
        ),
      anchorOffset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "add — geo-comments: anchor this comment to a point in a SECTION's markdown. Character offset into the section source where the `[^c-N]` marker is inserted. The snapshot of the surrounding sentence is captured automatically. Only valid when `ref` is a section.",
        ),
      // Kept only so a call carrying the old update_comment shape stays honest:
      // "resolved" is what resolve does anyway; any other value is refused, as
      // update_comment's z.literal("resolved") refused it.
      status: z
        .string()
        .optional()
        .describe("Not needed: resolve always resolves. Accepted only as 'resolved', for old update_comment calls."),
      resolution: z.string().optional().describe("resolve: optional note describing what was done to resolve the comment."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(COMMENT_VERBS, input.verb)
          ? COMMENT_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`comment\` — use one of add, resolve.`,
        );
      }
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      if (missing.length > 0) {
        throw new ValidationError(
          `\`comment(verb: "${input.verb as string}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        throw new ValidationError(
          `\`comment(verb: "${input.verb as string}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")} — ` +
            (input.verb === "add"
              ? `to close a comment, call \`comment(verb: "resolve")\` with its ref.`
              : `to post a new comment, call \`comment(verb: "add")\` on the section, decision, or task.`),
        );
      }
      if (input.status !== undefined && input.status !== "resolved") {
        throw new ValidationError(
          `\`comment(verb: "resolve")\` only resolves a comment; status ${JSON.stringify(input.status)} is not supported. Omit \`status\`.`,
        );
      }
      return verb.run(input, ctx);
    },
  },
  // ── Spec lifecycle ─────────────────────────────────────
];

/** spec-511 t-15 (dec-12): list(of: "comments") — was list_comments. */
export const commentsListView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const types = input.types as CommentType[] | undefined;
    const mode = input.mode as string | undefined;

    const resolved = await resolveRefArg(ctx, ref);
    const { memexId, doc, slugs } = resolved;

    // Doc-scoped paths
    if (isDocLikeKind(resolved.entity.kind)) {
      if (mode === "review") {
        const allowed: CommentType[] =
          types && types.length > 0
            ? types
            : COMMENT_TYPES.filter((t) => t !== "progress");
        const result = await reviewDocComments(memexId, doc.id, { typeFilter: allowed });
        if (ctx.verbose) {
          return `${formatDocStatusHeader(doc)}\n\n${formatReviewComments(result)}`;
        }
        const lines = formatDocCommentsTerse(result, slugs, doc);
        if (lines.length === 0) return "No open comments to review on this doc.";
        return lines.join("\n");
      }

      const opts: ListCommentsOptions = {};
      if (types && types.length > 0) opts.typeFilter = types;
      const result = await listCommentsForDoc(memexId, doc.id, opts);
      if (ctx.verbose) {
        return `${formatDocStatusHeader(doc)}\n\n${formatDocComments(result)}`;
      }
      const lines = formatDocCommentsTerse(result, slugs, doc);
      if (lines.length === 0) return "No comments on this doc.";
      return lines.join("\n");
    }

    // Single-target paths.
    if (
      resolved.entity.kind !== "section" &&
      resolved.entity.kind !== "decision" &&
      resolved.entity.kind !== "task"
    ) {
      throw new ValidationError(
        `list(of: "comments") expects a doc, section, decision, or task ref; got ${resolved.entity.kind}.`,
      );
    }

    const opts: ListCommentsOptions = {};
    if (mode === "task_notes") {
      if (resolved.entity.kind !== "task") {
        throw new ValidationError("mode='task_notes' requires a task ref.");
      }
      opts.typeFilter = ["plan", "progress", "issue", "deferred", "question"] as CommentType[];
    } else if (types && types.length > 0) {
      opts.typeFilter = types;
    }

    let comments;
    if (resolved.entity.kind === "section") {
      comments = await listComments(memexId, resolved.entity.row.id, opts);
    } else if (resolved.entity.kind === "decision") {
      comments = await listDecisionComments(memexId, resolved.entity.row.id, opts);
    } else {
      comments = await listTaskComments(memexId, resolved.entity.row.id, opts);
    }

    if (ctx.verbose) {
      return `${formatDocStatusHeader(doc)}\n\n${formatCommentList(comments, slugs, doc)}`;
    }
    if (comments.length === 0) return "No comments on this target.";
    return comments
      .map((c) => `- ${formatTerseComment(c, slugs, doc)}`)
      .join("\n");
  },
};

/** The canonical ref a pointer names. */
function pointerRef(slugs: { namespace: string; memex: string }, pointer: CommentPointer): string {
  return pointer.child ? buildChildRef(slugs, pointer.doc, pointer.child) : buildDocRef(slugs, pointer.doc);
}

/**
 * spec-511 issue-11: get(view: "content") on a comment ref — the comment in full and
 * what it is on. The terse list shows a 50-character snippet and hands out this ref,
 * so reading it back is the next call; before, get refused it and pointed at the whole
 * document. A cross-reference renders as a canonical ref the reader can pass back to
 * `get`; one that does not resolve is dropped rather than shown by UUID (std-10).
 */
export const commentContentView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "comment") {
      throw new ValidationError(`get(view: "content") expects a comment ref here; got ${resolved.entity.kind}.`);
    }
    const { memexId, doc, slugs, entity } = resolved;
    const comment = entity.row;
    const target = await getCommentTarget(memexId, comment);
    const reference = await getCommentReference(memexId, comment);
    const lookup: CommentReferenceLookup = new Map(
      reference ? [[comment.id, { kind: reference.kind, handle: pointerRef(slugs, reference.pointer) }]] : [],
    );
    const shown = reference
      ? comment
      : { ...comment, referenceBriefId: null, referenceStandardId: null, referenceDecisionId: null, referenceTaskId: null };
    return [
      `ref: ${buildChildRef(slugs, doc, { type: "comments", seq: comment.seq })}`,
      `on: ${buildChildRef(slugs, doc, target)}`,
      formatComment(shown, lookup),
    ].join("\n");
  },
};
