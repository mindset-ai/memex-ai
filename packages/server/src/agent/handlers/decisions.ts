// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import {
  z,
} from "zod";
import {
  buildChildRef,
} from "../../mcp/refs.js";
import {
  createDecision,
  getDecision,
  listDecisions,
  resolveDecision,
  reopenDecision,
  deleteDecision,
  restoreDecision,
  updateDecisionFields,
  proposeDecision,
  approveDecision,
  rejectDecision,
  type DecisionOption,
  type UpdateDecisionFields,
} from "../../services/decisions.js";
import {
  listAcsForBriefWithVerification,
} from "../../services/acs.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  type SketchAc,
} from "../../mcp/ac-test-sketch.js";
import {
  resolveEmbeddingProvider,
} from "../../services/embedding-provider.js";
// spec-423 dec-5/dec-6 — the facet ballot is FORCED at create_decision; resolve_decision
// reuses that stored ballot (footer only) and never forces one. Vocab via
// facet-ballot.ts → facet-vocab.ts (NO-LLM); classifier engine never imported here.
import {
  requireBallotForMemex,
  validateBallotForMemex,
  decisionBallotTrueFacets,
} from "../../services/facet-ballot.js";
import { parseBallotArg, storeRouteAndReadout, routeAndReadout } from "../../services/facet-consume.js";
import { docUrl } from "../../formatting/formatters.js";
import { createdPageLink } from "./created-page-link.js";
import {
  formatState,
  fullDocState,
} from "./doc-state.js";
import {
  relatedIssuesForDecision,
} from "./related-issues.js";
import {
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
  contentOptionalsOf,
} from "./tool-contract.js";

type DecisionVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

/** spec-666 t-4 (ac-4): a Spec's decision has a page of its own
 *  (`specs/spec-N/decisions/dec-N`); a decision on any other doc type has none, so it
 *  gets no link. The URL read is post-commit [per std-53]: a failure drops the line. */
function decisionPageLink(
  ctx: ToolCtx,
  memexId: string,
  doc: { docType: string; handle: string },
  seq: number,
): Promise<string> {
  if (doc.docType !== "spec") return Promise.resolve("");
  return createdPageLink(ctx, memexId, (base) => `${docUrl(base, doc.docType, doc.handle)}/decisions/dec-${seq}`);
}

const createVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const title = input.title as string;
  // The shared schema lets `context` be null (update clears it with null); a create has
  // nothing to clear, so null means absent.
  const context = (input.context as string | null | undefined) ?? undefined;
  const status = input.status as "open" | "candidate" | undefined;
  // The shared status enum also carries update's targets; create only opens or proposes.
  if (status !== undefined && status !== "open" && status !== "candidate") {
    throw new ValidationError(
      `\`decision(verb: "create")\` takes status "open" or "candidate"; got ${JSON.stringify(status)}.`,
    );
  }
  const options = input.options as DecisionOption[] | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `\`decision(verb: "create")\` expects a doc-level ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  // FACET BALLOT — REQUIRED at creation where the Memex has a vocabulary, so the
  // governing standards surface now (validate BEFORE creating, so no orphan decision).
  const hasBallot = input.facetBallot !== undefined;
  const ballot = parseBallotArg(input.facetBallot);
  const vocab = await requireBallotForMemex(
    memexId,
    // spec-499 dec-2: hand over the argument NAMES this call actually arrived with
    // (never their values) so an absent ballot is diagnosed — a near-miss key gets
    // named, and a genuine drop is evidenced by the names that did make it.
    { provided: hasBallot, ballot, receivedArgNames: Object.keys(input) },
    {
      noun: "decision",
      channel: ctx.channel,
      // spec-565 ac-4 — DERIVED from the decision tool's own schema (below), never
      // hand-listed: a literal here goes stale the day the verb gains an optional,
      // and the refusal would then describe a contract that no longer exists.
      declaredOptionals: CREATE_DECISION_OPTIONALS,
    },
  );
  const queryText = `${title}\n${context ?? ""}`;

  if (status === "candidate") {
    const decision = await proposeDecision(memexId, doc.id, {
      title,
      context: context ?? null,
      options,
      source: "agent",
    });
    const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
    // Store the ballot + surface the governing standards at creation (dec-6 routing).
    const readout = hasBallot
      ? await storeRouteAndReadout({
          memexId,
          specDocId: doc.id,
          noun: "decision",
          rowId: decision.id,
          ownerRef: decRef,
          queryText,
          ballot,
          vocab,
          ctx: reqCtx(ctx),
          // spec-560 dec-3: declared, never defaulted (std-50).
          writeKind: "create",
        })
      : "";
    if (ctx.verbose) {
      const state = await fullDocState(memexId, doc.id);
      const url = await ctx.workspaceUrl(memexId);
      return (await formatState(url, state, ctx)) + readout;
    }
    const optCount = Array.isArray(decision.options) ? decision.options.length : 0;
    const link = await decisionPageLink(ctx, memexId, doc, decision.seq);
    return `Candidate decision proposed: ref: ${decRef} "${decision.title}" (${optCount} options).${link}` + readout;
  }

  const decision = await createDecision(memexId, doc.id, title, context, "human", reqCtx(ctx));
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
  // Store the ballot + surface the governing standards at creation (dec-6 routing),
  // so the decision is formed with the implicated standards already in view.
  const readout = hasBallot
    ? await storeRouteAndReadout({
        memexId,
        specDocId: doc.id,
        noun: "decision",
        rowId: decision.id,
        ownerRef: decRef,
        queryText,
        ballot,
        vocab,
        ctx: reqCtx(ctx),
        // spec-560 dec-3: declared, never defaulted (std-50).
        writeKind: "create",
        // spec-656 dec-2: shown in full here, and claimed, so resolve says it once.
        ration: { cadenceKey: ctx.cadenceKey, subject: decRef },
      })
    : "";
  if (ctx.verbose) {
    const state = await fullDocState(memexId, doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return (await formatState(url, state, ctx)) + readout;
  }
  // spec-112 (ac-4 / ac-15): at decision creation, auto-surface related
  // Issues whose semantic overlap with the decision (title + context)
  // clears the relevance threshold. Same searchMemex(kind:'issue')
  // machinery as the resolve verb; informational only, never blocks. Below
  // threshold this appends nothing.
  // spec-219 Phase 2 (sole-author): hand the data to composeGuidanceEnvelope;
  // it authors the related-issues nudge. No guidance crafted here.
  // spec-560 dec-2: DEFERRED. This is an EXTERNAL embedding call on the
  // post-commit path — the decision row already exists — so run it behind the
  // seat's afterCommit rather than letting an upstream 503 report the creation
  // as failed.
  if (ctx.footerSlot) {
    ctx.footerSlot.compute = async () => ({
      kind: "decision_created",
      issueHits: await relatedIssuesForDecision(
        memexId,
        `${decision.title}\n\n${context ?? ""}`,
        resolveEmbeddingProvider(),
      ),
    });
  }
  const link = await decisionPageLink(ctx, memexId, doc, decision.seq);
  return `Decision created: ref: ${decRef} "${decision.title}"${link}` + readout;
};

const updateVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const target = input.status as
    | "open"
    | "resolved"
    | "candidate"
    | "rejected"
    | undefined;
  const fields: UpdateDecisionFields = {};
  if (typeof input.title === "string") fields.title = input.title;
  if (input.context !== undefined) fields.context = input.context as string | null;
  if (typeof input.resolution === "string") fields.resolution = input.resolution;
  if (typeof input.chosenOptionIndex === "number") {
    fields.chosenOptionIndex = input.chosenOptionIndex;
  }
  const hasEditFields = Object.keys(fields).length > 0;
  // spec-445 dec-1 — a facet re-cast is an edit-in-place operation, orthogonal to the
  // content fields but subject to the same "not with a status transition" rule.
  const hasFacetEdit = input.facetBallot !== undefined;

  if (target && (hasEditFields || hasFacetEdit)) {
    throw new ValidationError(
      "`decision(verb: \"update\")` cannot combine a status transition with field/facet edits in one call; pick one mode.",
    );
  }
  if (!target && !hasEditFields && !hasFacetEdit) {
    throw new ValidationError(
      "`decision(verb: \"update\")` requires either status (open/resolved/candidate/rejected to transition) or one of: title, context, resolution, chosenOptionIndex, facetBallot.",
    );
  }

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `\`decision(verb: "update")\` expects a decision ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const current = entity.row.status;

  let updated;
  // spec-560 dec-5 — VALIDATE BEFORE THE WRITE. This validation used to run after
  // `updateDecisionFields` / `reopenDecision` / `restoreDecision` had committed, so
  // an invalid ballot failed the call over an edit that had landed. It is hoisted,
  // not guarded: wrapping it would let an invalid ballot through, inverting
  // spec-499's contract. Same defect and same fix as update_task and edit_clause.
  const editBallot = hasFacetEdit ? parseBallotArg(input.facetBallot) : undefined;
  const editVocab =
    editBallot !== undefined
      // spec-565 dec-1: a ballot is always PRESENT here (the branch is guarded on
      // it), so this site can never reach the absent-ballot diagnosis and has no
      // use for `declaredOptionals`. It validates, nothing more.
      ? await validateBallotForMemex(memexId, editBallot)
      : undefined;

  let mode: "reopened" | "restored" | "updated";
  if (target) {
    // Status-transition mode. Reopen (resolved → open) and restore
    // (deleted → any of the four live statuses) are the two supported
    // transitions. Anything else is a usage error — the caller should
    // be using `resolve_decision`, `approve_candidate`,
    // `reject_candidate`, or `delete_decision` instead.
    if (current === "resolved" && target === "open") {
      updated = await reopenDecision(memexId, entity.row.id, reqCtx(ctx));
      mode = "reopened";
    } else if (current === "deleted") {
      updated = await restoreDecision(memexId, entity.row.id, target);
      mode = "restored";
    } else {
      throw new ValidationError(
        `\`decision(verb: "update")\` cannot transition a ${current} decision to ${target}. ` +
          `Use the resolve / approve / reject / delete verbs for first-time transitions.`,
      );
    }
  } else {
    // Edit-in-place mode (content fields and/or a facet re-cast, spec-445). A
    // facet-only edit changes no content field, so read the row back for the response.
    updated = hasEditFields
      ? await updateDecisionFields(memexId, entity.row.id, fields)
      : await getDecision(memexId, entity.row.id, doc.id);
    mode = "updated";
  }

  // spec-445 dec-1 — edit the decision's facet classification: a COMPLETE verdict
  // REPLACES the stored ballot (decision_facet_ballots upserts one per decision) and
  // re-surfaces the governing standards — the same validate+store+route path
  // create_decision / resolve_decision take. A vocab-less Memex is a no-op.
  let facetEditReadout = "";
  if (hasFacetEdit) {
    const ballot = editBallot!;
    const vocab = editVocab ?? [];
    if (vocab.length > 0) {
      const routeRef = buildChildRef(slugs, doc, { type: "decisions", seq: updated.seq });
      facetEditReadout = await storeRouteAndReadout({
        memexId,
        specDocId: updated.docId,
        noun: "decision",
        rowId: entity.row.id,
        ownerRef: routeRef,
        queryText: `${updated.title}\n${updated.resolution ?? ""}`,
        ballot,
        vocab,
        ctx: reqCtx(ctx),
        // spec-560 dec-3: declared, never defaulted (std-50).
        writeKind: "recast",
      });
    }
  }

  if (ctx.verbose) {
    const state = await fullDocState(memexId, updated.docId);
    const url = await ctx.workspaceUrl(memexId);
    return (await formatState(url, state)) + facetEditReadout;
  }
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: updated.seq });
  // Response shape mirrors what callers parse (`^Decision <verb>: ref: ...`).
  // The status tag at the end is the b-65 contract for edit-in-place output;
  // restore mode appends the new status too so a caller can tell what state
  // the decision ended up in.
  if (mode === "reopened") {
    return `Decision reopened: ref: ${decRef} "${updated.title}"`;
  }
  if (mode === "restored") {
    return `Decision restored: ref: ${decRef} "${updated.title}" [${updated.status}]`;
  }
  return `Decision updated: ref: ${decRef} "${updated.title}" [${updated.status}]${facetEditReadout}`;
};

// Soft-delete (→ status=deleted), reversible via update — so NOT destructive in the
// irreversible sense (cf. task_delete / ac_delete, which are hard deletes).
const deleteVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `\`decision(verb: "delete")\` expects a decision ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const decision = await deleteDecision(memexId, entity.row.id);
  if (ctx.verbose) {
    const state = await fullDocState(memexId, decision.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
  return `Decision deleted: ref: ${decRef} "${decision.title}". Restore with decision({verb: 'update', ref, status: '${decision.previousStatus ?? "open"}'}).`;
};

const resolveVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolution = input.resolution as string;
  const chosenOptionIndex = input.chosenOptionIndex as number | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `\`decision(verb: "resolve")\` expects a decision ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  // FACET BALLOT at resolution — the ballot is declared ONCE at create_decision (a
  // hard requirement), so resolution NEVER forces one: it REUSES the stored creation
  // ballot to re-surface the governing standards, landing the resolution pointed at
  // them (footer-only, spec-423 dec-5/dec-6). A fresh ballot here is an OPTIONAL
  // refinement that overrides the stored one (still validated for completeness). A
  // legacy/candidate decision with no stored ballot simply routes nothing — no fail.
  const hasBallot = input.facetBallot !== undefined;
  const ballot = parseBallotArg(input.facetBallot);
  const storedFacets = hasBallot ? [] : await decisionBallotTrueFacets(entity.row.id);
  let vocab: Awaited<ReturnType<typeof validateBallotForMemex>> = [];
  if (hasBallot) {
    // Only a PROVIDED ballot is validated (completeness + known keys); its absence
    // is never an error at resolution — so, per spec-565 dec-1, this is the
    // validate-only entry point, not the create-verb guard.
    vocab = await validateBallotForMemex(memexId, ballot);
  }
  const decision = await resolveDecision(memexId, entity.row.id, resolution, chosenOptionIndex, reqCtx(ctx));
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
  const decQueryText = `${decision.title}\n${decision.resolution ?? resolution ?? ""}`;
  // A fresh ballot is stored + routed; otherwise re-surface the standards from the
  // stored creation ballot; an empty-vocab decision routes nothing.
  const readout = hasBallot
    ? await storeRouteAndReadout({
        memexId,
        specDocId: decision.docId,
        noun: "decision",
        rowId: entity.row.id,
        ownerRef: decRef,
        queryText: decQueryText,
        ballot,
        vocab,
        ctx: reqCtx(ctx),
        // spec-560 dec-3: declared, never defaulted (std-50).
        writeKind: "recast",
      })
    : storedFacets.length > 0
      ? await routeAndReadout({
          memexId,
          ownerRef: decRef,
          noun: "decision",
          queryText: decQueryText,
          facetKeys: storedFacets,
          occasion: "created",
          // spec-656 dec-2: once per decision per session — the full readout went out
          // with the create (or an earlier resolve) in this session, so one line now.
          ration: { cadenceKey: ctx.cadenceKey, subject: decRef },
        })
      : "";
  if (ctx.verbose) {
    const state = await fullDocState(memexId, decision.docId);
    const url = await ctx.workspaceUrl(memexId);
    return (await formatState(url, state, ctx)) + readout;
  }
  // Per dec-1 of doc-20: if this was the last open decision on a Spec
  // in 'specify', surface the unblocked phase move so the agent doesn't have
  // to call assess_spec to discover it.
  let hint = "";
  if (doc.docType === "spec" && doc.status === "specify") {
    const remaining = await listDecisions(memexId, decision.docId);
    const stillOpen = remaining.filter((d) => d.status === "open");
    if (stillOpen.length === 0) {
      hint = " This was the last open decision; Spec can move to build.";
    }
  }
  // JIT nudge: a resolved decision is a commitment without a verification
  // path until its implementation AC(s) exist. Surface the ac(verb: "create")
  // syntax at exactly the moment the decision flips so the next move is
  // obvious. The full rationale lives in the `decisions-need-acs`
  // guidance topic — cited here so a confused agent can read once and
  // keep the discipline going. Build-readiness will refuse specify→build
  // if any resolved decision is missing its implementation AC(s).
  // spec-121 mechanism 2 — if this decision ALREADY has linked
  // implementation ACs, sketch the test shape for each (with a paste-ready
  // tagAc) so the agent writes the verification while the decision is warm.
  // Reuses the same ac_parent_links traversal decisionAcCoverage walks
  // (dec-6); a decision with zero linked implementation ACs yields no block
  // (ac-19) and we fall back to the generic author-your-ACs nudge.
  // Gather the DATA for the post-resolve guidance (linked implementation
  // ACs → test-shape sketch; semantically-related Issues). These are reads,
  // not prose. spec-219 Phase 2: we hand the data to composeGuidanceEnvelope
  // and it authors the impl-AC push + related-issues nudge. No guidance is
  // crafted in this handler.
  // spec-560 dec-2: DEFERRED, and the two reads are now guarded the SAME way.
  // They used not to be: the AC traversal had a bare try/catch degrading to []
  // while the embedding call six lines below had nothing — same handler, same
  // phase of the same call, opposite treatment. That inconsistency is the
  // clearest evidence in this Spec that the rule was applied ad hoc, and
  // resolve_decision is the site where getting it wrong costs most: the
  // resolution is already committed, so a thrown error invites a retry that
  // OVERWRITES a fork the agent cannot see it already settled.
  if (ctx.footerSlot) {
    ctx.footerSlot.compute = async () => {
      const acRows = await listAcsForBriefWithVerification(memexId, decision.docId);
      const linkedAcs: SketchAc[] = acRows
        .filter(
          (r) =>
            r.ac.kind === "implementation" &&
            r.parents.some((p) => p.kind === "decision" && p.id === entity.row.id),
        )
        .map((r) => ({
          seq: r.ac.seq,
          statement: r.ac.statement,
          canonicalRef: r.canonicalRef,
        }));
      // spec-112 (ac-4 / ac-15): auto-surface related Issues whose semantic
      // overlap with the decision clears the relevance threshold. Reuses the
      // same searchMemex(kind:'issue') machinery; informational only, never
      // blocks. Below threshold composeGuidanceEnvelope appends nothing.
      const issueHits = await relatedIssuesForDecision(
        memexId,
        `${decision.title}\n\n${decision.resolution ?? ""}`,
        resolveEmbeddingProvider(),
      );
      return { kind: "decision_resolved", decRef, linkedAcs, issueHits, phase: doc.status };
    };
  }
  return `Decision resolved: ref: ${decRef} "${decision.title}" — ${decision.resolution}.${hint}${readout}`;
};

const approveVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `\`decision(verb: "approve")\` expects a decision ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const decision = await approveDecision(memexId, entity.row.id, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, decision.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
  return `Candidate approved: ref: ${decRef} "${decision.title}" → status=open`;
};

const rejectVerb: DecisionVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const reason = input.reason as string;

  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "decision") {
    throw new ValidationError(
      `\`decision(verb: "reject")\` expects a decision ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const decision = await rejectDecision(memexId, entity.row.id, reason, reqCtx(ctx));
  if (ctx.verbose) {
    const state = await fullDocState(memexId, decision.docId);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const decRef = buildChildRef(slugs, doc, { type: "decisions", seq: decision.seq });
  return `Candidate rejected: ref: ${decRef} "${decision.title}".`;
};

// spec-511 t-13: what each verb cannot do without, and what it refuses rather than
// ignores, checked before any lookup or write. One schema serves all six verbs, so it
// cannot tell which verb an argument belongs to: an argument another verb owns would
// otherwise reach a verb that drops it in silence. `options` is create-only because a decision's options
// are immutable once written; `reason` is reject's.
const DECISION_VERBS: Readonly<
  Record<string, { run: DecisionVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  create: { run: createVerb, needs: ["ref", "title"], forbids: ["resolution", "chosenOptionIndex", "reason"] },
  update: { run: updateVerb, needs: ["ref"], forbids: ["options", "reason"] },
  delete: { run: deleteVerb, needs: ["ref"], forbids: ["title", "context", "status", "options", "resolution", "chosenOptionIndex", "reason", "facetBallot"] },
  resolve: { run: resolveVerb, needs: ["ref"], forbids: ["title", "context", "status", "options", "reason"] },
  approve: { run: approveVerb, needs: ["ref"], forbids: ["title", "context", "status", "options", "resolution", "chosenOptionIndex", "reason", "facetBallot"] },
  reject: { run: rejectVerb, needs: ["ref", "reason"], forbids: ["title", "context", "status", "options", "resolution", "chosenOptionIndex", "facetBallot"] },
};

export const decisionsTools: ToolSpec[] = [
  {
    // spec-511 t-13: folded from create_decision, update_decision, delete_decision,
    // resolve_decision, approve_candidate and reject_candidate (retired aliases). Every
    // verb is soft (delete is a status that update restores), so they share one tool
    // with no destructiveHint [per std-54].
    name: "decision",
    annotations: { title: "Decision", readOnlyHint: false, destructiveHint: false },
    description:
      "A decision on a document, by verb.\n" +
      "  - **create** (doc ref, title): a new decision. Pass `status: 'candidate'` (with `options`) to record an agent-extracted candidate awaiting human review. Default `status: 'open'` is for human-authored decisions that immediately block tasks. **Decision in disguise**: when the user's message lays out multiple options + trade-offs + a pending choice, status='candidate' records it for a reviewer to approve explicitly.\n" +
      "  - **update** (decision ref): one mode per call. Edit-in-place (no `status`): title, context, resolution, chosenOptionIndex and/or facetBallot; status unchanged, so wording on a resolved decision can tighten without forcing the Spec back to specify. Reopen (`status: 'open'` on a resolved decision): reconsider the choice; the prior resolution is stashed as 'Proposed: …'. Restore (`status` open/resolved/candidate/rejected on a deleted decision): undo a soft delete; the captured previous status drives the Deleted tab's default target (b-97).\n" +
      "  - **resolve** (decision ref): record the choice and why. May unblock tasks waiting on it; resolving the last open decision on a Spec in 'specify' unblocks the move to 'build'. With structured options, `chosenOptionIndex` marks the one selected and `resolution` then defaults to its label. Re-resolving updates the choice in place.\n" +
      "  - **approve** (candidate ref): candidate → open. Refused unless the decision is a candidate.\n" +
      "  - **reject** (candidate ref, reason): candidate → rejected, the reason preserved as the resolution. For an extracted candidate that is not a load-bearing decision (single-path action, factual question, procedural meta-decision).\n" +
      "  - **delete** (decision ref): soft delete → status `deleted`, hidden from `get_doc`, the default listings and the UI's Open/Resolved/Candidate tabs, still queryable via `?include=deleted`. No hard delete; update restores it. For a decision created in error (b-97).",
    schema: {
      verb: z
        .enum(["create", "update", "delete", "resolve", "approve", "reject"])
        .describe("create | update | delete | resolve | approve | reject."),
      ref: z
        .string()
        .describe(
          "create: canonical ref to the parent document, e.g. `mindset/main/specs/spec-N`. Every other verb: canonical ref to the decision, e.g. `mindset/main/specs/spec-N/decisions/dec-N`.",
        ),
      title: z.string().optional().describe("create (required): the question or choice to be made. update: a new title."),
      context: z
        .string()
        .nullable()
        .optional()
        .describe("Options, trade-offs, and background. update: null clears it."),
      status: z
        .enum(["open", "resolved", "candidate", "rejected"])
        .optional()
        .describe(
          "create: 'open' (default, human-authored) or 'candidate' (agent-extracted, awaits approve / reject). update: omit to edit in place; from a resolved decision only 'open' (reopen); from a deleted decision any of the four restores it. First-time transitions use the resolve / approve / reject / delete verbs.",
        ),
      options: z
        .array(
          z.object({
            label: z.string(),
            trade_offs: z.string().describe("Trade-offs / consequences of this option"),
          }),
        )
        .optional()
        .describe("create only: structured options. Strongly recommended for status='candidate'. Immutable once written."),
      resolution: z
        .string()
        .optional()
        .describe(
          "resolve: what was decided and why; optional when chosenOptionIndex is supplied (defaults to the chosen option's label), required otherwise. update: new resolution prose, which may not be empty on a resolved decision (reopen first to drop it).",
        ),
      chosenOptionIndex: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("resolve / update: zero-based index of the chosen option (only valid if the decision has structured options)."),
      reason: z.string().optional().describe("reject (required): why this candidate is being rejected."),
      // spec-423 dec-5/dec-6 — the ballot is FORCED at create, so the governing standards
      // surface while the decision is being formed; resolve REUSES the stored ballot (an
      // optional refinement overrides it); spec-445 dec-1 — update re-casts it in place.
      facetBallot: z
        .object({
          verdict: z.record(z.string(), z.boolean()).describe("Complete map: facet slug → true/false."),
          none: z.boolean().describe("true = this work governs no facet (every verdict false)."),
        })
        .optional()
        .describe(
          "create: REQUIRED where this Memex has a facet vocabulary — the call FAILS without a complete ballot; the facets this decision's subject touches surface the governing standards at creation. resolve: OPTIONAL — the stored creation ballot is reused; pass one only to override it. update: OPTIONAL edit-in-place — REPLACES the stored ballot and re-surfaces the governing standards; cannot combine with a status transition. First call the `facets` tool (verb:'list') to read the vocabulary. Two shapes pass: `{none: true, verdict: {}}` on its own, for honest no-facet work; or, once any facet is marked true, a true/false verdict on every facet in the vocabulary. A list of only the true facets is refused.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      // The schema refuses an unknown verb first on both surfaces (issue-5); this is the second line.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(DECISION_VERBS, input.verb)
          ? DECISION_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`decision\` — use "create", "update", "delete", "resolve", "approve" or "reject".`,
        );
      }
      const name = input.verb as string;
      const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
      if (missing.length > 0) {
        throw new ValidationError(
          `\`decision(verb: "${name}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        throw new ValidationError(
          `\`decision(verb: "${name}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")}.`,
        );
      }
      return verb.run(input, ctx);
    },
  },

  // ── Acceptance Criteria (feat-ac-spike V0.0.1) ─────────────
  // An AC is a forward-facing testable assertion. Two flavours: 'scope' (manager-
  // authored, plain-English) and 'implementation' (agent-spawned from resolved
  // Decisions). See docs/ac-primitive-hypothesis.md for the full thesis.
];

/**
 * spec-565 ac-4 — decision(verb: "create")'s CONTENT-bearing optionals, derived from the
 * schema the tool actually publishes rather than hand-listed beside it. Add an optional
 * to the schema above and the ballot refusal names it automatically; a literal would
 * have gone stale silently and left the message describing a contract that no longer
 * exists. spec-511 t-13: the schema is shared by all six verbs now, so what `create`
 * requires (`needs`) or refuses (`forbids`) is subtracted — both are declared data.
 *
 * Declared after `decisionsTools` on purpose: it reads that array's live schema object.
 * Initialised at module load, consumed inside the handler at call time, so the
 * ordering is sound. `contentOptionalsOf` owns the `verbose` exclusion (tool-contract).
 */
const CREATE_DECISION_OPTIONALS: readonly string[] = contentOptionalsOf(
  decisionsTools.find((s) => s.name === "decision")!.schema,
).filter(
  (arg) => !DECISION_VERBS.create.needs.includes(arg) && !DECISION_VERBS.create.forbids.includes(arg),
);
