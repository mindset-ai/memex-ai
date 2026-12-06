// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import { checkDriftReason, DRIFT_REASON_MAX } from "../../services/drift-reason.js";
import { CREATED_PAGE_PROSE, PROPOSAL_CONSENT_RULE, renderProposalDecisionHandoff } from "@memex/shared";
import { afterCommit } from "../../services/after-commit.js";
import { docUrl } from "../../formatting/formatters.js";
import { createdPageLink } from "./created-page-link.js";
import {
  z,
} from "zod";
import {
  buildChildRef,
  buildDocRef,
  memexSlugsById,
} from "../../mcp/refs.js";
import {
  flagDrift,
  proposeStandardChange,
  setStandardPlainTerms,
  PLAIN_SUMMARY_MAX,
  SHORT_NAME_MAX,
  type ProposalOperationInput,
} from "../../services/standards.js";
import { acceptStandardChange } from "../../services/standard-accept.js";
import {
  createDocDraft,
} from "../../services/documents.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  fullDocState,
  formatState,
} from "./doc-state.js";
import {
  MEMEX_DESC,
  VERBOSE_FIELD,
  reqCtx,
  resolveRefArg,
  type ToolSpec,
  type ToolCtx,
} from "./tool-contract.js";
import { eq } from "drizzle-orm";
import { db } from "../../db/connection.js";
import { docSections, documents } from "../../db/schema.js";

// ── Moved here from shared.ts by spec-546 t-2: this file is the symbol's only
// consumer, so it lives with its consumer and is private [per std-51].
/**
 * Build the canonical ref for a comment that landed on a standard SECTION
 * (`standard` flag-drift). The tool takes a canonical section
 * ref and resolve it to the section UUID server-side (see
 * resolveStandardSectionRef, spec-143 ac-14); the resulting comment lives under
 * the standard's `std-N` handle and so also has a canonical ref. Returns null
 * only if the section/standard or memex slugs can't be resolved (in which case
 * the handler omits the `ref:` line entirely rather than leaking a raw UUID).
 */
async function buildStandardCommentRef(
  memexId: string,
  standardSectionId: string,
  commentSeq: number,
): Promise<string | null> {
  const section = await db.query.docSections.findFirst({
    where: eq(docSections.id, standardSectionId),
  });
  if (!section) return null;
  const standard = await db.query.documents.findFirst({
    where: eq(documents.id, section.docId),
  });
  if (!standard) return null;
  const slugs = await memexSlugsById(memexId);
  if (!slugs) return null;
  return buildChildRef(slugs, standard, { type: "comments", seq: commentSeq });
}

/**
 * Resolve a standard-section `ref` arg (e.g.
 * `<ns>/<mx>/standards/std-N/sections/s-M`) to its owning memex + raw section
 * UUID, for `standard(verb: "flag-drift")`.
 *
 * spec-143 ac-14: these verbs used to take a raw section UUID via
 * `resolveMemexFromEntity("section", …)`, but the read surface only ever emits
 * `s-N` section refs (see `formatStandard` — `Section #N | ref: …/sections/s-N`),
 * never a section UUID, so the UUID-only contract made them uncallable from MCP
 * and contradicted the "UUIDs are not accepted on the MCP boundary" invariant.
 * They now take the canonical ref and resolve it server-side, exactly like
 * `section(verb: "update")` / `clause(verb: "edit")`. `resolveRefArg` rejects a raw UUID up front
 * via `assertRefNotUuid`.
 */
async function resolveStandardSectionRef(
  ctx: ToolCtx,
  ref: string,
): Promise<{ memexId: string; sectionId: string }> {
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "section") {
    throw new ValidationError(
      `Expected a standard section ref (e.g. \`<ns>/<mx>/standards/std-N/sections/s-M\`); got ${resolved.entity.kind}.`,
    );
  }
  if (resolved.doc.docType !== "standard") {
    throw new ValidationError(
      `\`${ref}\` is a section on a ${resolved.doc.docType}, not a standard. \`standard(verb: "flag-drift")\` only operates on standard sections.`,
    );
  }
  return { memexId: resolved.memexId, sectionId: resolved.entity.row.id };
}

/**
 * Resolve a canonical DECISION ref (e.g. `<ns>/<mx>/specs/spec-N/decisions/dec-M`)
 * to its memexId + decision id, rejecting a raw UUID up front (std-10). spec-497
 * dec-3: used by flag-drift's optional `decisionRef` so an agent can link the drift
 * it flags to the decision that prompted it. When `expectMemexId` is supplied the
 * decision MUST belong to that memex — a cross-tenant ref is a 404-shaped
 * ValidationError, never a silent accept (std-7 spirit).
 */
async function resolveDecisionRefArg(
  ctx: ToolCtx,
  ref: string,
  expectMemexId?: string,
): Promise<{ memexId: string; decisionId: string }> {
  const resolved = await resolveRefArg(ctx, ref, "decisionRef");
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `Expected a decision ref (e.g. \`<ns>/<mx>/specs/spec-N/decisions/dec-M\`); got ${resolved.entity.kind}.`,
    );
  }
  if (expectMemexId !== undefined && resolved.memexId !== expectMemexId) {
    throw new ValidationError(
      `decisionRef \`${ref}\` is not in the same Memex as the standard section being flagged.`,
    );
  }
  return { memexId: resolved.memexId, decisionId: resolved.entity.row.id };
}


type StandardVerb = ToolSpec["handler"];

// spec-511 t-11: one function per verb of the folded `standard` tool, so each body
// runs straight through to its single write (the spec-560 post-commit guard).
const flagDriftVerb: StandardVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const observation = input.observation as string;
  const decisionRef = input.decisionRef as string | undefined;
  // spec-669 dec-8: checked before any read or write [per std-53].
  const reason = checkDriftReason(input.reason, '`standard(verb: "flag-drift")`');

  // spec-143 ac-14: address the section by canonical ref, not a raw UUID
  // (see resolveStandardSectionRef).
  const { memexId, sectionId } = await resolveStandardSectionRef(ctx, ref);
  // spec-497 dec-3: resolve the optional triggering-decision ref (same-memex
  // enforced) to stamp drift_decision_id for the knowledge-graph edge.
  const driftDecisionId = decisionRef
    ? (await resolveDecisionRefArg(ctx, decisionRef, memexId)).decisionId
    : null;
  // spec-156 W2 (FINDING 3): thread the invoking surface so the
  // standard_drift event is attributed to the actor (mcp vs in_app_agent)
  // instead of falling back to channel 'server' / actorKind 'system'.
  // Same idiom as the spec(verb: update) tag path (tagCtx).
  const comment = await flagDrift(memexId, sectionId, observation, { driftDecisionId, reason }, {
    channel: ctx.channel ?? "mcp",
  });
  // b-36 D-8: emit the affected entity as a canonical `ref:` (the drift
  // comment on the standard), never a raw UUID. The drift comment lives
  // under the standard's std-N handle and so has a ref. Load the owning
  // standard to build it.
  const commentRef = await buildStandardCommentRef(memexId, sectionId, comment.seq);
  if (ctx.verbose) {
    return commentRef
      ? `Drift flagged (ref: ${commentRef}, source=agent).`
      : `Drift flagged (source=agent).`;
  }
  return commentRef ? `Drift flagged (ref: ${commentRef}).` : `Drift flagged.`;
};

const proposeChangeVerb: StandardVerb = async (input, ctx) => {
  const rawOps = input.operations as Array<{
    op: "edit" | "delete" | "add";
    ref: string;
    body?: string;
    placement?: "before" | "after";
  }>;
  const rationale = input.rationale as string | undefined;
  // spec-669 dec-8: checked before any read or write [per std-53].
  const reason = checkDriftReason(input.reason, '`standard(verb: "propose-change")`');

  // spec-530 t-2: every target is addressed by its canonical `cl-N` ref [per
  // std-10]; resolveRefArg rejects a raw UUID, exactly as the section-grained
  // contract did (spec-143 ac-14).
  let memexId: string | null = null;
  const operations = [] as ProposalOperationInput[];
  for (const raw of rawOps) {
    const resolved = await resolveRefArg(ctx, raw.ref);
    if (resolved.entity.kind !== "clause") {
      throw new ValidationError(
        `standard(verb: "propose-change") targets clauses (cl-N); got ${resolved.entity.kind} for "${raw.ref}".`,
      );
    }
    memexId = resolved.memexId;
    const clauseId = resolved.entity.row.id;
    if (raw.op === "edit") {
      operations.push({ op: "edit", clauseId, after: raw.body ?? "" });
    } else if (raw.op === "delete") {
      operations.push({ op: "delete", clauseId });
    } else {
      operations.push({
        op: "add",
        anchorClauseId: clauseId,
        placement: raw.placement ?? "after",
        body: raw.body ?? "",
      });
    }
  }
  if (memexId === null) {
    throw new ValidationError("A proposal must carry at least one clause operation.");
  }
  // spec-156 W2 (FINDING 3): thread the invoking surface so the
  // standard_drift event carries channel/user attribution (mcp vs
  // in_app_agent), not the channel 'server' / actorKind 'system' default.
  const result = await proposeStandardChange(
    memexId,
    operations,
    rationale,
    { reason },
    { channel: ctx.channel ?? "mcp" },
  );
  // b-36 D-8: emit the canonical `ref:` for the plan_revision comment that
  // landed on the standard — never a raw UUID. proposeStandardChange
  // returns the owning standard, so build the ref directly from it.
  const slugs = await memexSlugsById(memexId);
  const commentRef = slugs
    ? buildChildRef(slugs, result.standard, { type: "comments", seq: result.comment.seq })
    : null;
  const sectionLabel = result.section.title ?? result.section.sectionType;
  if (ctx.verbose) {
    return commentRef
      ? `Proposed change recorded on ${result.standard.handle} section "${sectionLabel}" (ref: ${commentRef}, source=agent). ` +
          renderProposalDecisionHandoff({ proposalRef: commentRef, subject: "standard" })
      : `Proposed change recorded on ${result.standard.handle} section "${sectionLabel}" (source=agent).`;
  }
  return commentRef
    ? `Proposed change recorded on ${result.standard.handle} section "${sectionLabel}" (ref: ${commentRef}). ` +
        renderProposalDecisionHandoff({ proposalRef: commentRef, subject: "standard" })
    : `Proposed change recorded on ${result.standard.handle} section "${sectionLabel}".`;
};

// spec-530 t-4 (dec-4): the transactional apply verb. It takes the proposal's
// comment ref and NOTHING else — no bodies, no targets, no override (ac-11).
// The proposal already carries what will be applied, so the agent cannot apply
// something other than what the human reviewed. That is deliberate: the agent's
// role here is judgement plus one gated call, not authorship.
const acceptChangeVerb: StandardVerb = async (input, ctx) => {
  const ref = input.ref as string;

  // std-10: the comment is addressed by its canonical c-N ref; resolveRefArg
  // rejects a raw UUID at the boundary.
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "comment") {
    throw new ValidationError(
      `standard(verb: "accept-change") takes a proposal comment ref (c-N); got ${resolved.entity.kind} for "${ref}".`,
    );
  }
  // spec-156 W2 (FINDING 3): thread the invoking surface so the rule change is
  // attributed to the actor (mcp vs in_app_agent) rather than defaulting to
  // channel 'server' [per std-32] — "who accepted this rule change" is exactly
  // the question the activity contract exists to answer (ac-20).
  const result = await acceptStandardChange(
    resolved.memexId,
    resolved.entity.row.id,
    reqCtx(ctx),
  );

  // b-36 D-8: lead with the canonical `ref:` of the resolved proposal, never a
  // raw UUID.
  const slugs = await memexSlugsById(resolved.memexId);
  const commentRef = slugs
    ? buildChildRef(slugs, result.standard, { type: "comments", seq: result.comment.seq })
    : null;
  const sectionLabel = result.section.title ?? result.section.sectionType;
  const opCount = `${result.applied} clause operation${result.applied === 1 ? "" : "s"}`;
  if (ctx.verbose) {
    const state = await fullDocState(resolved.memexId, result.standard.id);
    const url = await ctx.workspaceUrl(resolved.memexId);
    const head = commentRef
      ? `Proposal accepted — applied ${opCount} to ${result.standard.handle} section "${sectionLabel}" (ref: ${commentRef}).`
      : `Proposal accepted — applied ${opCount} to ${result.standard.handle} section "${sectionLabel}".`;
    return `${head}\n\n${await formatState(url, state, ctx)}`;
  }
  return commentRef
    ? `Proposal accepted — applied ${opCount} to ${result.standard.handle} section "${sectionLabel}" (ref: ${commentRef}).`
    : `Proposal accepted — applied ${opCount} to ${result.standard.handle} section "${sectionLabel}".`;
};

// spec-669 dec-1: the authoring agent writes a Standard's short name and one
// plain-language sentence — what the Standards page shows on a card in place of the
// full formal title. A verb here, not a tool of its own (std-54): it is an additive,
// non-destructive write on a Standard, the same annotations this tool already carries.
// The words are the caller's; the server never generates them (std-30 cl-6).
const describeVerb: StandardVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const shortName = input.shortName as string | undefined;
  const plainSummary = input.plainSummary as string | undefined;
  if (shortName === undefined && plainSummary === undefined) {
    throw new ValidationError(
      '`standard(verb: "describe")` needs `shortName`, `plainSummary`, or both.',
    );
  }

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "standard") {
    const got = `a ${resolved.entity.kind}`;
    throw new ValidationError(
      '`standard(verb: "describe")` takes a Standard\'s own ref (e.g. `<ns>/<mx>/standards/std-N`); ' +
        `got ${got} for "${ref}".`,
    );
  }
  const updated = await setStandardPlainTerms(
    resolved.memexId,
    resolved.doc.id,
    { shortName, plainSummary },
    reqCtx(ctx),
  );

  // spec-560 dec-2: post-commit — the write landed. This read only chooses between the
  // canonical ref and the bare handle, so a transient degrades to the handle.
  const slugsRead = await afterCommit("doc ref slugs", () => memexSlugsById(resolved.memexId));
  const slugs = slugsRead.ok ? slugsRead.value : null;
  const docRef = slugs ? buildDocRef(slugs, updated) : updated.handle;
  const shown = [
    `short name: ${updated.shortName ? JSON.stringify(updated.shortName) : "(none)"}`,
    `plain sentence: ${updated.plainSummary ? JSON.stringify(updated.plainSummary) : "(none)"}`,
  ].join(" · ");
  return `Standard described: ref: ${docRef} — ${shown}.`;
};

// What each verb cannot do without, checked before any lookup or write: the folded
// schema makes them optional (no one verb needs all of them).
// `forbids` is the other half: an argument meant for another verb is refused rather
// than ignored — ignoring it would let an agent report a change that never landed.
// accept-change applies exactly what was proposed (spec-530 ac-11), so an argument
// that reads like an edit is refused; propose-change targets clauses through
// `operations[].ref`, so a top-level `ref` is refused (spec-511 issue-6).
const STANDARD_VERBS: Readonly<
  Record<string, { run: StandardVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  "flag-drift": {
    run: flagDriftVerb,
    needs: ["ref", "observation", "reason"],
    forbids: ["operations", "rationale", "body", "shortName", "plainSummary"],
  },
  "propose-change": {
    run: proposeChangeVerb,
    needs: ["operations", "reason"],
    forbids: ["ref", "observation", "decisionRef", "body", "shortName", "plainSummary"],
  },
  "accept-change": {
    run: acceptChangeVerb,
    needs: ["ref"],
    forbids: ["operations", "observation", "decisionRef", "rationale", "reason", "body", "shortName", "plainSummary"],
  },
  describe: {
    run: describeVerb,
    needs: ["ref"],
    forbids: ["operations", "observation", "decisionRef", "rationale", "reason", "body"],
  },
};

export const standardsTools: ToolSpec[] = [
  {
    // spec-416 dec-1: the standards agent's DEDICATED standard-creation verb.
    // Deliberately has NO `docType` parameter — unlike create_doc (whose
    // free-string docType could mint a Spec / document / execution_plan), this
    // tool can only ever produce a STANDARD. That makes the spec-389 scope wall
    // (standards agent = author rules, never mint Specs/Issues/docs) hold BY
    // CONSTRUCTION, not by a guard that could regress. It is wired only into the
    // standards mode's allow-set (STANDARDS_SERVER_TOOLS) and is agent-only
    // (AGENT_ONLY_SERVER_TOOLS) — never registered on MCP, like
    // propose_scaffold_change. Creation routes through the agent's
    // render_confirmation gate (dec-2): the agent proposes, the user confirms,
    // THEN this handler fires. The handler delegates to the same createDocDraft
    // path create_doc uses with docType:'standard' — no duplicated logic.
    name: "create_standard",
    annotations: { title: "Create standard", readOnlyHint: false, destructiveHint: false },
    description:
      "Create a brand-new Standard (a durable team rule) from scratch. Pass `title` and `purpose` (the opening Rule narrative); flesh out the rest as clauses with `clause(verb: 'add')` / sections with `section(verb: 'add')` afterward. This is the ONLY way the standards agent mints a new doc — it can create Standards and nothing else (no Specs, free-form documents, execution-plans, or Issues). " +
      "Propose the creation through `render_confirmation` FIRST, showing the title + opening rule; never create until the user confirms. " +
      "**Run `search_memex({ query, kind: 'standard' })` first** to check an existing Standard doesn't already cover this — duplicate standards confuse the agent loop; surface any overlap in the confirmation before creating.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      title: z.string().describe("Standard title (1–500 chars) — the rule's headline."),
      purpose: z
        .string()
        .describe("The opening Rule narrative for the standard's Overview — what the rule is, in plain terms."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const args = input as { memex?: string; title: string; purpose?: string };
      const memexId = await ctx.resolveMemex(args.memex);
      if (!args.purpose) {
        throw new ValidationError("create_standard requires `purpose` (the opening Rule narrative).");
      }
      // Delegate to the SAME create path create_doc uses with docType:'standard'
      // (services/documents.ts: createDocDraft mints a std-N handle for standards).
      // No docType is accepted from the caller — it is pinned to 'standard' here,
      // which is what makes the scope boundary structural.
      // spec-449 dec-1: a Standard is born 'approved' (in force the moment it
      // exists) — the rule lives centrally in createDocDraft's docType branch, so
      // this path passes no explicit initialStatus.
      const doc = await createDocDraft(
        memexId,
        args.title,
        args.purpose,
        "standard",
        undefined,
        undefined,
        ctx.userId,
        reqCtx(ctx),
      );
      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      // spec-560 dec-2: post-commit — the doc already exists. This read only chooses
      // between the canonical ref and the bare handle, so a transient must degrade to
      // the handle, never report the created doc as failed.
      const slugsRead = await afterCommit("doc ref slugs", () => memexSlugsById(memexId));
      const slugs = slugsRead.ok ? slugsRead.value : null;
      const docRef = slugs ? buildDocRef(slugs, doc) : doc.handle;
      // spec-666 t-4 (ac-4): the page's URL, read post-commit like the slugs above.
      const link = await createdPageLink(ctx, memexId, (base) => docUrl(base, doc.docType, doc.handle));
      // spec-669 dec-1: the new Standard has no short name or plain sentence yet.
      return `Standard created: ref: ${docRef} "${doc.title}".${link}\n${CREATED_PAGE_PROSE.describeStandard(docRef)}`;
    },
  },
  {
    // spec-511 t-11: folded from flag_drift / propose_standard_change /
    // accept_standard_change (now MCP aliases). The in-app drift and standards
    // modes allow it per (tool, verb).
    name: "standard",
    annotations: { title: "Evolve a Standard", readOnlyHint: false, destructiveHint: false },
    description:
      "Evolve a Standard (verb one of flag-drift, propose-change, accept-change, describe).\n" +
      "- flag-drift: the rule is right but the codebase has diverged from it. Pass the section's `ref` and an " +
      "`observation`, plus a one-sentence `reason`; it posts a typed `drift` comment (sourced 'agent') that surfaces in the Inbox. " +
      "Drift often surfaces mid-change, not at the start of a task: flag the moment you see the gap. If a resolved " +
      "decision prompted it, pass its `decisionRef` so the drift links back to that decision (a decision→standard " +
      "edge on the knowledge graph). e.g. standard({ verb: 'flag-drift', ref: '<ns>/<mx>/standards/std-N/sections/s-M', " +
      "observation, reason }).\n" +
      "- propose-change: the rule itself is wrong. Correct its RULE TEXT at the clause grain with `operations`, " +
      "each one of: an edit (the clause's cl-N ref plus its new text), a delete (the ref alone), or an add (the " +
      "ANCHOR clause's cl-N ref, which side to insert on, and the new text). Every entry must target the same " +
      "section. Pass a one-sentence `reason` too. It lands as a typed plan_revision comment the standard owner reviews. " +
      PROPOSAL_CONSENT_RULE +
      " You do NOT supply a " +
      "clause's current text: the server reads it, which is what lets the accept detect it changing underneath.\n" +
      "- accept-change: apply an open proposal. Pass ONLY the proposal's comment `ref` — what lands is exactly " +
      "what was proposed. Every clause operation lands, or none does, and the proposal is resolved 'accepted' in " +
      "the same transaction. If the rule text changed after the proposal was written, it REFUSES rather than " +
      "overwriting, and names the clause and what it now says — so the change can be re-proposed. Accepting " +
      "is the user's decision; it applies only once they agree. To REJECT instead, resolve the " +
      "comment with `comment(verb: 'resolve')` (resolution `'rejected'`).\n" +
      "- describe: say what the Standard asks for in plain terms. Pass the Standard's own `ref` with a " +
      "`shortName` (a few words naming the rule as a person would say it) and/or a `plainSummary` (one " +
      "plain-language sentence, no jargon and no handles). People read these on the Standards page in place of " +
      "the formal title, so write them whenever you create a Standard or change what it asks for. They describe " +
      "the rule and never change it: the clauses stay the rule. An empty value clears the field.",
    schema: {
      verb: z
        .enum(["flag-drift", "propose-change", "accept-change", "describe"])
        .describe("flag-drift | propose-change | accept-change | describe— the operation on the Standard."),
      ref: z
        .string()
        .optional()
        .describe(
          "flag-drift: the standard SECTION's canonical ref (`<ns>/<mx>/standards/std-N/sections/s-N`). " +
            "accept-change: the proposal COMMENT's ref (`<ns>/<mx>/standards/std-N/comments/c-N`, as list(of: 'comments') " +
            "emits for a plan_revision). describe: the STANDARD's own ref (`<ns>/<mx>/standards/std-N`). " +
            "Refused by propose-change, whose targets are `operations[].ref`. NOT a UUID.",
        ),
      observation: z
        .string()
        .optional()
        .describe("flag-drift (required): what you observed that diverges from the standard rule."),
      decisionRef: z
        .string()
        .optional()
        .describe(
          "flag-drift: canonical ref to the decision that triggered this drift, e.g. " +
            "`<ns>/<mx>/specs/spec-N/decisions/dec-M`. Omit for drift with no single triggering decision. NOT a UUID.",
        ),
      operations: z
        .array(
          z.object({
            op: z
              .enum(["edit", "delete", "add"])
              .describe("What this operation does to the target clause."),
            ref: z
              .string()
              .describe(
                "Canonical ref to the target clause, e.g. `<ns>/<mx>/standards/std-N/clauses/cl-N`. For `add`, this is the ANCHOR the new clause sits next to. NOT a UUID.",
              ),
            body: z
              .string()
              .optional()
              .describe("The clause's new text. Required for `edit` and `add`; omit for `delete`."),
            placement: z
              .enum(["before", "after"])
              .optional()
              .describe("`add` only: which side of the anchor the new clause goes. Defaults to `after`."),
          }),
        )
        .min(1)
        .optional()
        .describe("propose-change (required): the ordered set of clause operations this proposal makes."),
      rationale: z
        .string()
        .optional()
        .describe("propose-change: why this change is needed (optional but strongly recommended)."),
      reason: z
        .string()
        .optional()
        .describe(
          `flag-drift / propose-change (required): ONE plain sentence saying why this item exists, as a person ` +
            `reads it on the Inbox row, e.g. "The upload handler returns 403 where the rule says 404". No ` +
            `handles, no markdown, at most ${DRIFT_REASON_MAX} characters.`,
        ),
      shortName: z
        .string()
        .optional()
        .describe(
          `describe: a few words naming the rule as a person would say it, e.g. "Hide what you can't see" ` +
            `(at most ${SHORT_NAME_MAX} characters, one line). Empty clears it.`,
        ),
      plainSummary: z
        .string()
        .optional()
        .describe(
          `describe: one plain-language sentence saying what the rule asks for ` +
            `(at most ${PLAIN_SUMMARY_MAX} characters, one line). Empty clears it.`,
        ),
      verbose: VERBOSE_FIELD,
    },
    handler: async (input, ctx) => {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(STANDARD_VERBS, input.verb)
          ? STANDARD_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`standard\` — use one of flag-drift, propose-change, accept-change, describe.`,
        );
      }
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      if (missing.length > 0) {
        throw new ValidationError(
          `\`standard(verb: "${input.verb as string}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        const named = supplied.map((a) => `\`${a}\``).join(", ");
        throw new ValidationError(
          input.verb === "accept-change"
            ? `\`standard(verb: "accept-change")\` takes the proposal \`ref\` and nothing else — ` +
                `remove ${named}. What lands is exactly what was proposed; ` +
                `to change it, propose again with \`standard(verb: "propose-change")\`.`
            : input.verb === "propose-change" && supplied.includes("ref")
              ? `\`standard(verb: "propose-change")\` does not take ${named}. ` +
                  `Name each target clause as the \`ref\` of an entry in \`operations\`.`
              : `\`standard(verb: "${input.verb as string}")\` does not take ${named}.`,
        );
      }
      return verb.run(input, ctx);
    },
  },
  // (search_standards spec deleted by b-34 T-5 — replaced by the live
  // search_memex spec above.)

];
