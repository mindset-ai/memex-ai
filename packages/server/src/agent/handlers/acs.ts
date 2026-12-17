// spec-366 (sol-1): per-domain tool handlers extracted from agent/tool-specs.ts.
// Each module owns one domain's ToolSpec entries (schema + handler);
// agent/tool-specs.ts composes them into the single `toolSpecs` catalogue.
// Infra (ToolCtx, helpers, guidance envelope) lives in ./shared.js (std-12).

import { checkDriftReason, DRIFT_REASON_MAX } from "../../services/drift-reason.js";
import {
  z,
} from "zod";
// spec-566 dec-2 — the live-set rule, shared with the coverage helper itself so
// the headline and the breakdown below it can never count different rows.
import { CRITERION_PROPOSAL_CONSENT_RULE, isLiveAcStatus, renderProposalDecisionHandoff } from "@memex/shared";
import {
  buildChildRef,
} from "../../mcp/refs.js";
import {
  listDecisions,
} from "../../services/decisions.js";
import {
  createAc,
  listAcsForBrief,
  listAcsForBriefWithVerification,
  listResolvedDecisionImplAcCoverage,
  updateAc,
  deleteAc,
  linkAcToParent,
  listTestEventDigestForAc,
  discontinueTestEventsForAc,
  type AcKind,
  type AcStatus,
  type AcWithVerification,
} from "../../services/acs.js";
import {
  acceptAcSupersession,
  applyAcSupersession,
  proposeAcSupersession,
  rejectAcSupersession,
} from "../../services/ac-supersession.js";
import { countGateOverridesForBriefs } from "../../services/done-gate.js";
import {
  fetchTopic,
} from "../../services/guidance.js";
import {
  mintEphemeralEmissionKey,
} from "../../services/emission-keys.js";
import {
  ValidationError,
} from "../../types/errors.js";
import {
  formatAcCoverageSummary,
} from "./guidance-envelope.js";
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
/**
 * Resolve the current verification state of one AC (spec-127) so the
 * discontinue/restore write tools can report the badge result inline — the
 * agent sees immediately whether the retire cleared the red. Best-effort: any
 * lookup miss reports "unknown" rather than failing the (already-committed)
 * mutation.
 */
async function verificationStateForAc(
  memexId: string,
  briefId: string,
  acId: string,
): Promise<string> {
  try {
    const rows = await listAcsForBriefWithVerification(memexId, briefId);
    return rows.find((r) => r.ac.id === acId)?.verificationState ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * spec-600 ac-1: a hand acceptance as an agent reads it — the same
 * `accepted by <name> on <minute>Z` milestone criteria print. Both AC reads
 * (list and get) render the WORDING here, so it cannot drift. They differ on
 * WHEN they show it: list follows the derived state, so failing evidence
 * suppresses the acceptance there (spec-188 dec-2); get reports the recorded
 * acceptance, and its own "reads failing" hint carries the suppression.
 */
function acceptanceLabel(ac: { acceptedBy: string | null; acceptedAt: Date | null }): string {
  const at = ac.acceptedAt ? ` on ${new Date(ac.acceptedAt).toISOString().slice(0, 16)}Z` : "";
  return `accepted by ${ac.acceptedBy ?? "someone"}${at}`;
}

type AcVerb = (input: Record<string, unknown>, ctx: ToolCtx) => Promise<string>;

const acCreateVerb: AcVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const kind = input.kind as AcKind;
  const statement = input.statement as string;
  const parentDecisionRef = input.parent_decision_ref as string | undefined;

  const resolved = await resolveRefArg(ctx, ref);
  if (!isDocLikeKind(resolved.entity.kind)) {
    throw new ValidationError(
      `\`ac(verb: "create")\` expects a doc-level (Spec) ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs } = resolved;

  // Resolve optional parent Decision ref to its UUID.
  // The parent-kind discriminator is the DB `ac_parent_links.parent_kind`
  // value (CHECK IN ('brief','decision')); it stays "brief" — see
  // services/acs.ts ParentKind. Not the product noun.
  let parent: { kind: "brief" | "decision"; id: string } | undefined;
  if (parentDecisionRef) {
    const parentResolved = await resolveRefArg(ctx, parentDecisionRef, "parent_decision_ref");
    if (parentResolved.entity.kind !== "decision") {
      throw new ValidationError(
        `parent_decision_ref expects a decision ref; got ${parentResolved.entity.kind}.`,
      );
    }
    parent = { kind: "decision", id: parentResolved.entity.row.id };
  } else if (kind === "scope") {
    // Scope AC default parent: the Spec itself, so blast-radius cascades work.
    parent = { kind: "brief", id: doc.id };
  }

  const ac = await createAc({
    memexId,
    briefId: doc.id,
    kind,
    statement,
    parent,
  }, reqCtx(ctx));

  // spec-219 comb-through: count-aware AC call-to-action. The handler parks
  // DATA only; renderFooterSignal owns every word. For implementation ACs it
  // also parks the build-gate picture (resolved-decision coverage + open
  // decisions) so the footer can push toward build the moment it's earned —
  // the only phone-home Memex has for "stop lingering in specify while code is
  // being written". Sourced from the rubric's own coverage helper so the
  // footer and assess_spec speak with one voice. Net-new guidance.
  // spec-560 dec-2: DEFERRED, not computed here. These three reads happen after
  // `createAc` committed, and they exist only to decorate the footer — so a
  // transient in any of them used to turn a created AC into `Unexpected server
  // error` (ac-10). Parking a thunk moves them behind composeGuidanceEnvelope's
  // `afterCommit`; the closure keeps `doc` and `kind` without threading context.
  if (ctx.footerSlot) {
    ctx.footerSlot.compute = async () => {
      const sameKind = await listAcsForBrief(memexId, doc.id, { kind, status: "active" });
      let coverage:
        | { phase: string; resolvedCount: number; uncovered: string[]; open: string[] }
        | undefined;
      if (kind === "implementation") {
        const [allDecs, cov] = await Promise.all([
          listDecisions(memexId, doc.id),
          listResolvedDecisionImplAcCoverage(memexId, doc.id),
        ]);
        coverage = {
          phase: doc.status,
          resolvedCount: cov.length,
          uncovered: cov
            .filter((c) => c.implementationAcCount === 0)
            .map((c) => c.decisionHandle),
          open: allDecs.filter((d) => d.status === "open").map((d) => `dec-${d.seq}`),
        };
      }
      return {
        kind: "ac_created",
        acKind: kind,
        sameKindCount: sameKind.length,
        coverage,
      };
    };
  }

  const acRef = buildChildRef(slugs, doc, { type: "acs", seq: ac.seq });
  if (ctx.verbose) {
    return `Created AC ${acRef} (${kind}, status=${ac.status}): "${statement}"` +
      (parent ? ` linked to ${parent.kind}` : "");
  }
  return `ref: ${acRef} [${kind}, ${ac.status}]`;
};

const acUpdateVerb: AcVerb = async (input, ctx) => {
  const ref = input.ref as string;
  const statement = input.statement as string;
  const resolved = await resolveRefArg(ctx, ref);
  if (resolved.entity.kind !== "ac") {
    throw new ValidationError(
      `\`ac(verb: "update")\` expects an ac ref; got ${resolved.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const ac = await updateAc(memexId, entity.row.id, statement, reqCtx(ctx));
  const acRef = buildChildRef(slugs, doc, { type: "acs", seq: ac.seq });
  if (ctx.verbose) {
    return `Updated ref: ${acRef} (seq=${ac.seq}, kind=${ac.kind}, status=${ac.status}): "${ac.statement}"`;
  }
  return `Updated ref: ${acRef} [${ac.kind}, ${ac.status}]`;
};

const acLinkVerb: AcVerb = async (input, ctx) => {
  const acRefArg = input.ref as string;
  const decisionRef = input.decision_ref as string;

  const acResolved = await resolveRefArg(ctx, acRefArg, "ref");
  if (acResolved.entity.kind !== "ac") {
    throw new ValidationError(
      `\`ac(verb: "link")\` expects an ac ref; got ${acResolved.entity.kind}.`,
    );
  }
  const parentResolved = await resolveRefArg(ctx, decisionRef, "decision_ref");
  if (parentResolved.entity.kind !== "decision") {
    throw new ValidationError(
      `decision_ref expects a decision ref; got ${parentResolved.entity.kind}.`,
    );
  }
  await linkAcToParent(acResolved.memexId, acResolved.entity.row.id, {
    kind: "decision",
    id: parentResolved.entity.row.id,
  });
  const acRefOut = buildChildRef(acResolved.slugs, acResolved.doc, {
    type: "acs",
    seq: acResolved.entity.row.seq,
  });
  const decRefOut = buildChildRef(parentResolved.slugs, parentResolved.doc, {
    type: "decisions",
    seq: parentResolved.entity.row.seq,
  });
  return `Linked ref: ${acRefOut} to ref: ${decRefOut}`;
};

const supersessionProposeVerb: AcVerb = async (input, ctx) => {
  // spec-669 dec-8: checked before any read or write [per std-53].
  const reason = checkDriftReason(input.reason, '`ac_supersession(verb: "propose")`');
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (resolved.entity.kind !== "ac") {
    throw new ValidationError(
      `\`ac_supersession(verb: "propose")\` expects an ac ref; got ${resolved.entity.kind}.`,
    );
  }
  // std-10: the decision is addressed by its canonical dec-N ref, and
  // resolveRefArg is what rejects a raw UUID at the boundary — the same guard
  // the `ref` argument gets, rather than a parallel check of our own (ac-18).
  const resolvedDecision = await resolveRefArg(ctx, input.decision_ref as string);
  if (resolvedDecision.entity.kind !== "decision") {
    throw new ValidationError(
      `\`ac_supersession(verb: "propose")\` expects a decision ref for decision_ref; got ${resolvedDecision.entity.kind}.`,
    );
  }

  const { memexId, doc, slugs, entity } = resolved;
  const result = await proposeAcSupersession(
    {
      memexId,
      acId: entity.row.id,
      decisionId: resolvedDecision.entity.row.id,
      proposedStatement: (input.proposed_statement as string | undefined) ?? null,
      rationale: input.rationale as string | undefined,
      reason,
    },
    reqCtx(ctx),
  );
  const commentRef = buildChildRef(slugs, doc, {
    type: "comments",
    seq: result.comment.seq,
  });
  return (
    `Supersession PROPOSED (ref: ${commentRef}) — nothing has changed yet. ` +
    `The criterion still reads as it did and keeps its current verdict. ` +
    // spec-623 dec-2: hand the decision back to this conversation [per std-15].
    renderProposalDecisionHandoff({ proposalRef: commentRef, subject: "criterion" })
  );
};

const supersessionAcceptVerb: AcVerb = async (input, ctx) => {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (resolved.entity.kind !== "comment") {
    throw new ValidationError(
      `\`ac_supersession(verb: "accept")\` takes a proposal comment ref (c-N); got ${resolved.entity.kind} for "${input.ref as string}".`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const result = await acceptAcSupersession(memexId, entity.row.id, reqCtx(ctx));
  const acRef = buildChildRef(slugs, doc, {
    type: "acs",
    seq: result.criterion.seq,
  });
  if (result.outcome === "superseded") {
    return `Superseded ref: ${acRef} — retired with no replacement. Its statement is preserved as written.`;
  }
  // spec-583 dec-5: same handle, so the tests already tagged to it keep reporting
  // to it — nothing to retag. Say so, or the agent will go looking for a successor.
  return (
    `Revised ref: ${acRef} in place — same handle, new statement; the prior statement is kept on the accepted proposal. ` +
    `${acRef} now reads unproven: only a tagged test that passes after this change can prove it, and an earlier failure still counts. ` +
    `Its tests are already tagged to ${acRef}, so no retag is needed — rerun them, and rewrite any that still assert the old statement.`
  );
};

// spec-657 dec-1: propose and accept a SAME-Spec rewording in one call. The
// decision is still the caller's to name; apply never records one of its own.
const supersessionApplyVerb: AcVerb = async (input, ctx) => {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (resolved.entity.kind !== "ac") {
    throw new ValidationError(
      `\`ac_supersession(verb: "apply")\` expects an ac ref; got ${resolved.entity.kind}.`,
    );
  }
  const resolvedDecision = await resolveRefArg(ctx, input.decision_ref as string);
  if (resolvedDecision.entity.kind !== "decision") {
    throw new ValidationError(
      `\`ac_supersession(verb: "apply")\` expects a decision ref for decision_ref; got ${resolvedDecision.entity.kind}.`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const result = await applyAcSupersession(
    {
      memexId,
      acId: entity.row.id,
      decisionId: resolvedDecision.entity.row.id,
      proposedStatement: (input.proposed_statement as string | undefined) ?? null,
      rationale: input.rationale as string | undefined,
      // An applied change never waits in the Inbox, so its reason is optional.
      reason: typeof input.reason === "string" && input.reason.trim() ? input.reason.trim() : null,
    },
    reqCtx(ctx),
  );
  const acRef = buildChildRef(slugs, doc, { type: "acs", seq: result.criterion.seq });
  const commentRef = buildChildRef(slugs, doc, { type: "comments", seq: result.comment.seq });
  if (result.outcome === "superseded") {
    return `Superseded ref: ${acRef} — retired with no replacement under the decision you named; its statement is preserved as written, and the accepted proposal is ref: ${commentRef}.`;
  }
  return (
    `Revised ref: ${acRef} in place — same handle, new statement; the prior statement is kept on the accepted proposal ref: ${commentRef}. ` +
    `${acRef} now reads unproven: only a tagged test that passes after this change can prove it, and an earlier failure still counts. ` +
    `Its tests are already tagged to ${acRef}, so no retag is needed — rerun them, and rewrite any that still assert the old statement.`
  );
};

const supersessionRejectVerb: AcVerb = async (input, ctx) => {
  const resolved = await resolveRefArg(ctx, input.ref as string);
  if (resolved.entity.kind !== "comment") {
    throw new ValidationError(
      `\`ac_supersession(verb: "reject")\` takes a proposal comment ref (c-N); got ${resolved.entity.kind} for "${input.ref as string}".`,
    );
  }
  const { memexId, doc, slugs, entity } = resolved;
  const comment = await rejectAcSupersession(memexId, entity.row.id, reqCtx(ctx));
  const commentRef = buildChildRef(slugs, doc, { type: "comments", seq: comment.seq });
  return `Rejected ref: ${commentRef}. The criterion is unchanged.`;
};

// spec-511 t-13: what each verb cannot do without, and what it refuses rather than
// ignores, checked before any lookup or write. One schema serves a tool's verbs, so it
// cannot tell which verb an argument belongs to: an argument another verb owns would
// otherwise reach a verb that drops it in silence. update_ac and link_ac_to_decision each
// required their two arguments; create_ac required ref, kind and statement.
// `why` maps a forbidden argument to the reason that follows its refusal, for the ones
// whose reason is not obvious from the name.
type VerbTable = Readonly<
  Record<
    string,
    {
      run: AcVerb;
      needs: readonly string[];
      forbids: readonly string[];
      why?: Readonly<Record<string, string>>;
    }
  >
>;

const AC_VERBS: VerbTable = {
  // spec-606 dec-1: `status` left the schema — a criterion is always created active.
  // `proposed` was the spike's queue for an exceptional flag, but nothing ever admitted
  // a proposed criterion without certifying it, so agents' "review these" criteria sat
  // outside coverage forever. The schema is loose on both surfaces, so a caller still
  // sending `status` reaches this refusal instead of having it dropped in silence.
  create: {
    run: acCreateVerb,
    needs: ["ref", "kind", "statement"],
    forbids: ["decision_ref", "status"],
    why: {
      status:
        "a criterion is always created active. To flag one for review, add " +
        "comment({ verb: 'add', type: 'question' }) on its parent decision or on the relevant " +
        "section, or raise it in the conversation.",
    },
  },
  update: {
    run: acUpdateVerb,
    needs: ["ref", "statement"],
    forbids: ["kind", "status", "parent_decision_ref", "decision_ref"],
  },
  link: {
    run: acLinkVerb,
    needs: ["ref", "decision_ref"],
    forbids: ["kind", "statement", "status", "parent_decision_ref"],
  },
};

// propose names the AC and the superseding decision; accept and reject take the
// proposal's comment ref "and nothing else, so what lands is exactly what was reviewed".
const SUPERSESSION_VERBS: VerbTable = {
  propose: { run: supersessionProposeVerb, needs: ["ref", "decision_ref", "reason"], forbids: [] },
  accept: {
    run: supersessionAcceptVerb,
    needs: ["ref"],
    forbids: ["decision_ref", "proposed_statement", "rationale", "reason"],
  },
  reject: {
    run: supersessionRejectVerb,
    needs: ["ref"],
    forbids: ["decision_ref", "proposed_statement", "rationale", "reason"],
  },
  apply: { run: supersessionApplyVerb, needs: ["ref", "decision_ref"], forbids: [] },
};

/** An argument name as inline code. Not a nested template literal: the b-68 drift guard
 *  scans backtick spans with a regex that a literal inside a literal desynchronises. */
const asCode = (arg: string): string => ["`", arg, "`"].join("");

/** Dispatch one call through a verb table: the verb must be an own key, every `needs`
 *  argument present and non-empty, no `forbids` argument supplied. */
function runVerb(
  tool: string,
  table: VerbTable,
  input: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<string> {
  // Own keys only: "constructor" / "__proto__" must refuse, not reach Object.prototype.
  // The schema refuses an unknown verb first on both surfaces (issue-5); this is the second line.
  const verb =
    typeof input.verb === "string" && Object.hasOwn(table, input.verb) ? table[input.verb] : undefined;
  if (!verb) {
    throw new ValidationError(
      `Unknown verb ${JSON.stringify(input.verb)} for \`${tool}\` — use one of ${Object.keys(table).join(", ")}.`,
    );
  }
  const name = input.verb as string;
  const missing = verb.needs.filter((arg) => input[arg] === undefined || input[arg] === "");
  if (missing.length > 0) {
    throw new ValidationError(
      `\`${tool}(verb: "${name}")\` needs ${missing.map(asCode).join(" and ")}.`,
    );
  }
  const supplied = verb.forbids.filter((arg) => input[arg] !== undefined);
  if (supplied.length > 0) {
    const reasons = supplied.flatMap((arg) => {
      const why = verb.why?.[arg];
      return why ? [why] : [];
    });
    throw new ValidationError(
      `\`${tool}(verb: "${name}")\` does not take ${supplied.map(asCode).join(", ")}` +
        (reasons.length > 0 ? `: ${reasons.join(" ")}` : "."),
    );
  }
  return verb.run(input, ctx);
}

export const acsTools: ToolSpec[] = [
  {
    // spec-511 t-13: folded from create_ac, update_ac and link_ac_to_decision (retired
    // aliases). Every verb is home to specify, so the in-app creation surface keeps it.
    name: "ac",
    annotations: { title: "Acceptance criterion", readOnlyHint: false, destructiveHint: false },
    description:
      "An acceptance criterion (AC) on a Spec, by verb.\n" +
      "  - **create** (Spec ref, kind, statement): two flavours. `kind: 'scope'` for manager-authored plain-English outcome commitments (typically authored with the Spec and rendered with the Spec body); `kind: 'implementation'` for technical assertions spawned from a resolved Decision (typically auto-accepted; pass `parent_decision_ref` to link). ACs are addressable as `ac-N` and have zero or more tests in the codebase that emit pass/fail events to POST /api/test-events tagged with the AC handle. How the verifying test for an implementation-kind AC is tagged is covered by `get_information(topic='ac-emission')`; an untagged test leaves the AC unverified, with no error on either side.\n" +
      "  - **update** (AC ref, statement): the statement text only; kind is fixed at creation. It polishes wording, sharpens falsifiability, or fixes typos while a criterion is still unsatisfied. REFUSES a criterion that already reads as satisfied — one verified by a passing test, or manually accepted — because editing it would retroactively change what those passing tests proved. Route that change through `ac_supersession(verb: 'propose')`, which records the decision authorising it and leaves the original statement intact. A comment proposing new wording for a criterion is the person's decision, not a comment to answer: ask them, then record it through `ac_supersession`, not through update.\n" +
      "  - **link** (AC ref, decision_ref): add a parent-Decision link to an existing AC, for one associated with a Decision that wasn't its origin (e.g. cross-cutting implementation ACs spawned from multiple Decisions). For a typical Decision-spawned AC, pass `parent_decision_ref` to create instead.",
    schema: {
      verb: z.enum(["create", "update", "link"]).describe("create | update | link."),
      ref: z.string().describe(
        "create: canonical ref to the parent Spec, e.g. `mindset/main/specs/spec-N`. update / link: canonical ref to the AC, e.g. `mindset/main/specs/spec-N/acs/ac-N`.",
      ),
      kind: z.enum(["scope", "implementation"]).optional().describe(
        "create (required): 'scope' for manager-authored outcome commitments, " +
        "'implementation' for agent-spawned technical assertions.",
      ),
      statement: z.string().optional().describe(
        "create / update (required): the forward-facing statement of what the system must do. " +
        "Plain English for scope; technical/mechanism-shaped for implementation. Must be non-empty.",
      ),
      parent_decision_ref: z.string().optional().describe(
        "create: optional canonical ref to a parent Decision (for Implementation ACs), " +
        "e.g. `mindset/main/specs/spec-N/decisions/dec-N`. If omitted, no Decision " +
        "parent is recorded; for Scope ACs, the AC's parent is the Spec itself.",
      ),
      decision_ref: z.string().optional().describe(
        "link (required): canonical ref to the parent Decision to add, e.g. `mindset/main/specs/spec-N/decisions/dec-N`.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      return runVerb("ac", AC_VERBS, input, ctx);
    },
  },
  {
    // spec-234: the agent-facing onboarding for AC emission. One call mints an
    // ephemeral, spec-scoped key AND returns the integration guidance — replacing the
    // "open Settings, mint a key, copy it, npm install a helper" detour. The key is
    // short-lived (so it's safe to return through the MCP transcript, dec-1/dec-5) and
    // scoped to this Spec. The guidance half is rendered from the SAME source as
    // get_information(topic='ac-emission-bootstrap'), never hand-copied (std-22, ac-16).
    name: "provision_ac_emission",
    annotations: { title: "Provision AC emission", readOnlyHint: false, destructiveHint: false },
    description:
      "Provision AC emission for the Spec you are working on, in one call: (1) mints a " +
      "working, ephemeral, spec-scoped emission key for this repo's Memex and returns the " +
      "raw value once, and (2) returns markdown guidance for wiring emission into whatever " +
      "test runner(s) the repo actually uses — authoring a native integration when no " +
      "official helper exists for the stack. No Settings-UI detour is needed; where an official " +
      "helper DOES exist for the detected stack, installing it is the expected path — the returned " +
      "guidance names which stacks have one. The key is short-lived (~2h) and may ONLY record " +
      "emissions for this Spec; it belongs in the test process environment for THIS session and " +
      "is not meant to be persisted — a later session mints a fresh key. For a long-lived CI key, " +
      "a human mints one in Settings → Emission Keys (this tool does not produce CI keys).",
    schema: {
      ref: z.string().describe(
        "Canonical ref to the Spec you are working on, e.g. `mindset/main/specs/spec-N`. " +
          "The provisioned key is scoped to this Spec.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const resolved = await resolveRefArg(ctx, ref);
      if (!isDocLikeKind(resolved.entity.kind) || resolved.doc.docType !== "spec") {
        throw new ValidationError(
          `provision_ac_emission expects a Spec ref (e.g. .../specs/spec-N); got ${resolved.entity.kind}/${resolved.doc.docType}.`,
        );
      }
      const { memexId, doc, slugs } = resolved;
      const specHandle = doc.handle; // e.g. "spec-3" — matches the ac_uid's /specs/<handle>/ segment
      const specRef = `${slugs.namespace}/${slugs.memex}/specs/${specHandle}`;

      // Member-level authority (dec-5): resolveRef already asserted the caller is a member of
      // this Memex, so minting here is the same authority as the Settings-UI mint. The minting
      // user is recorded (created_by_user_id) for audit.
      const minted = await mintEphemeralEmissionKey(memexId, specHandle, ctx.userId);
      const expiresAt = minted.row.expiresAt!; // always set for an ephemeral key

      // Render the protocol from the shared guidance source — NOT a hand-copied duplicate
      // (ac-16). This is the same body get_information(topic='ac-emission-bootstrap') serves.
      const bootstrap = await fetchTopic("ac-emission-bootstrap");

      return [
        `# AC emission provisioned for \`${specRef}\``,
        "",
        "## 1. Your emission key (use this session only — do NOT save it to disk)",
        "",
        "```",
        `MEMEX_EMIT_KEY=${minted.raw}`,
        "```",
        "",
        `- **Ephemeral:** this key expires at ${expiresAt.toISOString()} (~2h). It is **scoped to \`${specHandle}\`** — it can only record emissions for this Spec, nothing else on the board.`,
        "- **Do not persist it.** Export it into the environment of the test process for THIS session only " +
          "(e.g. `MEMEX_EMIT_KEY=… <run your tests>`). Do not write it to `.env`, CI config, or any file — " +
          "it will be expired by next session. When you start a fresh session, call `provision_ac_emission` " +
          "again for a new key.",
        "- **CI is different:** a long-lived key for a CI pipeline is minted by a human in Settings → Emission " +
          "Keys and stored as a CI secret. This tool only provisions the short-lived agent key.",
        "",
        "## 2. Wire emission into the repo's test runner(s)",
        "",
        "Detect the test runner(s) **this** repo actually uses (do not assume one). For each suite, look it up " +
          "in the helper table in the guidance below: **if an official Memex helper exists for that stack, " +
          "install it — that is the expected path**, not an optional accelerator, because a hand-rolled emitter " +
          "carries no version to bump and no fix shipped later can reach it. Hand-roll the native emitter only " +
          "where the table names none. A repo with multiple suites (e.g. a web suite plus a mobile/native suite) " +
          "wires emission into **every** suite, not just one, and each suite is looked up separately. Tag each " +
          "test with the AC ref it verifies and the emitter POSTs the result.",
        "",
        "---",
        "",
        bootstrap.body,
      ].join("\n");
    },
  },
  {
    // spec-511 t-13: was discontinue_test_events (a retired alias), renamed into the ac_ family.
    name: "ac_discontinue_events",
    annotations: {
      title: "Discontinue (hard-delete) an orphaned test_identifier",
      readOnlyHint: false,
      destructiveHint: true,
    },
    description:
      "Retire an orphaned `test_identifier` on an AC — a test you renamed/moved/deleted " +
      "in the codebase whose last emission still pins the AC red. HARD DELETE, irreversible " +
      "It removes the matching emissions and clears their verification summary, " +
      "the same thing the UI 'Delete test events' button does. There is no undo — but a " +
      "fresh live emission of the same identifier re-enters the verdict on its own. Only " +
      "retire an identifier you KNOW no longer exists in the codebase — not one that merely " +
      "wasn't run this round. Find the identifier with `get({ ref, view: 'tests' })`.",
    schema: {
      ref: z.string().describe(
        "Canonical ref to the AC, e.g. `mindset/main/specs/spec-N/acs/ac-N`.",
      ),
      test_identifier: z.string().describe(
        "The exact test_identifier to retire (as shown by get(view: 'tests')), " +
          "e.g. `tests/cache.test.ts::uses redis`.",
      ),
      reason: z.string().describe(
        "Why this evidence is being retired — what actually happened to the test " +
          "(renamed, deleted, moved, superseded by another test). REQUIRED: the " +
          "emissions are hard-deleted, and this sentence is the only thing left " +
          "behind. Say what you observed, not that it was 'no longer needed'.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      // Resolve the ref FIRST so the std-10 UUID boundary guard fires before
      // any other validation (b-36 D-7 — the canonical error must win).
      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "ac") {
        throw new ValidationError(
          `ac_discontinue_events expects an ac ref; got ${resolved.entity.kind}.`,
        );
      }
      const testIdentifier = input.test_identifier as string;
      if (!testIdentifier?.trim()) {
        throw new ValidationError("test_identifier is required.");
      }
      const { memexId, doc, slugs, entity } = resolved;
      const acRef = buildChildRef(slugs, doc, { type: "acs", seq: entity.row.seq });
      const reason = input.reason as string;
      if (!reason?.trim()) {
        throw new ValidationError(
          "reason is required — a retirement hard-deletes evidence and the record of why is all that survives it.",
        );
      }
      const result = await discontinueTestEventsForAc(
        memexId,
        entity.row.id,
        testIdentifier,
        reason,
        // spec-566 t-4: thread the invoking surface so the retirement is attributed
        // to the actor (mcp vs in_app_agent) rather than defaulting to channel
        // 'server' — "who retired this evidence" is exactly the question the
        // activity contract exists to answer [per std-32].
        reqCtx(ctx),
      );
      const state = await verificationStateForAc(memexId, doc.id, entity.row.id);
      if (result.deleted === 0) {
        return `ref: ${acRef} — no emissions matched "${testIdentifier}"; nothing retired. AC verification: ${state}.`;
      }
      return `ref: ${acRef} — retired (hard-deleted) ${result.deleted} emission${result.deleted === 1 ? "" : "s"} of "${testIdentifier}". AC verification is now: ${state}. This is irreversible; a fresh live emission re-enters the verdict.`;
    },
  },
  {
    // spec-511 t-13: was delete_ac (a retired alias); a hard delete keeps a tool of its own [per std-54].
    name: "ac_delete",
    annotations: { title: "Delete AC", readOnlyHint: false, destructiveHint: true },
    description:
      "Hard-delete an AC. FK cascades remove its parent links and any " +
      "task_satisfies_ac rows pointing at it. Delete is for accidents or duplicates; " +
      "retire a criterion that was considered and is now reversed with " +
      "ac_supersession(verb: 'propose'), which keeps its statement and history.",
    schema: {
      ref: z.string().describe(
        "Canonical ref to the AC, e.g. `mindset/main/specs/spec-N/acs/ac-N`.",
      ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      const ref = input.ref as string;
      const resolved = await resolveRefArg(ctx, ref);
      if (resolved.entity.kind !== "ac") {
        throw new ValidationError(
          `ac_delete expects an ac ref; got ${resolved.entity.kind}.`,
        );
      }
      const { memexId, doc, slugs, entity } = resolved;
      const ac = await deleteAc(memexId, entity.row.id);
      const acRef = buildChildRef(slugs, doc, { type: "acs", seq: ac.seq });
      if (ctx.verbose) {
        return `Deleted ref: ${acRef} (seq=${ac.seq}, kind=${ac.kind}) "${ac.statement}"`;
      }
      return `Deleted ref: ${acRef}`;
    },
  },

  // ── AC supersession (spec-566 t-2, dec-1 option C) ───────
  //
  // The price of changing a criterion's meaning. `ac(verb: "update")` above stays the free
  // call for polishing wording; these three are what a MATERIAL change costs — a
  // proposal a human accepts, in the same Drift Inbox queue standards proposals
  // already use. Every one of them is a `render_confirmation` act, never something
  // the agent completes on its own.
  {
    // spec-511 t-13: folded from propose_ac_supersession, accept_ac_supersession and
    // reject_ac_supersession (retired aliases). A tool of its own rather than verbs of
    // `ac`: their home is null, and one off-phase verb would drop `ac` from the in-app
    // creation surface.
    name: "ac_supersession",
    annotations: { title: "AC supersession", readOnlyHint: false, destructiveHint: false },
    description:
      "Reverse an acceptance criterion on the record, by verb. Every verb changes the record, and each is the user's decision.\n" +
      "  - **propose** (AC ref, decision_ref): the call to make when later work REVERSES a criterion, rather than rewriting it with `ac(verb: 'update')`. This changes NOTHING: the statement stays byte-identical and the verification verdict is untouched until a human accepts. The superseding decision (`decision_ref`) is required — a reversal with no recorded reason is exactly what this verb exists to prevent — and the criterion's current text is not passed in: the server reads it, so the accept can tell whether the criterion moved underneath the proposal. Omit `proposed_statement` to retire a criterion with no replacement. " + CRITERION_PROPOSAL_CONSENT_RULE + "\n" +
      "  - **accept** (the proposal's comment ref): rewrites the criterion IN PLACE under the same handle — the proposed statement replaces the old one on the same `ac-N`, the prior statement stays on the accepted proposal, and the criterion reads unproven: only a tagged test that passes after the change proves it, and an earlier failure still counts. Its tests are already tagged to that handle, so no retag is needed: rerunning them proves the new statement, and any that still assert the old one need rewriting. A proposal with no replacement retires the criterion instead — statement PRESERVED verbatim, status set to superseded. All of it in one transaction. Takes the proposal's comment ref and nothing else, so what lands is exactly what was reviewed. REFUSES, naming the current text, if the criterion changed after the proposal was written, and refuses a change a closed Spec makes under its own decision until the Spec is reopened. Anyone in the Memex can accept. A change filed under ANOTHER Spec's decision needs only that decision to still be resolved; it applies even if the criterion's Spec is closed, which stays closed.\n" +
      "  - **reject** (the proposal's comment ref): the criterion is untouched; only the proposal closes, resolved 'rejected'.\n" +
      "  - **apply** (AC ref, decision_ref): propose and accept in ONE call and one transaction, for a decision on the criterion's OWN Spec. That decision must exist but need not be resolved, and apply never records one for you: name it. It leaves the same record as propose then accept (the proposal with the before and after text, resolved 'accepted') and refuses wherever either would. For a decision on another Spec, use propose then accept.",
    schema: {
      verb: z.enum(["propose", "accept", "reject", "apply"]).describe("propose | accept | reject | apply."),
      ref: z
        .string()
        .describe(
          "propose / apply: canonical ref to the criterion, e.g. `<ns>/<mx>/specs/spec-N/acs/ac-N`. accept / reject: canonical ref to the proposal comment, e.g. `<ns>/<mx>/specs/spec-N/comments/c-N`. NOT a UUID.",
        ),
      decision_ref: z
        .string()
        .optional()
        .describe(
          "propose / apply (required): canonical ref to the superseding decision, e.g. `<ns>/<mx>/specs/spec-N/decisions/dec-M`. For propose it may belong to another Spec in the same Memex once it is resolved; the criterion's Spec is not reopened. For apply it must be on the criterion's own Spec, resolved or not. NOT a UUID.",
        ),
      proposed_statement: z
        .string()
        .optional()
        .describe("propose / apply: the replacement statement, rewritten in place on accept (at once on apply). Omit to retire the criterion with no replacement."),
      rationale: z.string().optional().describe("propose / apply: why the criterion is being reversed."),
      reason: z
        .string()
        .optional()
        .describe(
          `propose (required) / apply: ONE plain sentence saying why the criterion should change, as a person ` +
            `reads it on the Inbox row. No handles, no markdown, at most ${DRIFT_REASON_MAX} characters.`,
        ),
      verbose: VERBOSE_FIELD,
    },
    async handler(input, ctx) {
      return runVerb("ac_supersession", SUPERSESSION_VERBS, input, ctx);
    },
  },

  // ── Task CRUD ────────────────────────────────────────────
];

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `get_ac` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const acContentView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "ac") {
      throw new ValidationError(
        `get_ac expects an ac ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs, entity } = resolved;
    const ac = entity.row;
    const acRef = buildChildRef(slugs, doc, { type: "acs", seq: ac.seq });

    // spec-127 ac-6: when this AC is held red, name the pinning identifier(s)
    // and point to the ref-keyed retire path, so an agent inspecting an AC it
    // just broke by renaming a test discovers and clears its own orphan. The
    // digest read is best-effort — a miss never fails get_ac.
    let orphanHint = "";
    try {
      const digest = await listTestEventDigestForAc(memexId, ac.id);
      const pinning = digest.filter((d) => d.pinning);
      if (pinning.length > 0) {
        const ids = pinning
          .map((d) => `"${d.testIdentifier === "" ? "(no identifier)" : d.testIdentifier}"`)
          .join(", ");
        orphanHint =
          `\n⚠ This AC reads failing — pinned by ${ids}. If a pinning test was renamed/deleted in the codebase, ` +
          `it's an orphan: retire it with \`ac_discontinue_events(ref="${acRef}", test_identifier=…)\` ` +
          `(inspect with \`get({ ref: "${acRef}", view: 'tests' })\`). See \`get_information(topic='orphaned-test-events')\`.`;
      }
    } catch {
      // Best-effort.
    }

    // spec-600 ac-1: the hand acceptance the web card shows.
    const accepted = ac.acceptedAt ? ` · ${acceptanceLabel(ac)}` : "";
    if (ctx.verbose) {
      return `ref: ${acRef} (seq=${ac.seq}, kind=${ac.kind}, status=${ac.status}): "${ac.statement}"${accepted}${orphanHint}`;
    }
    return `ref: ${acRef} [${ac.kind}, ${ac.status}] "${ac.statement}"${accepted}${orphanHint}`;
  },
};

/** spec-511 t-15 (dec-11): the read `get(ref, view)` delegates to — formerly the
 *  `get_test_matrix` tool, now a retired alias of `get`. Unchanged, so the view returns
 *  exactly what the tool did. */
export const testsView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const resolved = await resolveRefArg(ctx, ref);
    if (resolved.entity.kind !== "ac") {
      throw new ValidationError(
        `get_test_matrix expects an ac ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs, entity } = resolved;
    const acRef = buildChildRef(slugs, doc, { type: "acs", seq: entity.row.seq });
    const rows = await listTestEventDigestForAc(memexId, entity.row.id);
    if (rows.length === 0) {
      return `ref: ${acRef}\nNo test events recorded for this AC yet.`;
    }
    const lines = rows.map((r) => {
      const id = r.testIdentifier === "" ? "(no identifier)" : r.testIdentifier;
      const status = r.hidden ? "retired" : (r.latestStatus ?? "—");
      const last = r.latestRunAt ? r.latestRunAt.toISOString() : "—";
      const flags: string[] = [];
      if (r.pinning) flags.push("PINNING red");
      if (r.hidden) flags.push("retired (hidden)");
      const flagStr = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
      return `- ${id} — latest ${status}, ${r.count} emission${r.count === 1 ? "" : "s"}, last ${last}${flagStr}`;
    });
    return `ref: ${acRef}\n${lines.join("\n")}`;
  },
};

/** spec-511 t-15 (dec-12): list(of: "acs") — was list_acs. */
export const acsListView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    const kind = input.kind as AcKind | undefined;
    const status = input.status as AcStatus | undefined;

    const resolved = await resolveRefArg(ctx, ref);
    if (!isDocLikeKind(resolved.entity.kind)) {
      throw new ValidationError(
        `list(of: "acs") expects a doc-level (Spec) ref; got ${resolved.entity.kind}.`,
      );
    }
    const { memexId, doc, slugs } = resolved;

    // Use the verification-enriched service so every row carries its
    // test count + derived state. Filtering is client-side because the
    // service signature doesn't accept filters — the row set is tiny
    // (rarely > 50 ACs per Spec) so the JS pass is negligible.
    const allRows: AcWithVerification[] =
      await listAcsForBriefWithVerification(memexId, doc.id);
    let rows = allRows;
    if (kind) rows = rows.filter((r) => r.ac.kind === kind);
    if (status) rows = rows.filter((r) => r.ac.status === status);

    if (rows.length === 0) {
      return `No ACs on ${slugs.namespace}/${slugs.memex}/specs/${doc.handle} matching the filter.`;
    }

    // spec-207 ac-3 — a kind/status filter shrinks `rows`; surface how many
    // active ACs it hides so a filtered view can't silently understate the
    // gap. Counted over the active set on both sides (proposed/superseded ACs
    // aren't part of the "is this done?" signal).
    const filterActive = Boolean(kind || status);
    const hiddenByFilter = filterActive
      ? allRows.filter((r) => r.ac.status === "active").length -
        rows.filter((r) => r.ac.status === "active").length
      : 0;

    // Aggregate header — the coverage gap is the action signal. The agent
    // enumerates ACs constantly during build; spec-207 dec-1 routes the
    // headline through the shared `formatAcCoverageSummary` so it leads with
    // the not-verified gap (and the filter-hiding warning) instead of a
    // self-flattering "verified (of covered)" trophy.
    // spec-566 dec-2 — the breakdown counts the SAME population the headline
    // does, or the superseded criterion the headline just excluded reappears
    // one line down as an UNTESTED gap, and the response contradicts itself
    // inside a single payload (ac-13).
    const live = rows.filter((r) => isLiveAcStatus(r.ac.status));
    // spec-600 ac-1 — "untested" is the derived state, not "no tagged tests": a
    // test-less criterion a person accepted by hand reads `accepted`, and
    // counting it here contradicted the headline, which already excluded it.
    const untested = live.filter((r) => r.verificationState === "untested").length;
    const accepted = live.filter((r) => r.verificationState === "accepted").length;
    const verified = live.filter((r) => r.verificationState === "verified").length;
    const failing = live.filter((r) => r.verificationState === "failing").length;
    const stale = live.filter((r) => r.verificationState === "stale").length;

    // spec-566 dec-2 — the superseded tally is counted over `allRows`, never
    // over the filtered set. `list_acs({ status: 'active' })` is the query an
    // agent runs to ask "is this Spec done?", and it is precisely the one that
    // would otherwise show a clean 100% with the retirement nowhere in sight.
    const supersededTotal = allRows.filter((r) => r.ac.status === "superseded").length;
    // dec-7 (ac-22): and the override count, on the same line, from the same
    // source every other coverage surface reads.
    const overrides = (await countGateOverridesForBriefs(memexId, [doc.id])).get(doc.id) ?? 0;
    const summary = formatAcCoverageSummary(rows, { hiddenByFilter, supersededTotal, overrides });
    // Full state distribution stays below the headline as a breakdown.
    const breakdown: string[] = [];
    if (verified > 0) breakdown.push(`${verified} verified`);
    if (accepted > 0) breakdown.push(`${accepted} accepted`);
    if (failing > 0) breakdown.push(`${failing} failing`);
    if (stale > 0) breakdown.push(`${stale} stale`);
    if (untested > 0) breakdown.push(`${untested} UNTESTED`);

    // Decision-coverage line — mirrors the test-coverage signal one level
    // up: "how many resolved decisions have at least one implementation
    // AC?" A resolved decision without an implementation AC is a
    // commitment without a verification path; see guidance topic
    // `decisions-need-acs`. Best-effort — fails silently if the helper
    // throws so list_acs stays usable even if the join breaks.
    let decisionLine = "";
    try {
      const decCoverage = await listResolvedDecisionImplAcCoverage(
        memexId,
        doc.id,
      );
      if (decCoverage.length > 0) {
        const withAc = decCoverage.filter(
          (c) => c.implementationAcCount > 0,
        ).length;
        const nakedHandles = decCoverage
          .filter((c) => c.implementationAcCount === 0)
          .map((c) => c.decisionHandle);
        const naked = nakedHandles.length;
        decisionLine = `\n${decCoverage.length} resolved decision${decCoverage.length === 1 ? "" : "s"} · ${withAc}/${decCoverage.length} with implementation ACs`;
        if (naked > 0) {
          decisionLine += ` (NAKED: ${nakedHandles.join(", ")})`;
        }
      }
    } catch {
      // Best-effort.
    }

    const header = `${summary}\nBreakdown: ${breakdown.join(", ")}${decisionLine}`;

    // Per-row line — surfaces the AC's tagged-test count so the gap is
    // visible per AC, not just in the aggregate. UNTESTED is uppercase
    // so it pops in the agent's context. spec-600 ac-1: an accepted criterion
    // names who accepted it and when, as the web card does.
    const lines = rows.map((r) => {
      const acRef = buildChildRef(slugs, doc, { type: "acs", seq: r.ac.seq });
      const state =
        r.verificationState === "accepted"
          ? acceptanceLabel(r.ac)
          : r.verificationState === "untested"
            ? "UNTESTED"
            : r.verificationState;
      const testStatus = `${r.tests.length} test${r.tests.length === 1 ? "" : "s"} · ${state}`;
      // spec-583 t-13 (ac-29): a criterion revised from another Spec names who did it.
      const cause = r.revision?.crossSpecCause;
      const revisedBy = cause ? ` · revised by ${cause.specHandle}/${cause.decisionHandle}` : "";
      return `- ref: ${acRef} [${r.ac.kind}, ${r.ac.status}] (${testStatus}${revisedBy}) "${r.ac.statement}"`;
    });

    // Tail nudges: surface the two action signals when present —
    //   1. tests-missing: untested ACs need tagged tests
    //   2. ACs-missing-from-decisions: resolved decisions without
    //      implementation ACs are commitments without a verification path
    // Both cite their respective guidance topic so the agent can ground
    // the rule before acting.
    const tailParts: string[] = [];
    if (untested > 0) {
      tailParts.push(
        `${untested} AC${untested === 1 ? " is" : "s are"} untested. ` +
          `If you're in build / verify, write tagged tests for these before declaring any task done. ` +
          `See get_information(topic='test-coverage') for the discipline.`,
      );
    }
    try {
      const decCoverage = await listResolvedDecisionImplAcCoverage(
        memexId,
        doc.id,
      );
      const naked = decCoverage.filter((c) => c.implementationAcCount === 0);
      if (naked.length > 0) {
        const handles = naked.map((c) => c.decisionHandle).join(", ");
        tailParts.push(
          `${naked.length} resolved decision${naked.length === 1 ? "" : "s"} (${handles}) ${naked.length === 1 ? "has" : "have"} no implementation AC. ` +
            `Author at least one via \`ac({verb: 'create', kind:'implementation', parent_decision_ref:'<dec-ref>', ...})\` before specify→build. ` +
            `See \`get_information(topic='decisions-need-acs')\` for the discipline.`,
        );
      }
    } catch {
      // Best-effort.
    }

    // spec-127 ac-6: orphan awareness. For every FAILING AC, name the
    // test_identifier(s) pinning it red and point to the ref-keyed retire
    // path — so an agent that just renamed/deleted a tagged test discovers
    // and clears its own orphan in-flow. We do NOT claim these ARE orphans
    // (the server can't tell "renamed away" from "failed for real"); we
    // surface the candidates + the affordance and leave the judgement to the
    // actor who knows the codebase (dec-1).
    const failingRows = rows.filter((r) => r.verificationState === "failing");
    if (failingRows.length > 0) {
      const pinLines = failingRows.map((r) => {
        const acRef = buildChildRef(slugs, doc, { type: "acs", seq: r.ac.seq });
        const ids = r.tests
          .filter((t) => t.latestStatus === "fail" || t.latestStatus === "error")
          .map((t) => `"${t.testIdentifier ?? "(no identifier)"}"`);
        return `- ${acRef} pinned by ${ids.join(", ")}`;
      });
      tailParts.push(
        `${failingRows.length} failing AC${failingRows.length === 1 ? "" : "s"} — if a pinning test was renamed/deleted in the codebase, ` +
          `it's an orphan: retire it with \`ac_discontinue_events(ref, test_identifier)\` (inspect first with \`get({ ref, view: 'tests' })\`). ` +
          `See \`get_information(topic='orphaned-test-events')\`.\n${pinLines.join("\n")}`,
      );
    }
    const tail = tailParts.length > 0 ? `\n\n${tailParts.join("\n\n")}` : "";

    return `${header}\n\n${lines.join("\n")}${tail}`;
  },
};
