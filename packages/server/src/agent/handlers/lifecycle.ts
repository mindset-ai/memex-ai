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
  DOC_STATUSES,
  getDoc,
  groundSpec,
  setSensitive,
  clearSensitive,
} from "../../services/documents.js";
import {
  supersedeSpec,
  SUPERSESSION_NOTE_MAX_LENGTH,
} from "../../services/supersession.js";
import { overrideDoneGate } from "../../services/done-gate.js";
import {
  pauseSpec,
  proceedPausedSpec,
  unpauseSpec,
  PAUSE_REASON_MAX_LENGTH,
} from "../../services/spec-pause.js";
import { updateDocVerb } from "./docs.js";
import { placeVerb } from "./spec-place.js";
import { assignVerb, unassignVerb } from "./spec-assignment.js";
import { claimVerb, unclaimVerb } from "./checkout.js";
import { attachVerb, detachVerb } from "./assets.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  searchMemex,
  formatSearchResults,
  type MemexSearchKind,
} from "../../services/memex-search.js";
import {
  resolveEmbeddingProvider,
} from "../../services/embedding-provider.js";
import {
  assessPhaseTransition,
  formatPhaseAssessment,
  isPhaseTarget,
} from "../../services/phase-assessment.js";
import {
  timeAgo,
  capitalizeDisplayName,
  PAUSE_CONFIRMATION_PROSE,
  DRAFT_CONFIRMATION_PROSE,
} from "@memex/shared";
import { markSpecDraft, markSpecReady } from "../../services/spec-draft.js";
import {
  assessNarrativeFreshness,
  markNarrativeConsolidated,
} from "../../services/narrative.js";
import {
  assessCommentsStatus,
} from "../../services/comment-assessment.js";
import {
  formatState,
  fullDocState,
} from "./doc-state.js";
import {
  MEMEX_DESC,
  VERBOSE_FIELD,
  isDocLikeKind,
  reqCtx,
  resolveRefArg,
  type ToolCtx,
  type ToolSpec,
} from "./tool-contract.js";

// ── Moved here from shared.ts by spec-546 t-2: this file is the symbol's only
// consumer, so it lives with its consumer and is private [per std-51].
async function loadSpec(memexId: string, missionId: string) {
  const doc = await getDoc(memexId, missionId);
  if (doc.docType !== "spec") {
    throw new ValidationError(
      `Document ${doc.handle} is a ${doc.docType}, not a Spec.`,
    );
  }
  return doc;
}


type SpecVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

const supersedeVerb: SpecVerb = async (input, ctx) => {
  const supersededByRef = input.supersededBy as string | null;
  const note = (input.note as string | undefined) ?? null;

  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `spec(verb: "supersede") expects a doc-level ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, slugs } = resolved;

  // Resolving the successor through the SAME ctx is what enforces the
  // same-Memex + caller-is-a-member half of spec-521 ac-15 per surface: each
  // surface's resolver applies its own tenancy/membership check, and an archived
  // successor is refused by the dec-1 guard before we even get here. The service
  // asserts the same-Memex invariant again in code (std-36: RLS is ENABLE not
  // FORCE, so the policy is not what stands between these rows).
  let successorDocId: string | null = null;
  if (supersededByRef !== null) {
    const successor = await resolveRefArg(ctx, supersededByRef, "supersededBy");
    if (!isDocLikeKind(successor.entity.kind)) {
      throw new ValidationError(
        `supersededBy expects a doc-level ref; got ${successor.entity.kind}.`,
      );
    }
    successorDocId = successor.doc.id;
  }

  const updated = await supersedeSpec(memexId, resolved.doc.id, successorDocId, note, reqCtx(ctx));

  if (ctx.verbose) {
    const state = await fullDocState(memexId, resolved.doc.id);
    const url = await ctx.workspaceUrl(memexId);
    return await formatState(url, state, ctx);
  }
  const freshRef = buildDocRef(slugs, updated);
  if (successorDocId === null) {
    return `Spec ref: ${freshRef} is no longer marked superseded.`;
  }
  const successorDoc = await getDoc(memexId, successorDocId);
  return `Spec ref: ${freshRef} is now superseded by ${successorDoc.handle}. Every read of it leads with that pointer; ${successorDoc.handle} carries the mirror.`;
};

const overrideVerb: SpecVerb = async (input, ctx) => {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `spec(verb: "override") expects a doc-level (Spec) ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const result = await overrideDoneGate(memexId, doc.id, input.reason as string, reqCtx(ctx));
  const specRef = `${slugs.namespace}/${slugs.memex}/specs/${doc.handle}`;
  const n = result.overriddenCount;
  return (
    `Overrode ref: ${specRef} — the done-gate is clear over ${n} unaccepted supersession proposal${n === 1 ? "" : "s"}. ` +
    `Your name, the time and your reason are on the record, and the override count now renders beside this Spec's coverage. ` +
    `A proposal filed after this one re-arms the gate.` +
    (result.stillBlocking.length
      ? ` Proposals this Spec filed on other Specs stay open there and still block them until someone decides them: ${result.stillBlocking.join(", ")}.`
      : "")
  );
};

// ── spec-589 t-3: pause / unpause / proceed (dec-1, dec-4) ──
// Thin over t-1's services, which hold every rule (reason 1–280 characters, the
// re-pause, the unpause no-op, proceed refused with nothing to override, an archived
// Spec, a milestone or other non-Spec refused). The verb resolves the ref, calls the
// service with the caller's channel [std-32], and answers tersely. None of the three is
// checkout-gated (absent from GATED_SPEC_OPERATIONS): anyone in the Memex may pause or
// unpause, even while a colleague holds the Spec (c-8).

type PauseService = typeof pauseSpec;

/** Resolve `ref` to a doc-level ref and run one pause act against it. */
async function runPauseAct(
  verbName: "pause" | "unpause" | "proceed",
  service: PauseService,
  input: Record<string, unknown>,
  ctx: ToolCtx,
) {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `spec(verb: "${verbName}") expects a doc-level (Spec) ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const wasPaused = doc.pausedAt != null;
  const { doc: after, event } = await service(memexId, doc.id, input.reason as string, reqCtx(ctx));
  return { memexId, docId: after.id, ref: buildDocRef(slugs, after), wasPaused, event };
}

/** The verbose shape every spec verb returns: the Spec's full state. */
async function verboseState(memexId: string, docId: string, ctx: ToolCtx): Promise<string> {
  const state = await fullDocState(memexId, docId);
  const url = await ctx.workspaceUrl(memexId);
  return formatState(url, state, ctx);
}

// The confirmation text lives in the Scaffold (PAUSE_CONFIRMATION_PROSE) [per std-15];
// these only pick the outcome and fill in the ref.
const pauseVerb: SpecVerb = async (input, ctx) => {
  const r = await runPauseAct("pause", pauseSpec, input, ctx);
  if (ctx.verbose) return verboseState(r.memexId, r.docId, ctx);
  return r.wasPaused ? PAUSE_CONFIRMATION_PROSE.alreadyPaused(r.ref) : PAUSE_CONFIRMATION_PROSE.paused(r.ref);
};

const unpauseVerb: SpecVerb = async (input, ctx) => {
  const r = await runPauseAct("unpause", unpauseSpec, input, ctx);
  if (ctx.verbose) return verboseState(r.memexId, r.docId, ctx);
  // event null = the documented no-op: the Spec was not paused, nothing was written.
  return r.event ? PAUSE_CONFIRMATION_PROSE.unpaused(r.ref) : PAUSE_CONFIRMATION_PROSE.notPaused(r.ref);
};

const proceedVerb: SpecVerb = async (input, ctx) => {
  const r = await runPauseAct("proceed", proceedPausedSpec, input, ctx);
  if (ctx.verbose) return verboseState(r.memexId, r.docId, ctx);
  return PAUSE_CONFIRMATION_PROSE.proceeding(r.ref);
};

// ── spec-664 t-2: draft / ready (dec-1, dec-3) ──
// Thin over services/spec-draft.ts, which holds every rule (Specs only, the no-op when
// the Spec already is what the call asks for, an archived Spec refused for draft). The
// verb resolves the ref, calls the service with the caller's channel [std-32], and
// answers tersely. Neither is checkout-gated: a label is not work on the Spec, and
// anyone in the Memex may set it (dec-3: it gates nothing).
async function runDraftAct(verbName: "draft" | "ready", input: Record<string, unknown>, ctx: ToolCtx) {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `spec(verb: "${verbName}") expects a doc-level (Spec) ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;
  const act = verbName === "draft" ? markSpecDraft : markSpecReady;
  const { doc: after, changed } = await act(memexId, doc.id, reqCtx(ctx));
  return { memexId, docId: after.id, ref: buildDocRef(slugs, after), changed };
}

// The confirmation text lives in the Scaffold (DRAFT_CONFIRMATION_PROSE) [per std-15].
const draftVerb: SpecVerb = async (input, ctx) => {
  const r = await runDraftAct("draft", input, ctx);
  if (ctx.verbose) return verboseState(r.memexId, r.docId, ctx);
  return r.changed ? DRAFT_CONFIRMATION_PROSE.drafted(r.ref) : DRAFT_CONFIRMATION_PROSE.alreadyDraft(r.ref);
};

const readyVerb: SpecVerb = async (input, ctx) => {
  const r = await runDraftAct("ready", input, ctx);
  if (ctx.verbose) return verboseState(r.memexId, r.docId, ctx);
  return r.changed ? DRAFT_CONFIRMATION_PROSE.readied(r.ref) : DRAFT_CONFIRMATION_PROSE.alreadyReady(r.ref);
};

// What each verb cannot do without, and what it refuses rather than ignores,
// checked before any lookup or write. supersede_spec required `supersededBy`
// (null to clear); override_done_gate required `reason`; update_doc required only
// `ref` and checks its own "at least one change" rule. None ever took another's
// arguments, so they are refused here, not dropped. `reason` is shared: override
// requires it, update reads it when a move reopens a closed Spec.
const UPDATE_ONLY_ARGS = ["status", "from", "title", "tags", "removeTags"] as const;
// spec-455 t-5: place's own arguments. The other verbs refuse them; place refuses
// every argument it does not declare (spec-place.ts), not just these lists.
const PLACE_ONLY_ARGS = ["refs", "after", "before", "top"] as const;
// spec-589 t-3: what pause / unpause / proceed refuse — every argument but ref + reason.
const PAUSE_FORBIDS = ["supersededBy", "note", "user", ...UPDATE_ONLY_ARGS, ...PLACE_ONLY_ARGS, "purpose", "section", "url", "text", "contentType", "upload"] as const;
// spec-651: what assign / unassign refuse (every argument but ref + user), and what
// claim / unclaim refuse (that, plus user). `user` is theirs alone.
const ASSIGN_FORBIDS = ["supersededBy", "note", "reason", ...UPDATE_ONLY_ARGS, ...PLACE_ONLY_ARGS, "purpose", "section", "url", "text", "contentType", "upload"] as const;
const CLAIM_FORBIDS = [...ASSIGN_FORBIDS, "user"] as const;
// spec-664: draft / ready take only `ref` — the same set claim refuses.
const DRAFT_FORBIDS = CLAIM_FORBIDS;
// spec-660 (dec-1): attach's own arguments. Every other verb refuses them.
const ASSET_ONLY_ARGS = ["purpose", "section", "url", "text", "contentType", "upload"] as const;
// attach takes ref + title + the asset arguments; detach takes only ref.
const ATTACH_FORBIDS = ["status", "from", "tags", "removeTags", "supersededBy", "note", "reason", "user", ...PLACE_ONLY_ARGS] as const;
const DETACH_FORBIDS = [...ATTACH_FORBIDS, "title", ...ASSET_ONLY_ARGS] as const;

const SPEC_VERBS: Readonly<
  Record<string, { run: SpecVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  update: { run: updateDocVerb, needs: ["ref"], forbids: ["supersededBy", "note", "user", ...PLACE_ONLY_ARGS, ...ASSET_ONLY_ARGS] },
  supersede: {
    run: supersedeVerb,
    needs: ["ref", "supersededBy"],
    forbids: ["reason", "user", ...UPDATE_ONLY_ARGS, ...PLACE_ONLY_ARGS, ...ASSET_ONLY_ARGS],
  },
  override: {
    run: overrideVerb,
    needs: ["ref", "reason"],
    forbids: ["supersededBy", "note", "user", ...UPDATE_ONLY_ARGS, ...PLACE_ONLY_ARGS, ...ASSET_ONLY_ARGS],
  },
  // spec-455 t-5: a board placement, relative to another Spec (never a position).
  place: {
    run: placeVerb,
    needs: ["ref"],
    forbids: ["supersededBy", "note", "reason", ...UPDATE_ONLY_ARGS, ...ASSET_ONLY_ARGS],
  },
  // spec-589 t-3: each takes only `ref` and its required `reason`.
  pause: { run: pauseVerb, needs: ["ref", "reason"], forbids: PAUSE_FORBIDS },
  unpause: { run: unpauseVerb, needs: ["ref", "reason"], forbids: PAUSE_FORBIDS },
  proceed: { run: proceedVerb, needs: ["ref", "reason"], forbids: PAUSE_FORBIDS },
  // spec-664 t-2: the Draft label beside the phase. Each takes only `ref`.
  draft: { run: draftVerb, needs: ["ref"], forbids: DRAFT_FORBIDS },
  ready: { run: readyVerb, needs: ["ref"], forbids: DRAFT_FORBIDS },
  // spec-651: the `role` tool's assignment and checkout verbs, moved here unchanged
  // when per-Spec roles were removed. They are exempt from auto-assignment per verb
  // (the manifest's autoAssignExemptVerbs), so unassigning yourself sticks.
  assign: { run: assignVerb, needs: ["ref"], forbids: ASSIGN_FORBIDS },
  unassign: { run: unassignVerb, needs: ["ref", "user"], forbids: ASSIGN_FORBIDS },
  claim: { run: claimVerb, needs: ["ref"], forbids: CLAIM_FORBIDS },
  unclaim: { run: unclaimVerb, needs: ["ref"], forbids: CLAIM_FORBIDS },
  // spec-660 (dec-1): assets. attach adds one to the document `ref`, or restores the asset
  // `ref` names; detach soft-removes one. Neither is destructive (std-54 cl-3).
  attach: { run: attachVerb, needs: ["ref"], forbids: ATTACH_FORBIDS },
  detach: { run: detachVerb, needs: ["ref"], forbids: DETACH_FORBIDS },
};

export const lifecycleTools: ToolSpec[] = [
  {
    name: "assess_spec",
    annotations: { title: "Assess Spec", readOnlyHint: false, destructiveHint: false },
    description:
      "Run a deterministic Spec assessment. Replaces assess_phase_transition / assess_narrative_freshness / assess_comments_status / mark_narrative_consolidated.\n" +
      "Modes:\n" +
      "  - **phase**: readiness check before forward Spec transitions. Returns the rubric for `target` (specify/build/verify/done) plus a fact sheet (open decisions, incomplete tasks, ready-vs-blocked, drift, narrative coverage). It is the readiness check for a forward move with spec({verb:'update', status:<target>}).\n" +
      "  - **narrative**: freshness check — decisions / sections changed since the last consolidation. Use at specify→build before re-walking the narrative.\n" +
      "  - **comments**: open-comments survey (oldest-first, per-type breakdown). Useful at any phase transition.\n" +
      "  - **consolidate**: stamps `narrativeLastConsolidatedAt = now()`. Marks the narrative consolidated, once the narrative-freshness output has been reviewed with the user and the prose updated.\n" +
      "Spec-only.",
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      mode: z.enum(["phase", "narrative", "comments", "consolidate"]).describe("Which assessment to run: 'phase' (forward-transition rubric), 'narrative' (freshness check), 'comments' (open-comments survey), or 'consolidate' (stamp narrativeLastConsolidatedAt)."),
      target: z
        .enum(["specify", "build", "verify", "done"])
        .optional()
        .describe("Required for mode='phase'. The target phase being transitioned into."),
      codeGrounding: z
        .enum(["not_applicable", "verified", "not_verified"])
        .optional()
        .describe(
          "Agent's self-classification of code-grounding for this Spec's resolved decisions. " +
          "Pass it only for a Spec that is not grounded: 'not_applicable' when no resolved decision names code, 'not_verified' to move on without checking the source. A Spec checked against source is recorded with ground_spec instead, and needs no second assess_spec call. " +
          "Ignored unless target='build'.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const mode = input.mode as string;
      const target = input.target as string | undefined;
      const codeGrounding = input.codeGrounding as
        | "not_applicable"
        | "verified"
        | "not_verified"
        | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `assess_spec expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc } = resolved;
      const missionUuid = doc.id;
      await loadSpec(memexId, missionUuid);

      if (mode === "phase") {
        if (!target) throw new ValidationError("assess_spec(mode='phase') requires `target`.");
        if (!isPhaseTarget(target)) {
          throw new ValidationError(`Invalid target '${target}'. Must be specify/build/verify/done.`);
        }
        // spec-589 t-6 (dec-1): the caller, so a person who proceeded past the
        // pause is told so rather than asked again.
        const assessment = await assessPhaseTransition(
          memexId,
          missionUuid,
          target,
          codeGrounding,
          { userId: ctx.userId },
        );
        return formatPhaseAssessment(assessment);
      }
      if (mode === "narrative") {
        const result = await assessNarrativeFreshness(memexId, missionUuid);
        const lines: string[] = [result.factSheet];
        if (result.changedDecisions.length > 0) {
          lines.push("", "Changed decisions:");
          for (const d of result.changedDecisions) {
            lines.push(
              `- ${d.handle} "${d.title}" (status=${d.status}, last changed ${d.lastChangedAt.toISOString()})`,
            );
          }
        }
        if (result.changedSections.length > 0) {
          lines.push("", "Changed sections:");
          for (const s of result.changedSections) {
            lines.push(
              `- ${s.title ?? s.sectionType} [${s.sectionType}] — updated ${s.updatedAt.toISOString()}`,
            );
          }
        }
        // spec-569: without this block `changedAcs` is true of the object and
        // invisible on the surface. The fact-sheet line names every moved
        // criterion only when nothing else moved; in the mixed case — a
        // decision resolved AND a routine AC write — the agent was told
        // "1 criterion touched (0 changed meaning)" and never which one.
        if (result.changedAcs.length > 0) {
          lines.push("", "Changed criteria:");
          for (const a of result.changedAcs) {
            lines.push(
              `- ${a.handle} (status=${a.status}${a.meaningChanged ? ", MEANING CHANGED — prose describing it is false by construction" : ""}) — updated ${a.updatedAt.toISOString()}`,
            );
          }
        }
        return lines.join("\n");
      }
      if (mode === "comments") {
        const status = await assessCommentsStatus(memexId, missionUuid);
        const lines: string[] = [];
        lines.push(
          `Spec ${status.specHandle} "${status.specTitle}" — ${status.totalOpen} open comment${status.totalOpen === 1 ? "" : "s"}.`,
        );
        lines.push(
          `Breakdown: note=${status.byType.note}, question=${status.byType.question}, drift=${status.byType.drift}, plan_revision=${status.byType.plan_revision}${status.byType.other > 0 ? `, other=${status.byType.other}` : ""}.`,
        );
        if (status.comments.length > 0) {
          lines.push("", "Open comments (oldest first):");
          for (const c of status.comments) {
            const targetTitle = c.target.title ? ` "${c.target.title}"` : "";
            lines.push(
              `- [${c.type}] on ${c.target.kind} ${c.target.handle}${targetTitle} by ${capitalizeDisplayName(c.author)} (${timeAgo(c.createdAt)}): ${c.contentSnippet}`,
            );
          }
        }
        return lines.join("\n");
      }
      // mode === "consolidate"
      const result = await markNarrativeConsolidated(memexId, missionUuid);
      return `Narrative consolidated for Spec ${result.specHandle} at ${result.consolidatedAt.toISOString()}.`;
    },
  },
  {
    // spec-409 — mark a Spec code-grounded. The honest-presence checks (dec-3)
    // are the heart of this tool: it can only run over the coding-agent MCP
    // channel (channel='mcp' — the in-app agent and web cannot ground, ac-8) and
    // the caller must assert `codebase_present: true` on the call (ac-9). On pass
    // it sets grounded_in_code=true and stamps WHO/WHEN provenance via the
    // service (ac-2/ac-11). Self-attestation, made accountable by the stamped
    // actor (dec-2).
    name: "ground_spec",
    annotations: { title: "Ground Spec in code", readOnlyHint: false, destructiveHint: false },
    description:
      "Mark a Spec as **code-grounded**: you have verified its resolved decisions against the actual source in this session. " +
      "Made from a coding agent with the codebase open, typically in the latter part of `specify`, so decisions and ACs are settled against real code before `build`. " +
      "Requires `codebase_present: true` and only works over MCP (channel='mcp') — the web UI and in-app agent cannot ground. " +
      "Sets a persisted flag + provenance (who/when) that surface as a verification badge on the Spec.",
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      codebase_present: z
        .boolean()
        .describe(
          "Required to be true: it asserts the codebase was available in this session when you grounded the Spec. " +
          "The call is refused otherwise — the flag is only meaningful when the code was actually in hand.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const codebasePresent = input.codebase_present as boolean | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `ground_spec expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, slugs } = resolved;
      const doc = await loadSpec(memexId, resolved.doc.id);

      // dec-3 presence check (ac-8): channel='mcp' only. The MCP surface leaves
      // channel undefined (→ 'mcp' via reqCtx); the in-app agent sets
      // 'in_app_agent'; the web never reaches an MCP tool. Reject anything else.
      const channel = ctx.channel ?? "mcp";
      if (channel !== "mcp") {
        throw new ValidationError(
          "ground_spec can only be called over MCP with the codebase present — " +
          `grounding from the ${channel} surface is not allowed (dec-3). Run this from a coding agent that has the repo open.`,
        );
      }

      // dec-3 presence check (ac-9): the call must assert codebase_present.
      if (codebasePresent !== true) {
        throw new ValidationError(
          "ground_spec requires codebase_present: true — the code must be available in this session for grounding to mean anything (dec-3).",
        );
      }

      await groundSpec(memexId, doc.id, reqCtx(ctx));

      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      const fresh = await getDoc(memexId, doc.id);
      const freshRef = buildDocRef(slugs, fresh);
      const by = fresh.groundedByName ? ` by ${fresh.groundedByName}` : "";
      return `Spec ref: ${freshRef} marked code-grounded${by} at ${fresh.groundedAt?.toISOString() ?? "now"}.`;
    },
  },

  {
    // spec-535 (dec-1/dec-2/dec-6) — mark a Spec sensitive: delicate or complex,
    // so talk to someone before changing it.
    //
    // ONE tool with a boolean rather than a flag/unflag pair — the surface is
    // already large and the direction of travel is fewer verbs, not more.
    //
    // Unlike `ground_spec` above, this is NOT channel-restricted: grounding is
    // meaningful only with the repo in hand, whereas this flag's primary setter
    // is the web byline (dec-4), so every channel may set it.
    //
    // No `reason` argument, deliberately (ac-7, dec-1). This Memex is published
    // publicly read-only, and a free-text "why is this dangerous" field is a leak
    // surface by construction (std-31); a stale reason also misleads worse than a
    // bare flag under-informs. Whoever sets the flag IS the contact (dec-2), so
    // there is no person to pick either.
    //
    // Deliberately absent from GATED_SPEC_OPERATIONS — see the note at the exclusion
    // site in services/checkout-gate.ts for why (dec-6).
    name: "set_sensitive",
    annotations: { title: "Flag Spec as sensitive", readOnlyHint: false, destructiveHint: false },
    description:
      "Mark a Spec as **sensitive** — delicate or complex enough that someone should be contacted before it is changed — or clear that mark. " +
      "Advisory only: it blocks nothing, on any surface. A flagged Spec stays fully readable and writable; the flag exists so a reader (or an agent about to edit) sees the warning first. " +
      "Whoever sets it becomes the person to contact, so there is nobody to nominate, and there is no field for a reason. " +
      "Pass `sensitive: false` to clear it, which also clears who flagged it.",
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      sensitive: z
        .boolean()
        .describe(
          "true to flag the Spec as sensitive (you become the contact), false to clear the flag and its attribution.",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const wanted = input.sensitive as boolean;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `set_sensitive expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, slugs } = resolved;
      const doc = await loadSpec(memexId, resolved.doc.id);

      if (wanted) {
        await setSensitive(memexId, doc.id, reqCtx(ctx));
      } else {
        await clearSensitive(memexId, doc.id, reqCtx(ctx));
      }

      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      const fresh = await getDoc(memexId, doc.id);
      const freshRef = buildDocRef(slugs, fresh);
      if (!fresh.sensitive) {
        return `Spec ref: ${freshRef} is no longer flagged as sensitive.`;
      }
      const by = fresh.sensitiveByName ? ` Contact ${fresh.sensitiveByName} before changing it.` : "";
      return `Spec ref: ${freshRef} flagged as sensitive.${by} This blocks nothing — it is a warning, not a lock.`;
    },
  },

  // ── spec: a document's lifecycle, by verb (spec-511 t-12, dec-8) ──
  // Folded from supersede_spec (spec-521 dec-5) and override_done_gate (spec-566),
  // then update_doc and publish_spec, all now retired aliases. supersede and
  // override carry lifecycle intent, so each stays a named verb [per std-54];
  // publish is a status write and folds into update, `from` keeping its meaning
  // (dec-9). Supersession is agent-callable BY DESIGN: the agent authoring the
  // successor is the one who knows the predecessor was absorbed, and it withholds
  // nothing (full content is still served under a lead line), which is why it is
  // safe for an agent to set while archiving (which withholds) stays human-only.
  {
    name: "spec",
    annotations: { title: "Spec", readOnlyHint: false, destructiveHint: false },
    description:
      "A document's lifecycle, by verb. Every verb is on the record and non-destructive.\n" +
      // spec-660 (dec-1, dec-3): front-loaded, so the attach habit survives a client's
      // truncation of long descriptions. Portable words only [per std-22].
      "attach: connect an ASSET to the document `ref` — a design, screenshot, diagram or link that shapes it, with a `title` and a one-line `purpose` (when to open it), optionally the `section` (s-N) it belongs to. Pass exactly one of: `url` (an https link, e.g. a page or document you published), `text` + `contentType` (a diagram: text/vnd.mermaid or image/svg+xml, up to 64 KB), or `upload: {filename, contentType, bytes}` (an image file up to 10 MB: png, jpeg, webp, gif or svg — the response gives a signed URL and a ready curl line; send the file to it yourself, never as base64 in an argument). " +
      "Attach without being asked whenever you produce or receive something for the Spec in play (the one checked out to you): a page, document, design or diagram you publish, a screenshot you take to show a change working, a link or image the user hands you. If more than one Spec could be meant, ask which. Every read of the document returns its assets. Attaching an asset ref (`…/assets/asset-N`) restores a detached one. `get_information(topic='assets')` has the detail.\n" +
      "detach: soft-remove the asset `ref` names (`…/assets/asset-N`); attaching that ref restores it.\n" +
      "update: change a document's status, title and/or tags; pass only what changes. **status** moves a Spec through specify → build → verify → done, and every Spec starts in specify; backward moves are supported (pausing and the Draft label are their own verbs, below, and leave the phase alone). `assess_spec({mode:'phase', target:<phase>})` is the readiness check for a forward Spec move past specify. Closing to 'done' is the user's call. **from** moves the status only if the document is in that status now: one already at the target is left alone (a no-op success), one anywhere else is refused, unchanged. **reason** is required only when the move reopens a 'done' Spec. **title** renames it (the handle stays). **tags** adds `scope::value` or flat tags (a scoped tag replaces any other in its scope; new tags are created on first use); **removeTags** removes them (absent ones are a no-op). Any doc-level ref: Spec, Standard or document.\n" +
      "supersede: record that the Spec named by `ref` has been SUPERSEDED by another (`supersededBy`): it shipped, and a later Spec changed it. For a Spec that absorbs, replaces or re-architects an earlier one, this records the relationship, rather than a note in a title or a prose 'Reconciliation with…' section. The superseded Spec keeps all its content and stays in listings, but every read of it (and of its decisions, ACs, tasks and comments) now opens with a line naming the successor; the successor carries the mirror. `supersededBy: null` CLEARS a pointer recorded in error. Many Specs may point at one successor; cycles are refused. Doc-level only. " +
      "This is NOT archiving: archiving withholds a Spec from agents entirely and is a human-only action. A Spec whose premise seems gone is flagged with an Issue (type 'todo') while it is still live, for a person to decide.\n" +
      "override: close the Spec past the done-gate over an unaccepted AC supersession proposal, on the record. Records who, when and `reason` (required, recorded verbatim), and the count renders beside the Spec's coverage from then on. Deciding the proposal with ac_supersession(verb: 'accept') or ac_supersession(verb: 'reject') is the ordinary path; this is for when neither is right. Refused when nothing is blocked. Overriding is the user's decision.\n" +
      "place: set where Specs sit in their Memex's one board order (shared by the whole team, across every phase; Done is listed by completion date instead). Placement is RELATIVE and by ref: the Spec named by `ref` — followed, for a group, by the Specs in `refs`, in that order — goes directly `after` or `before` another Spec, or to the `top` of the board (e.g. a hot fix). `ref` and `refs` together are ONE ordered group: the lead Spec first, then its companions in the order listed. There is no position, index or key argument; one is refused. Every ref must be in the same Memex. One call is one write and one board update, and nothing locks: the last write wins, so a placement made by someone after you moves the Specs again. Read the board again before placing relative to it.\n" +
      // spec-589 t-3 (dec-1, dec-4). No Spec handle here [per std-22]: the tool
      // surface ships to arbitrary codebases.
      `pause: pause the Spec named by \`ref\`, in any phase, with a \`reason\` (required, at most ${PAUSE_REASON_MAX_LENGTH} characters, recorded against your name). A pause sits beside the phase and is advisory: work on a paused Spec (writing tasks, writing the QA report, moving it forward into build, verify or done) waits for the user's go-ahead; reading and planning stay open, and people in the web app are never stopped. Pausing a paused Spec records the new reason and keeps the pause's start. Specs only.\n` +
      "unpause: end the pause, with a `reason`. On a Spec that is not paused it changes nothing. Unpausing is the user's decision; the call that was held can then be retried.\n" +
      "proceed: carry on working with the pause in place, with a `reason`. Your calls on this Spec then go through until it is paused again, and the pause stays visible to everyone. Refused when the Spec is not paused. Proceeding is the user's decision.\n" +
      "None of pause, unpause or proceed checks the Spec out, so each works while a colleague has it checked out.\n" +
      "draft: mark the Spec named by `ref` as a draft, in any phase. Like a draft pull request, it is a label beside the phase: the phase stays where it is and nothing is blocked. Recorded against your name. Use it only when the person asks; no other call sets it.\n" +
      "ready: mark a draft Spec as ready, clearing the label; the phase stays where it is. On a Spec that is not a draft it changes nothing. Use it only when the person asks.\n" +
      "assign: assign a user to the Spec (ticket-style 'who is moving this Spec now'). Omit `user` to self-assign. Idempotent; a Spec may have several assignees. Everyone in the Memex can edit every Spec whether assigned or not.\n" +
      "unassign: remove a user's assignment. `user` is required (no self-default on the removing path). Idempotent.\n" +
      "claim: check the Spec out for the thread you're working in, binding this session to it so your in-flow edits are attributed to it. Rarely needed by hand — editing anything on a Spec checks it out for you. It takes over a Spec a colleague recently held (always succeeds, with a heads-up), or binds a Spec to be built in a different thread. Idempotent.\n" +
      "unclaim: release your checkout — the explicit check-in. A no-op if you weren't the holder.\n" +
      "Identify a user by email or user id.",
    schema: {
      verb: z
        .enum(["update", "supersede", "override", "place", "pause", "unpause", "proceed", "draft", "ready", "assign", "unassign", "claim", "unclaim", "attach", "detach"])
        .describe("update | supersede | override | place | pause | unpause | proceed | draft | ready | assign | unassign | claim | unclaim | attach | detach."),
      ref: z
        .string()
        .describe(
          "Canonical ref to the document, e.g. `mindset/main/specs/spec-N` (update also takes a Standard or document ref). NOT a UUID.",
        ),
      status: z.enum(DOC_STATUSES).optional().describe("update: the new lifecycle status."),
      from: z
        .enum(DOC_STATUSES)
        .optional()
        .describe(
          "update, with `status`: move only if the document is in this status now. Already at `status` → nothing changes; anywhere else → refused, nothing written.",
        ),
      title: z
        .string()
        .optional()
        .describe("update: new title (1-500 chars, trimmed). attach (required for a new asset): the asset's title, up to 200 characters."),
      purpose: z
        .string()
        .optional()
        .describe("attach: one line on when to open the asset, e.g. \"the target layout — match it\" or \"evidence that ac-N passes\"."),
      section: z
        .string()
        .optional()
        .describe("attach: the section the asset belongs to, as `s-N`."),
      url: z.string().optional().describe("attach: a link asset — an absolute https URL. Never fetched by Memex."),
      text: z.string().optional().describe("attach: a diagram asset's source text (with `contentType`), up to 64 KB."),
      contentType: z
        .string()
        .optional()
        .describe("attach, with `text`: text/vnd.mermaid or image/svg+xml."),
      upload: z
        .object({
          filename: z.string().optional(),
          contentType: z.string(),
          bytes: z.number().int().positive(),
        })
        .optional()
        .describe(
          "attach: an image file to upload — its `contentType` (image/png, image/jpeg, image/webp, image/gif or image/svg+xml), its size in `bytes` (up to 10 MB) and optionally its `filename`. The response returns a signed PUT URL and a curl line; send the file there yourself.",
        ),
      tags: z
        .array(z.string())
        .optional()
        .describe(
          "update: tags to ADD — `scope::value` (e.g. `priority::high`) or flat (e.g. `bug`). Scoped tags are mutually exclusive within their scope; new tags are created on first use.",
        ),
      removeTags: z
        .array(z.string())
        .optional()
        .describe("update: tags to REMOVE, same string form. Removing an absent tag is a no-op."),
      supersededBy: z
        .string()
        .nullable()
        .optional()
        .describe(
          "supersede (required): canonical ref to the SUCCESSOR Spec, the one that now carries current intent. Must be a Spec in the same Memex, and must not itself be archived or superseded. Pass null to clear an existing supersession record.",
        ),
      note: z
        .string()
        .optional()
        .describe(
          `supersede, optional: why it was superseded — a pointer, not an argument (max ${SUPERSESSION_NOTE_MAX_LENGTH} characters). E.g. "absorbed into the channel-aware footer projection".`,
        ),
      reason: z
        .string()
        .optional()
        .describe(
          // No Spec handle here [per std-22 / spec-551 ac-10]: the tool surface
          // ships to arbitrary codebases.
          `override (required): why this Spec closes with the rewrite unaccepted. pause / unpause / proceed (required, at most ${PAUSE_REASON_MAX_LENGTH} characters): why the Spec is parked, why the pause ends, or why work carries on past it. update: WHY` +
          " a closed Spec is being reopened, required only when `status` moves a Spec out of 'done'. Recorded verbatim against your name — the server never invents one.",
        ),
      refs: z
        .array(z.string())
        .optional()
        .describe(
          "place, optional: further Spec refs placed directly after `ref`, in the order given — the whole group lands together in one write. Same Memex as `ref`. " +
            "To bring the board in line with the milestone order (for example after a milestone moves): read the milestones in priority order with list({ of: 'milestones', memex }) and each one with get for its not-Done Specs, and the board with list_docs; " +
            "group each milestone's not-Done Specs in milestone priority order, highest first, keeping each milestone's Specs in their current order and leaving Specs in no milestone where they are; " +
            "show the person the moves and wait for their go-ahead; read the board again before each placement; and never change a milestone's rank.",
        ),
      after: z
        .string()
        .optional()
        .describe("place: canonical ref of the Spec the placed Specs go directly AFTER. Give exactly one of after / before / top."),
      before: z
        .string()
        .optional()
        .describe("place: canonical ref of the Spec the placed Specs go directly BEFORE. Give exactly one of after / before / top."),
      top: z
        .boolean()
        .optional()
        .describe("place: `true` puts the placed Specs at the very top of the board. Give exactly one of after / before / top."),
      user: z
        .string()
        .optional()
        .describe(
          "assign / unassign: the user — an email (e.g. `dev@acme.com`) or a user id. Required for unassign; optional for assign (defaults to you).",
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
      const verb =
        typeof input.verb === "string" && Object.hasOwn(SPEC_VERBS, input.verb)
          ? SPEC_VERBS[input.verb]
          : undefined;
      if (!verb) {
        throw new ValidationError(
          `Unknown verb ${JSON.stringify(input.verb)} for \`spec\` — use one of ${Object.keys(SPEC_VERBS).join(", ")}.`,
        );
      }
      const name = input.verb as string;
      // `supersededBy: null` is a value (it clears), so only undefined is missing.
      const missing = verb.needs.filter(
        (arg) => input[arg] === undefined || (arg !== "supersededBy" && input[arg] === ""),
      );
      if (missing.length > 0) {
        throw new ValidationError(
          `\`spec(verb: "${name}")\` needs ${missing.map((a) => `\`${a}\``).join(" and ")}.`,
        );
      }
      const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
      if (supplied.length > 0) {
        throw new ValidationError(
          `\`spec(verb: "${name}")\` does not take ${supplied.map((a) => `\`${a}\``).join(", ")}.`,
        );
      }
      return verb.run(input, ctx);
    },
  },

  // ── Memex-wide search (spec-34) ──────────────────────────
  // search_memex covers Specs, Standards, free-form docs, and Decisions
  // inside the active Memex. Replaces the old search_standards tool wholesale
  // (mcp/migration-map.ts has the rename entry). Path-based result format
  // per b-34 D-4 + b-36 D-1/D-2/D-7 — zero UUIDs in output.
  {
    name: "search_memex",
    annotations: { title: "Search Memex", readOnlyHint: true, destructiveHint: false },
    description:
      "Semantic + full-text search across Specs, Standards, free-form documents, and Decisions in the active Memex. Also matches a Spec by part of its title (case-insensitive, 3+ characters). Excludes archived content by default. Returns markdown grouped by source doc, each hit headed by the canonical URL path so the agent can cite and follow up with get_doc. Useful before creating a new Spec (to spot overlap), before writing code that touches a rule (prior decisions / standards), and when prior work is referred to by topic rather than handle. When you're editing a Spec, the Spec you're in is excluded from results by default (it's already in your Document Context); pass `includeCurrentDoc: true` if you specifically want to see it back.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      query: z.string().describe("Free-text query, or a `spec-N` / `std-N` / `doc-N` handle for direct lookup."),
      // spec-590: `milestone` scopes to milestones (their need is ordinary sections).
      // In a Memex with Milestones off the search service never returns one.
      kind: z
        .enum(["spec", "standard", "document", "decision", "milestone"])
        .optional()
        .describe("Restrict to one entity kind. Omit to search every kind."),
      includeArchived: z
        .boolean()
        .optional()
        .describe("Include archived content. Default false."),
      includeCurrentDoc: z
        .boolean()
        .optional()
        .describe(
          "Include hits from the Spec the agent is currently editing. Default false — the current doc is already in your Document Context so it's filtered out to reduce noise. Pass true if you specifically want to see whether your own Spec has matching content; matching hits are tagged `[current doc]`.",
        ),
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
      const kind = input.kind as MemexSearchKind | undefined;
      const includeArchived = input.includeArchived as boolean | undefined;
      const includeCurrentDoc = input.includeCurrentDoc as boolean | undefined;
      const limit = input.limit as number | undefined;

      const memexId = await ctx.resolveMemex(memex);
      const provider = resolveEmbeddingProvider();

      // Self-filter: by default, the in-app agent's current Spec is excluded
      // from results because it's already in the agent's Document Context.
      // Setting `includeCurrentDoc: true` keeps the doc in results; the
      // formatter labels those hits `[current doc]` so the agent recognises
      // them. MCP callers always have `ctx.currentDocId` unset so neither
      // path applies there.
      const excludeDocId =
        ctx.currentDocId && includeCurrentDoc !== true ? ctx.currentDocId : undefined;

      const hits = await searchMemex(memexId, query, {
        kind,
        includeArchived,
        limit,
        provider,
        excludeDocId,
        // spec-522 dec-5: opt in — formatSearchResults below renders the
        // open-comment indicator (spec-259 ac-12). It is off by default because
        // the ⌘K route never displays it and was paying a grouped query per
        // keystroke burst for a field it discarded.
        withOpenComments: true,
      });
      return formatSearchResults(query, hits, {
        verbose: ctx.verbose,
        currentDocId: includeCurrentDoc === true ? ctx.currentDocId : undefined,
        memexRef: memex,
      });
    },
  },

  // ── Issues (spec-112) ─────────────────────────────────────
  // An Issue is a bug or todo raised against a Spec as a whole (NOT anchored to a
  // section/decision/task). It is the human/agent-level backlog primitive. These
  // tools mirror+extend the acs/tasks/decisions machinery — no new infrastructure
  // (s-4). Tenancy is 404-not-403 (std-7) via the service layer; every write goes
  // through mutate() and emits on the unified bus (std-8).
];
