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
  getDoc,
  updateDocStatus,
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
  ValidationError,
} from "../../types/errors.js";
import {
  formatTerseSpecPhase,
} from "../../formatting/formatters.js";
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
} from "@memex/shared";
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
    `A proposal filed after this one re-arms the gate.`
  );
};

// What each verb cannot do without, and what it refuses rather than ignores,
// checked before any lookup or write. supersede_spec required `supersededBy`
// (null to clear); override_done_gate required `reason`. Neither ever took the
// other's arguments, so they are refused here, not dropped.
const SPEC_VERBS: Readonly<
  Record<string, { run: SpecVerb; needs: readonly string[]; forbids: readonly string[] }>
> = {
  supersede: { run: supersedeVerb, needs: ["ref", "supersededBy"], forbids: ["reason"] },
  override: { run: overrideVerb, needs: ["ref", "reason"], forbids: ["supersededBy", "note"] },
};

export const lifecycleTools: ToolSpec[] = [
  {
    name: "assess_spec",
    annotations: { title: "Assess Spec", readOnlyHint: false, destructiveHint: false },
    description:
      "Run a deterministic Spec assessment. Replaces assess_phase_transition / assess_narrative_freshness / assess_comments_status / mark_narrative_consolidated.\n" +
      "Modes:\n" +
      "  - **phase**: readiness check before forward Spec transitions. Returns the rubric for `target` (specify/build/verify/done) plus a fact sheet (open decisions, incomplete tasks, ready-vs-blocked, drift, narrative coverage). Call BEFORE update_doc({status:<target>}) on any forward move.\n" +
      "  - **narrative**: freshness check — decisions / sections changed since the last consolidation. Use at specify→build before re-walking the narrative.\n" +
      "  - **comments**: open-comments survey (oldest-first, per-type breakdown). Useful at any phase transition.\n" +
      "  - **consolidate**: stamps `narrativeLastConsolidatedAt = now()`. Call AFTER walking the narrative-freshness output with the user and updating prose inline.\n" +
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
          "Pass on a second call to assess_spec after reading the prompt in the first call's response. " +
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
        const assessment = await assessPhaseTransition(
          memexId,
          missionUuid,
          target,
          codeGrounding,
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
    name: "publish_spec",
    annotations: { title: "Publish Spec", readOnlyHint: false, destructiveHint: false },
    description:
      'Transition a Spec out of draft. Defaults to "specify" status. Pass `status` to override. Run `assess_spec({mode:\'phase\'})` first for any forward move past specify. Re-publishing an already-published Spec is a no-op success; to move a published Spec to another phase use update_doc({status}).',
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      status: z.enum(["specify", "build", "verify", "done"]).optional().describe("Target lifecycle status. Defaults to 'specify'."),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const status = input.status as string | undefined;

      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind)) {
        throw new ValidationError(
          `publish_spec expects a doc-level ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, slugs } = resolved;
      const missionUuid = resolved.doc.id;
      const doc = await loadSpec(memexId, missionUuid);
      if (doc.status !== "draft") {
        // spec-511 ac-6: re-publishing is a no-op, not a failure — an agent that
        // retries a publish (or never saw the first one land) gets the state it
        // asked for. Asking for a DIFFERENT phase is a phase move, which stays
        // update_doc's job (it carries the readiness discipline).
        if (status === undefined || status === doc.status) {
          if (ctx.verbose) {
            const state = await fullDocState(memexId, doc.id);
            return await formatState(await ctx.workspaceUrl(memexId), state, ctx);
          }
          const phaseLine = formatTerseSpecPhase(doc.status) ?? "";
          return `Spec ref: ${buildDocRef(slugs, doc)} is already published to "${doc.status}" — nothing changed. ${phaseLine}`.trim();
        }
        throw new ValidationError(
          `Spec ${doc.handle} is already published (current status: ${doc.status}). Use update_doc({status}) to change status further.`,
        );
      }
      const beforeStatus = doc.status;
      const target = status ?? "specify";
      // spec-122 dec-2/dec-5: thread the activity contract onto the publish
      // transition so Pulse attributes the phase move to the human + surface.
      await updateDocStatus(memexId, doc.id, target, { ctx: reqCtx(ctx) });
      // spec-219 Phase 2 (sole-author): signal the transition; composeGuidanceEnvelope
      // owns the transition guidance prose.
      if (ctx.footerSlot) {
        ctx.footerSlot.signal = {
          kind: "doc_transition",
          beforeStatus,
          target,
          docType: doc.docType,
        };
      }

      if (ctx.verbose) {
        const state = await fullDocState(memexId, doc.id);
        const url = await ctx.workspaceUrl(memexId);
        return await formatState(url, state, ctx);
      }
      const fresh = await getDoc(memexId, doc.id);
      // Per dec-1 / t-8: replace the best-effort `nudge` with the deterministic
      // phase header so the agent always learns the new "Allowed now".
      const phaseLine = formatTerseSpecPhase(fresh.status) ?? "";
      const freshRef = buildDocRef(slugs, fresh);
      return `Spec ref: ${freshRef} published to "${fresh.status}". ${phaseLine}`.trim();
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
      "Call this from a coding agent that has the codebase open, ideally in the latter part of `specify` so decisions and ACs are settled against real code before `build`. " +
      "Requires `codebase_present: true` and only works over MCP (channel='mcp') — the web UI and in-app agent cannot ground. " +
      "Sets a persisted flag + provenance (who/when) that surface as a verification badge on the Spec.",
    schema: {
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`."),
      codebase_present: z
        .boolean()
        .describe(
          "MUST be true, asserting the codebase was available in this session when you grounded the Spec. " +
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

  // ── spec: a Spec's lifecycle records, by verb (spec-511 t-12, dec-8) ──
  // Folded from supersede_spec (spec-521 dec-5) and override_done_gate (spec-566),
  // now retired aliases. Both carry lifecycle intent, so each stays a named verb
  // [per std-54]. Supersession is agent-callable BY DESIGN: the agent authoring the
  // successor is the one who knows the predecessor was absorbed, and it withholds
  // nothing (full content is still served under a lead line), which is why it is
  // safe for an agent to set while archiving (which withholds) stays human-only.
  {
    name: "spec",
    annotations: { title: "Spec", readOnlyHint: false, destructiveHint: false },
    description:
      "A Spec's lifecycle records, by verb. Both are on the record and non-destructive.\n" +
      "supersede: record that the Spec named by `ref` has been SUPERSEDED by another (`supersededBy`): it shipped, and a later Spec changed it. Use this when you author or discover a Spec that absorbs, replaces or re-architects an earlier one, instead of noting it in a title or a prose 'Reconciliation with…' section. The superseded Spec keeps all its content and stays in listings, but every read of it (and of its decisions, ACs, tasks and comments) now opens with a line naming the successor; the successor carries the mirror. `supersededBy: null` CLEARS a pointer recorded in error. Many Specs may point at one successor; cycles are refused. Doc-level only. " +
      "This is NOT archiving: archiving withholds a Spec from agents entirely and is a human-only action. If you think a Spec's premise is gone, register an Issue against it (type 'todo') while it is still live and let a person decide.\n" +
      "override: close the Spec past the done-gate over an unaccepted AC supersession proposal, on the record. Records who, when and `reason` (required, recorded verbatim), and the count renders beside the Spec's coverage from then on. Deciding the proposal with accept_ac_supersession or reject_ac_supersession is the ordinary path; reach for this only when neither is right. Refused when nothing is blocked. Propose through `render_confirmation` FIRST.",
    schema: {
      verb: z.enum(["supersede", "override"]).describe("supersede | override."),
      ref: z
        .string()
        .describe("Canonical ref to the Spec, e.g. `mindset/main/specs/spec-N`. NOT a UUID."),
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
          "override (required): why this Spec closes with the rewrite unaccepted. Recorded verbatim against your name — the server never invents one.",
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
          `Unknown verb ${JSON.stringify(input.verb)} for \`spec\` — use one of supersede, override.`,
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
      "Semantic + full-text search across Specs, Standards, free-form documents, and Decisions in the active Memex. Excludes archived content by default. Returns markdown grouped by source doc, each hit headed by the canonical URL path so the agent can cite and follow up with get_doc. Use BEFORE creating a new Spec (spot overlap), BEFORE writing code that touches a rule (find prior decisions / standards), and whenever the user mentions prior work by topic rather than handle. When you're editing a Spec, the Spec you're in is excluded from results by default (it's already in your Document Context); pass `includeCurrentDoc: true` if you specifically want to see it back.",
    schema: {
      memex: z.string().optional().describe(MEMEX_DESC),
      query: z.string().describe("Free-text query, or a `spec-N` / `std-N` / `doc-N` handle for direct lookup."),
      kind: z
        .enum(["spec", "standard", "document", "decision"])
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
      });
      return formatSearchResults(query, hits, {
        verbose: ctx.verbose,
        currentDocId: includeCurrentDoc === true ? ctx.currentDocId : undefined,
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
