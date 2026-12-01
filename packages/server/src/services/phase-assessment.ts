import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, isNull, gt, inArray, ne } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, decisions, tasks, docComments, docSections, issues, acs } from "../db/schema.js";
import type { Decision, Task, DocSection } from "../db/schema.js";
import {
  listResolvedDecisionImplAcCoverage,
  listAcsForBriefWithVerification,
  auditCiEmissionForBrief,
  STALE_THRESHOLD_DAYS,
  type VerificationState,
} from "./acs.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { assessCommentsStatus, type CommentsStatus } from "./comment-assessment.js";
import { getReadyTasks } from "./tasks.js";
import { parsePhaseDescriptions } from "../mcp/phase-descriptions.js";
import { listOrgScaffoldAdditionsCached } from "./scaffold-additions-cache.js";
import { filterOrgBlocksForMemex } from "./scaffold-additions.js";
import { orgIdForMemex } from "./shared/memex-ownership.js";
import { hasPauseOverride, latestPauseByDoc, type PauseInfo } from "./spec-pause.js";
import {
  BASE_SCAFFOLD,
  SPEC_SHAPE_MISSING_LENS_WARNING,
  renderPausedAssessNudge,
  renderPausedProceedingAssessNudge,
  computeSpecReadiness,
  type AcStatusForReadiness,
  toRubric,
  timeAgo,
  type SpecPhase,
  type SpecReadiness,
  type GuidanceBlock,
  type Transition,
} from "@memex/shared";

// Doc-12 t-3 — deterministic readiness assessment for a Spec phase transition.
//
// The agent calls assess_phase_transition before driving update_doc_status forward
// on a Spec. The server returns a fact sheet (no LLM) and the rubric markdown
// for the target phase; the agent walks the rubric against the facts and tells
// the human whether to proceed.

export type PhaseTarget = "specify" | "build" | "verify" | "done";

const PHASE_TARGETS: readonly PhaseTarget[] = ["specify", "build", "verify", "done"] as const;

export function isPhaseTarget(value: unknown): value is PhaseTarget {
  return typeof value === "string" && (PHASE_TARGETS as readonly string[]).includes(value);
}

/**
 * Agent's self-classification of code-grounding for the Spec's resolved
 * decisions, applicable only to the specify→build transition (doc-27).
 *
 * - `not_applicable`: Spec's scope is not code-touching.
 * - `verified`: Resolved decisions have been verified against current source.
 * - `not_verified`: Either code-touching but not verified, or unsure.
 */
export type CodeGrounding = "not_applicable" | "verified" | "not_verified";

const CODE_GROUNDING_VALUES: readonly CodeGrounding[] = [
  "not_applicable",
  "verified",
  "not_verified",
] as const;

export function isCodeGrounding(value: unknown): value is CodeGrounding {
  return typeof value === "string" && (CODE_GROUNDING_VALUES as readonly string[]).includes(value);
}

// Loaded once at module init — mirrors the path-resolution pattern in
// `mcp/formatters.ts` and `agent/system-prompt.ts`.
const __phaseAssessmentDirname = dirname(fileURLToPath(import.meta.url));
const PHASES_DIR = resolve(__phaseAssessmentDirname, "..", "agent", "phases");

// b-33 follow-up: cross-phase code-grounding prompts (doc-27) live in
// `phases/_base/code-grounding.md`. One file, four sections, parsed via the
// shared `parsePhaseDescriptions` helper (`## key` headers). Exported symbol
// names `CODE_GROUNDING_PROMPT` / `CODE_GROUNDING_NUDGE` are preserved so
// downstream importers and tests keep working.
const CODE_GROUNDING_SECTIONS = parsePhaseDescriptions(
  readFileSync(resolve(PHASES_DIR, "_base", "code-grounding.md"), "utf8"),
);

/**
 * Verbatim prompt the agent reads on its first `assess_brief({target:'build'})`
 * call. Surfaced under a `## Code grounding` section in `formatPhaseAssessment`
 * when `codeGrounding` is undefined. The agent calls assess_brief a second
 * time with one of the three classifications.
 */
export const CODE_GROUNDING_PROMPT = CODE_GROUNDING_SECTIONS["prompt"];

const CODE_GROUNDING_NUDGE: Record<CodeGrounding, string> = {
  not_applicable: CODE_GROUNDING_SECTIONS["nudge:not_applicable"],
  verified: CODE_GROUNDING_SECTIONS["nudge:verified"],
  not_verified: CODE_GROUNDING_SECTIONS["nudge:not_verified"],
};

// spec-106 t-4 — specify→build missing-core-lens soft nudge (dec-1).
//
// The warning PROSE lives in `@memex/shared`'s `scaffold-data.ts`
// (`SPEC_SHAPE_MISSING_LENS_WARNING`) — the single owner of scaffold prompt
// prose per b-68 dec-6. The legacy `phases/<src>/transitions.md` home is
// retired and the drift-guard (ac-20a) rejects new `.md` under `phases/`. The
// detection LOGIC (below) stays in code; the `{lens}` placeholder is
// substituted with the human-readable name(s) of the missing lens.

/**
 * The CORE lenses std-18 says every Spec should carry. Overview is assumed
 * present (every Spec is created with one) and Operations is *adaptive* (added
 * only when the work earns it) — so neither is detected here. We check only the
 * two core lenses that under-shaped Specs routinely skip.
 *
 * Section types are free-text (dec-2), so detection is a SOFT, heuristic match:
 * case-insensitive substring against a label set drawn from (a) the canonical
 * section types a spec-shaped doc is born with (`approach`,
 * `implementation-surface`), and (b) the human-readable lens names and their
 * obvious synonyms. A hit on EITHER the section `type` or its `title` counts —
 * authors label sections however they like.
 */
const CORE_LENSES: readonly { name: string; matchers: readonly string[] }[] = [
  {
    name: "Design & UX",
    // Canonical type: `approach`. Synonyms cover the human labels and the
    // UI/UX surface words.
    matchers: ["design", "ux", "user experience", "approach"],
  },
  {
    name: "Architecture & Security",
    // Canonical type: `implementation-surface`. Synonyms cover the human
    // labels and the architecture/security surface words.
    matchers: ["architecture", "security", "implementation surface", "implementation-surface"],
  },
] as const;

/**
 * Heuristically detect which CORE lenses have no matching section. A lens is
 * "present" when any section's type or title (lower-cased) contains one of the
 * lens's matcher substrings. Returns the human-readable names of the lenses
 * with no matching section, in CORE_LENSES order. SOFT signal only — drives a
 * proceed-with-caveats warning (dec-1), never a hold.
 */
export function detectMissingCoreLenses(
  sections: readonly { sectionType: string; title: string | null }[],
): string[] {
  const haystacks = sections.map(
    (s) => `${s.sectionType} ${s.title ?? ""}`.toLowerCase(),
  );
  return CORE_LENSES.filter(
    (lens) => !haystacks.some((h) => lens.matchers.some((m) => h.includes(m))),
  ).map((lens) => lens.name);
}

// b-68 t-7: the legacy `RUBRIC_BY_TARGET` (which read
// `phases/<src>/transitions.md` at module init) is retired. The full transition
// rubric prose now lives as `TransitionRubric` records on
// `BASE_SCAFFOLD.transitions`, composed alongside any Org `{transition}`-targeted
// additions by `toRubric` and surfaced through the `rubricProse` field below.
// A transition with no base rubric and no Org additions composes to an empty string.
// (spec-664 retired the draft phase, so no forward move enters specify any more.)

// Recent-call cache for t-7's "no recent readiness review" nudge. Keyed by
// `${briefId}:${targetPhase}` → epoch-ms timestamp of the last assessment call.
//
// Module-level Map: this is process-local — fine for a single Cloud Run instance,
// and the soft-nudge degrades gracefully across instances (worst case: a nudge
// fires that didn't need to). If we ever need cross-instance recency we can swap
// for Redis or a DB column on documents.
const recentAssessments = new Map<string, number>();

function recencyKey(briefId: string, targetPhase: PhaseTarget): string {
  return `${briefId}:${targetPhase}`;
}

/** Returns true if assess_phase_transition was called for this (briefId, targetPhase) within the window. */
export function wasRecentlyAssessed(
  briefId: string,
  targetPhase: PhaseTarget,
  withinMs: number = 5 * 60 * 1000,
): boolean {
  const ts = recentAssessments.get(recencyKey(briefId, targetPhase));
  if (ts === undefined) return false;
  return Date.now() - ts < withinMs;
}

// Test-only escape hatch — clears the recency cache. Service tests need this
// so cross-test state doesn't leak; production never calls it.
export function _clearRecentAssessments(): void {
  recentAssessments.clear();
}

export interface DecisionFact {
  handle: string;
  title: string;
}

export interface ConsequenceCoverageFact {
  decisionHandle: string;
  decisionTitle: string;
  /** True when at least one section either references the decision (`dec-N`) or was updated after the decision was resolved. Best-effort. */
  hasConsequenceSection: boolean;
}

/**
 * Per-resolved-decision: does the decision have ≥1 child implementation AC
 * via `ac_parent_links` (parent_kind='decision', parent_id=this decision)?
 * Counts only implementation ACs whose own status is `active` — proposed /
 * rejected / superseded ACs don't satisfy the rule.
 *
 * Surfaced as a fact on the build-readiness rubric and as a `hold`-flavoured
 * nudge when any resolved decisions lack implementation ACs. A resolved
 * decision without an AC is a commitment without a verification path; see
 * `get_information(topic='decisions-need-acs')`.
 */
export interface DecisionAcCoverageFact {
  decisionHandle: string;
  decisionTitle: string;
  /** Count of `active` implementation ACs linked to this decision via `ac_parent_links`. */
  implementationAcCount: number;
}

/**
 * spec-120 ac-1 — AC verification roll-up for the fact sheet. Drawn from the
 * SAME `test_events` derivation `list_acs` uses (`listAcsForBriefWithVerification`
 * → `deriveVerificationState`), so the deterministic gate and `list_acs` can
 * never silently disagree. Counts cover only `active` ACs (matching the
 * `list_acs` default), and the `failing` / `stale` handles are surfaced inline
 * so the done-rubric hold signal can name them without a second tool call.
 */
export interface AcVerificationFact {
  /** Active ACs on this Spec (matches `list_acs` default scope). */
  totalActive: number;
  /** Active ACs with ≥1 tagged test event (any status). */
  covered: number;
  verified: number;
  failing: number;
  stale: number;
  untested: number;
  /** Manually accepted (spec-188) with no failing evidence. */
  accepted: number;
  /** Handles (`ac-N`) of every `failing` AC — the hold signals. */
  failingHandles: string[];
  /** Handles (`ac-N`) of every `stale` AC — also a hold signal at `done`. */
  staleHandles: string[];
  /**
   * spec-391 dec-4 (ac-10): handles (`ac-N`) of every VERIFIED AC whose latest
   * emission lacks CI provenance ("local-only" — the proof only ever ran on a
   * laptop). Advisory audit signal, surfaced at `done`; never a block.
   */
  localOnlyHandles: string[];
}

/**
 * spec-583 dec-6 A1 (ac-33): a criterion on ANOTHER Spec that this Spec revised in
 * place, under one of its decisions, and that no tagged test has re-proven since.
 * This Spec changed the behaviour, so it answers for the re-proof.
 */
export interface RevisedElsewhereFact {
  specHandle: string;
  acSeq: number;
  state: VerificationState;
}

export interface PhaseAssessment {
  briefId: string;
  specHandle: string;
  specTitle: string;
  currentPhase: string;
  targetPhase: PhaseTarget;
  /** Human-readable transition descriptor, e.g. "build → verify". */
  transition: string;
  /** A friendly note for a target that is not a forward move (specify — every
   *  Spec starts there since spec-664), else null. */
  rubricNote: string | null;
  /**
   * b-68 t-5 / t-7: the composed rubric prose for this forward transition —
   * `toRubric({dataset:BASE_SCAFFOLD, transition:target, orgBlocks})` output.
   * Base scaffold rubric first, then any Org `{transition}`-targeted enabled
   * blocks in `order`. Empty string when no base rubric exists (e.g. an
   * unsupported transition) and no Org blocks apply. Rendered as the
   * `## Rubric prose` section AFTER the deterministic fact sheet. b-68 t-7
   * retired the legacy `phases/<src>/transitions.md` files and the
   * `rubric: string | null` field that surfaced them — this composed prose
   * is now the single rubric source.
   */
  rubricProse: string;
  facts: {
    openDecisionsCount: number;
    openDecisions: DecisionFact[];
    incompleteTasksCount: number;
    readyTasksCount: number;
    blockedTasksCount: number;
    incompleteTasks: { handle: string; title: string; status: string; blocked: boolean }[];
    unresolvedDriftCount: number;
    unresolvedPlanRevisionCount: number;
    /**
     * spec-120 ac-3: total open (unresolved) comments whose target lives on
     * this Spec, plus the same figure broken down by `commentType`. The
     * breakdown lets a verifier distinguish hold-signals (review / question /
     * drift / plan_revision) from benign provenance notes (progress / plan)
     * inline, without a separate `list_comments` call. `openCommentsCount` is
     * the sum of `openCommentsByType` values.
     */
    openCommentsCount: number;
    openCommentsByType: Record<string, number>;
    /**
     * spec-120 ac-1: AC verification roll-up, derived from the same
     * `test_events` path `list_acs` uses so the gate and `list_acs` speak with
     * one voice. See `AcVerificationFact`.
     */
    acVerification: AcVerificationFact;
    /**
     * spec-112 t-8: count of Issues still in flight on this Spec (`open` +
     * `converted`). Drives the SOFT verify→done warning (ac-17). 0 when the Spec
     * has no open/converted Issues — every Issue resolved / wont_fix.
     */
    openIssuesCount: number;
    sections: { sectionType: string; title: string | null; updatedAt: Date }[];
    /** Per-resolved-decision: best-effort check that the narrative was updated since resolution. */
    resolvedDecisionCoverage: ConsequenceCoverageFact[];
    /** Per-resolved-decision: count of `active` child implementation ACs.
     *  Drives the "every resolved decision must have ≥1 implementation AC"
     *  rule at the specify→build gate. See guidance topic `decisions-need-acs`. */
    resolvedDecisionAcCoverage: DecisionAcCoverageFact[];
    /** spec-583 dec-6 A1: criteria this Spec revised on other Specs, not yet re-proven. Computed at verify/done only. */
    revisedElsewhereUnproven: RevisedElsewhereFact[];
    /**
     * spec-589 t-6 (ac-18, dec-5): the Spec's open pause — who, when (the latest
     * `paused` row) and why — or null when it is not paused. Read only when the
     * Spec's own `pausedAt` is set, so an unpaused Spec costs no query [std-39].
     * `callerProceeded`: the caller has proceeded past THIS pause (dec-1), so the
     * nudge says so instead of asking again. False when no caller is named.
     */
    paused: PausedFact | null;
  };
  /**
   * Cross-surface "outstanding work" view — same data the React UI uses to
   * gate the phase dropdown. Sourced from `@memex/shared/spec-readiness`
   * so MCP nudges and React UI dialogs speak with one voice.
   */
  readiness: SpecReadiness;
  nudges: string[];
  /**
   * Code-grounding self-classification provided by the agent for the
   * specify→build transition (doc-27). `undefined` means the agent has not yet
   * answered the prompt; `formatPhaseAssessment` renders the prompt in a
   * dedicated `## Code grounding` section in that case. Always `undefined`
   * for targets other than `build`.
   */
  codeGrounding?: CodeGrounding;
  /**
   * True when `target === 'build'` and the agent has not yet supplied a
   * `codeGrounding` value. `formatPhaseAssessment` uses this to render the
   * verbatim prompt under `## Code grounding`.
   */
  codeGroundingPromptPending?: boolean;
  /**
   * spec-409 (dec-6, ac-13): the specify→build code-grounding gate verdict,
   * read from the PERSISTED `grounded_in_code` flag (dec-5/ac-12) rather than a
   * throwaway self-classification:
   *   - `grounded`        — flag set and not stale; gate passes.
   *   - `stale`           — grounded, but a decision/AC changed since (dec-4); re-ground.
   *   - `not_applicable`  — agent declared the scope non-code-touching (an override path).
   *   - `override`        — agent chose to proceed ungrounded (`not_verified`); attributed.
   *   - `blocked`         — ungrounded and no override supplied; gate not satisfied.
   * Advisory per dec-6 ("enforcement lives in the rubric") — it never hard-blocks
   * the transition, it makes the gate state visible and attributable. Always
   * `undefined` for targets other than `build`.
   */
  groundingGate?: "grounded" | "stale" | "not_applicable" | "override" | "blocked";
  /**
   * spec-259 t-3: the open-comment survey for this Spec (anchor-kind grouping +
   * per-comment WHO/WHEN), populated ONLY on the specify→build transition so
   * `formatPhaseAssessment` can render an enriched "## Open comments" block
   * (grouped by anchor kind, oldest age per group, per-comment author + age +
   * anchor + snippet) without a second DB call. `undefined` for other targets,
   * keeping their fact sheet counts-only. The render is purely a function of
   * this snapshot, so the formatter stays DB-free and unit-testable.
   */
  openCommentsDetail?: CommentsStatus;
}

// spec-120 ac-3: open-comments on a Spec, both as a total AND broken down by
// `commentType`. Counts every unresolved comment whose target (section /
// decision / task) lives on this Spec. One query; the by-type map lets the
// fact sheet distinguish hold-signals from provenance notes inline.
async function breakdownOpenCommentsOnSpec(
  memexId: string,
  sectionIdSet: Set<string>,
  decisionIdSet: Set<string>,
  taskIdSet: Set<string>,
): Promise<{ total: number; byType: Record<string, number> }> {
  const open = await db.query.docComments.findMany({
    where: and(
      eq(docComments.memexId, memexId),
      isNull(docComments.resolvedAt),
    ),
  });
  const onSpec = open.filter(
    (c) =>
      (c.sectionId !== null && sectionIdSet.has(c.sectionId)) ||
      (c.decisionId !== null && decisionIdSet.has(c.decisionId)) ||
      (c.taskId !== null && taskIdSet.has(c.taskId)),
  );
  const byType: Record<string, number> = {};
  for (const c of onSpec) {
    byType[c.commentType] = (byType[c.commentType] ?? 0) + 1;
  }
  return { total: onSpec.length, byType };
}

// Open-comments count used by the shared readiness computation. Counts every
// unresolved comment whose target lives on the Spec, regardless of type — a
// thin wrapper over `breakdownOpenCommentsOnSpec` so the total and the by-type
// view derive from a single query path.
async function countOpenCommentsOnSpec(
  memexId: string,
  sectionIdSet: Set<string>,
  decisionIdSet: Set<string>,
  taskIdSet: Set<string>,
): Promise<number> {
  const { total } = await breakdownOpenCommentsOnSpec(
    memexId,
    sectionIdSet,
    decisionIdSet,
    taskIdSet,
  );
  return total;
}

// spec-120 ac-1: AC verification roll-up for a single Spec, computed through
/**
 * spec-569 dec-1. The narrative-freshness view of this Spec's criteria: the
 * three columns the shared predicate needs, nothing more. Two consumers, both
 * in this file, so it stays local [per std-51].
 */
async function loadAcsForReadiness(memexId: string, briefId: string) {
  const rows = await db
    .select({
      id: acs.id,
      status: acs.status,
      updatedAt: acs.updatedAt,
      statementChangedAt: acs.statementChangedAt,
    })
    .from(acs)
    .where(and(eq(acs.briefId, briefId), eq(acs.memexId, memexId)));
  return rows.map((r) => ({
    id: r.id,
    status: r.status as AcStatusForReadiness,
    updatedAt: r.updatedAt,
    statementChangedAt: r.statementChangedAt,
  }));
}

// `listAcsForBriefWithVerification` — the EXACT path `list_acs` uses — so the
// gate's counts and `list_acs` derive from one `deriveVerificationState` call
// and can never silently disagree. Scoped to `active` ACs to match the
// `list_acs` default; failing / stale handles are collected for the hold signal.
async function summarizeAcVerification(
  memexId: string,
  briefId: string,
): Promise<AcVerificationFact> {
  const rows = (await listAcsForBriefWithVerification(memexId, briefId)).filter(
    (r) => r.ac.status === "active",
  );
  const fact: AcVerificationFact = {
    totalActive: rows.length,
    covered: 0,
    verified: 0,
    failing: 0,
    stale: 0,
    untested: 0,
    accepted: 0,
    failingHandles: [],
    staleHandles: [],
    localOnlyHandles: [],
  };
  for (const r of rows) {
    if (r.tests.length > 0) fact.covered += 1;
    const handle = `ac-${r.ac.seq}`;
    switch (r.verificationState) {
      case "verified":
        fact.verified += 1;
        break;
      case "failing":
        fact.failing += 1;
        fact.failingHandles.push(handle);
        break;
      case "stale":
        fact.stale += 1;
        fact.staleHandles.push(handle);
        break;
      case "untested":
        fact.untested += 1;
        break;
      case "accepted":
        fact.accepted += 1;
        break;
    }
  }
  // spec-391 dec-4 (ac-10): the CI-emission audit — verified ACs whose latest
  // emission is local-only. Derived through the same listAcsForBriefWithVerification
  // path, so it can never name an AC the badge doesn't show as verified.
  const localOnly = await auditCiEmissionForBrief(memexId, briefId);
  fact.localOnlyHandles = localOnly.map((r) => r.handle);
  return fact;
}

// spec-112 t-8 — count the Issues that are still in flight on a Spec:
// `open` (the bug/todo isn't fixed) + `converted` (its satisfying Task hasn't
// proven green). `resolved` / `wont_fix` Issues are settled and don't count.
// Drives the SOFT verify→done warning (ac-17) on both the phase-assessment
// fact sheet and the shared readiness computation (ac-5). Tenancy-scoped by
// memexId + docId so a stranger's Issues never leak in (std-7).
async function countOpenIssuesOnSpec(memexId: string, docId: string): Promise<number> {
  const rows = await db
    .select({ status: issues.status })
    .from(issues)
    .where(and(eq(issues.memexId, memexId), eq(issues.docId, docId)));
  return rows.filter((r) => r.status === "open" || r.status === "converted").length;
}

/**
 * Cross-surface readiness helper — shapes the inputs `update_doc_status` /
 * `publish_brief` need from the shared module without duplicating the rule
 * itself. Returns the same `BriefReadiness` shape consumed by the React
 * UI's PhaseDropdown.
 */
export async function computeReadinessForSpec(
  memexId: string,
  briefId: string,
  currentPhase: SpecPhase,
): Promise<SpecReadiness> {
  const allDecisions: Decision[] = await db
    .select()
    .from(decisions)
    .where(and(eq(decisions.docId, briefId), eq(decisions.memexId, memexId)));

  const allSections: DocSection[] = await db
    .select()
    .from(docSections)
    .where(eq(docSections.docId, briefId));
  const allTasks: Task[] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.docId, briefId), eq(tasks.memexId, memexId)));

  const sectionIdSet = new Set(allSections.map((s) => s.id));
  const decisionIdSet = new Set(allDecisions.map((d) => d.id));
  const taskIdSet = new Set(allTasks.map((t) => t.id));

  const openCommentCount = await countOpenCommentsOnSpec(
    memexId,
    sectionIdSet,
    decisionIdSet,
    taskIdSet,
  );

  const spec = await db.query.documents.findFirst({
    where: and(eq(documents.id, briefId), eq(documents.memexId, memexId)),
  });

  const openIssueCount = await countOpenIssuesOnSpec(memexId, briefId);
  const acsForReadiness = await loadAcsForReadiness(memexId, briefId);

  return computeSpecReadiness({
    currentPhase,
    decisions: allDecisions.map((d) => ({
      id: d.id,
      createdAt: d.createdAt,
      resolvedAt: d.resolvedAt,
      status: d.status as 'open' | 'resolved' | 'candidate' | 'rejected',
    })),
    openCommentCount,
    narrativeLastConsolidatedAt: spec?.narrativeLastConsolidatedAt ?? null,
    acs: acsForReadiness,
    openIssueCount,
  });
}

// ════════════════════════════════════════════════════════════════════════
// sol-5 (spec-368): per-rule readiness nudges
// ════════════════════════════════════════════════════════════════════════
// `assessPhaseTransition` used to inline every readiness-nudge rule in one
// ~366-LOC function. Each rule is now a small, pure predicate over the facts it
// needs, returning the nudge line(s) it contributes (empty when the rule
// doesn't fire). The orchestrator below composes them in the SAME order so the
// emitted `nudges` array is byte-identical. None of these read the DB — they
// operate on data the orchestrator already gathered.

/** Forward transition with unresolved decisions is risky (any non-specify target). */
function nudgeOpenDecisions(openCount: number, targetPhase: PhaseTarget): string[] {
  if (openCount > 0 && targetPhase !== "specify") {
    return [
      `There are ${openCount} open decision${openCount === 1 ? "" : "s"}. Forward transition is risky.`,
    ];
  }
  return [];
}

/** verify usually waits until all tasks are complete. */
function nudgeIncompleteTasks(incompleteCount: number, targetPhase: PhaseTarget): string[] {
  if (incompleteCount > 0 && targetPhase === "verify") {
    return [
      `There are ${incompleteCount} incomplete task${incompleteCount === 1 ? "" : "s"}; verify usually waits until all tasks are complete.`,
    ];
  }
  return [];
}

/** Unresolved drift comments on this Spec — resolve in the verify pass. */
function nudgeVerifyDrift(driftCount: number, targetPhase: PhaseTarget): string[] {
  if (driftCount > 0 && targetPhase === "verify") {
    return [
      `Unresolved drift comment${driftCount === 1 ? "" : "s"} — consider resolving them in the verify pass.`,
    ];
  }
  return [];
}

// spec-112 t-8: verify→done soft warning for in-flight Issues (ac-17). Closing
// a Spec while Issues are still `open` (the bug/todo isn't fixed) or
// `converted` (its satisfying Task hasn't proven green) means the Spec claims
// done while work it owns is unresolved. SOFT only — it adds a nudge that NAMES
// the count but never holds the transition (update_doc({status:'done'}) still
// succeeds, ac-18). When every Issue is resolved / wont_fix (or there are none)
// openIssuesCount is 0 and no warning fires.
function nudgeOpenIssuesAtDone(openIssuesCount: number, targetPhase: PhaseTarget): string[] {
  if (openIssuesCount > 0 && targetPhase === "done") {
    return [
      `There ${openIssuesCount === 1 ? "is" : "are"} ${openIssuesCount} open or converted Issue${openIssuesCount === 1 ? "" : "s"} on this Spec. ` +
        `Closing it to 'done' leaves that work unresolved — resolve, convert, or mark them wont_fix first, or close anyway if intentional.`,
    ];
  }
  return [];
}

// spec-120 ac-2: failing / stale AC hold signal on the verify→done gate.
// Mirrors how open drift is surfaced — an explicit warning line that NAMES
// the offending AC handles, drawn from the same `test_events` derivation
// `list_acs` uses. Closing a Spec to 'done' while a tagged test is emitting
// `fail`, or while a once-passing AC has gone `stale` (>7d), means the gate
// would otherwise read clean while an acceptance criterion is unmet — exactly
// the gap spec-116's dry-runs surfaced. SOFT (a nudge, not a hard gate),
// consistent with the other done-phase warnings. A stale AC is named but said not
// to block: its tests passed, only the evidence is old (spec-578 ac-55, PO 2026-10-05),
// so the web gate and this rubric tell the same story.
function nudgeAcVerificationAtDone(
  acVerification: AcVerificationFact,
  targetPhase: PhaseTarget,
): string[] {
  if (targetPhase !== "done") return [];
  const out: string[] = [];
  const { failing, stale, failingHandles, staleHandles } = acVerification;
  if (failing > 0) {
    out.push(
      `${failing} acceptance criteri${failing === 1 ? "on is" : "a are"} FAILING (${failingHandles.join(", ")}). ` +
        `A clean done gate would otherwise hide this — fix the code or the test so the tagged test passes before closing to 'done'.`,
    );
  }
  if (stale > 0) {
    out.push(
      `${stale} acceptance criteri${stale === 1 ? "on is" : "a are"} STALE (${staleHandles.join(", ")}) — last passing run is older than ${STALE_THRESHOLD_DAYS} days. ` +
        `This does not block 'done': their tests passed, the evidence is only old (spec-578 ac-55). Re-run the tagged tests if you want fresh evidence.`,
    );
  }
  // spec-391 dec-4 (ac-10): the CI-emission audit — "stale = local-only".
  const localOnly = acVerification.localOnlyHandles;
  if (localOnly.length > 0) {
    out.push(
      `${localOnly.length} verified acceptance criteri${localOnly.length === 1 ? "on's" : "a'"} latest emission came from a laptop, not CI ` +
        `(${localOnly.join(", ")}) — no run_id / CI metadata. "Verified" here rests on a local-only run the deploy signal can't trust. ` +
        `Re-run the tagged test in CI (with MEMEX_EMIT_KEY set) to refresh provenance. Advisory — this does not block 'done'.`,
    );
  }
  return out;
}

// Decisions-need-ACs gate: any resolved decision on the specify→build path that
// lacks an active implementation AC is a hold-flavoured signal. Lists the
// offending decisions inline so the agent can author the missing ACs without
// a second tool call. Same firmness as open-decisions check — the resulting
// nudge feeds the rubric's hold-on-naked-decisions verdict.
function nudgeNakedDecisions(
  resolvedDecisionAcCoverage: DecisionAcCoverageFact[],
  targetPhase: PhaseTarget,
): string[] {
  if (targetPhase !== "build") return [];
  const naked = resolvedDecisionAcCoverage.filter((c) => c.implementationAcCount === 0);
  if (naked.length === 0) return [];
  const handles = naked.map((c) => c.decisionHandle).join(", ");
  return [
    `Resolved decisions without implementation ACs: ${handles}. ` +
      `Specify→build is a hold until each has ≥1 active implementation AC linked via ` +
      `\`ac({ verb: "create", kind: 'implementation', parent_decision_ref: '<dec-ref>', ... })\`. ` +
      `See \`get_information(topic='decisions-need-acs')\`.`,
  ];
}

// spec-106 t-4: missing-core-lens soft nudge (dec-1). On the specify→build
// transition only, inspect the Spec's section types/titles; if a CORE lens
// (Design & UX, Architecture & Security) has no matching section, surface a
// warning that NAMES the missing lens. SOFT signal — adds a warning to the
// fact sheet/nudges but does NOT introduce a transition block. The verdict for
// a missing-lens-only Spec stays proceed-with-caveats, never 'hold'.
function nudgeMissingCoreLenses(
  sectionRows: readonly { sectionType: string; title: string | null }[],
  targetPhase: PhaseTarget,
): string[] {
  if (targetPhase !== "build") return [];
  const missingLenses = detectMissingCoreLenses(sectionRows);
  if (missingLenses.length === 0) return [];
  return [SPEC_SHAPE_MISSING_LENS_WARNING.replace("{lens}", missingLenses.join(", "))];
}

// spec-259 t-3: open-comment SOFT nudge on the specify→build gate (ac-6).
// Advancing into build while comments are still open means unanswered
// questions / unresolved notes ride into execution unseen. SOFT only — names
// the count + oldest age but NEVER holds the transition (ac-11), mirroring the
// firmness of the open-Issues-at-done and missing-core-lens warnings, NOT the
// naked-decision hold. Fires only when open comments exist; 0 open → no nudge.
function nudgeOpenCommentsAtBuild(
  openCommentsDetail: CommentsStatus | undefined,
  targetPhase: PhaseTarget,
): string[] {
  if (targetPhase !== "build" || !openCommentsDetail || openCommentsDetail.totalOpen === 0) {
    return [];
  }
  const n = openCommentsDetail.totalOpen;
  const oldest = openCommentsDetail.comments[0]?.createdAt ?? null;
  const oldestAge = oldest ? timeAgo(oldest) : "unknown age";
  return [
    `There ${n === 1 ? "is" : "are"} ${n} open comment${n === 1 ? "" : "s"} on this Spec ` +
      `(oldest ${oldestAge}). Walk the user through them before build — answer the questions, ` +
      `fold accepted notes into the narrative, and resolve them — or proceed if they're not blockers.`,
  ];
}

// spec-589 t-6 (ac-18, dec-1): a move into build, verify or done is work the
// workable gate holds back on a paused Spec, so the assessment asks first. A move
// into specify is not held back: it gets the fact, not the nudge. Leads the list,
// because until the user answers, nothing else on it can be acted on.
const PAUSE_HELD_TARGETS: ReadonlySet<PhaseTarget> = new Set(["build", "verify", "done"]);

// dec-1, in step with the header line (t-5): a caller who has proceeded past this
// pause already answered the ask, so they get a short note rather than the question.
function nudgePaused(paused: PausedFact | null, targetPhase: PhaseTarget): string[] {
  if (!paused || !PAUSE_HELD_TARGETS.has(targetPhase)) return [];
  return [
    paused.callerProceeded
      ? renderPausedProceedingAssessNudge(targetPhase)
      : renderPausedAssessNudge(targetPhase),
  ];
}

/** The pause as assess_spec reports it: the latest pause, plus whether the caller proceeded past it. */
export type PausedFact = PauseInfo & { readonly callerProceeded: boolean };

/** Who is asking for the assessment. Optional: without a caller nobody has proceeded. */
export interface AssessPhaseOptions {
  readonly userId?: string;
}

/**
 * The open pause on `spec`, or null. Made only when the row's own flag says it is
 * paused [std-39]: one batched latest-pause read and one indexed override check,
 * in parallel. Should the journal ever lack the row the flag implies, the fact
 * still reports the pause, with no name and no reason, rather than hiding it.
 */
async function openPauseOf(
  memexId: string,
  spec: { id: string; pausedAt: Date | null },
  userId: string | undefined,
): Promise<PausedFact | null> {
  if (!spec.pausedAt) return null;
  const [latest, callerProceeded] = await Promise.all([
    latestPauseByDoc(memexId, [spec.id]),
    hasPauseOverride(memexId, spec.id, userId),
  ]);
  const info = latest.get(spec.id) ?? { byName: null, at: spec.pausedAt, reason: "" };
  return { ...info, callerProceeded };
}

/**
 * Assess readiness to transition a Spec into `targetPhase`.
 *
 * Deterministic: NO LLM is called. The handler returns the rubric markdown
 * (loaded from `phases/{source}/transitions.md`) plus a fact sheet drawn
 * from the DB. The agent walks the rubric against the facts and produces the
 * verdict for the human.
 *
 * sol-5 (spec-368): the readiness-nudge rules are extracted into the per-rule
 * `nudge*` predicates above; this function gathers the facts, composes the
 * nudges in order, and shapes the `PhaseAssessment`.
 *
 * Side-effect: stamps the (briefId, targetPhase) recency cache so t-7's
 * status-change nudge knows the agent recently looked. (`briefId` here is the
 * wire-format Spec id preserved under the b-105 allowlist — see std-1.)
 */
// spec-583 dec-6 A1 (ac-33): the criteria this Spec revised on other Specs that are
// not yet re-proven. Found from the accepted proposals whose cause is one of this
// Spec's decisions (the 0161 column), then read through the same verification
// chokepoint every AC surface uses: one per-Spec read per Spec this Spec touched —
// only Specs that hold such a criterion are read, and this runs at verify/done only
// [std-39]. Ownership is the criterion's LATEST revision cause (`revision.byDecisionId`,
// read from the 0161 column). A criterion whose
// LATEST revision came from elsewhere (Y revised it again) is no longer this Spec's.
async function listRevisedElsewhereUnproven(
  memexId: string,
  briefId: string,
): Promise<RevisedElsewhereFact[]> {
  const own = await db.select({ id: decisions.id }).from(decisions).where(eq(decisions.docId, briefId));
  if (own.length === 0) return [];
  const ownIds = new Set(own.map((d) => d.id));
  const specs = await db
    .selectDistinct({ id: acs.briefId, handle: documents.handle })
    .from(docComments)
    .innerJoin(acs, eq(acs.id, docComments.acId))
    .innerJoin(documents, eq(documents.id, acs.briefId))
    .where(
      and(
        eq(docComments.memexId, memexId),
        eq(docComments.commentType, "plan_revision"),
        eq(docComments.resolution, "accepted"),
        inArray(docComments.supersessionDecisionId, [...ownIds]),
        ne(acs.briefId, briefId),
        eq(acs.status, "active"),
      ),
    )
    .orderBy(documents.handle);

  const out: RevisedElsewhereFact[] = [];
  for (const spec of specs) {
    for (const row of await listAcsForBriefWithVerification(memexId, spec.id)) {
      const unproven = row.verificationState === "untested" || row.verificationState === "failing";
      if (row.revision && ownIds.has(row.revision.byDecisionId) && unproven) {
        out.push({ specHandle: spec.handle, acSeq: row.ac.seq, state: row.verificationState });
      }
    }
  }
  return out;
}

// Advice, never a block: a criterion on another Spec must not face a harder bar at
// close than this Spec's own, whose coverage at close is advice too.
function nudgeRevisedElsewhere(items: RevisedElsewhereFact[], targetPhase: PhaseTarget): string[] {
  if ((targetPhase !== "verify" && targetPhase !== "done") || items.length === 0) return [];
  const one = items.length === 1;
  const named = items.map((i) => `${i.specHandle} ac-${i.acSeq} (${i.state})`).join(", ");
  return [
    `This Spec revised ${items.length} criteri${one ? "on" : "a"} on other Specs that ${one ? "is" : "are"} not yet re-proven: ${named}. ` +
      `This Spec changed the behaviour, so it answers for ${one ? "it" : "them"}: make a tagged test pass against the new statement, as part of this Spec's work. ` +
      `Advisory — this does not block '${targetPhase}'.`,
  ];
}

export async function assessPhaseTransition(
  memexId: string,
  briefId: string,
  targetPhase: PhaseTarget,
  codeGrounding?: CodeGrounding,
  options: AssessPhaseOptions = {},
): Promise<PhaseAssessment> {
  if (!isPhaseTarget(targetPhase)) {
    throw new ValidationError(
      `Invalid targetPhase '${targetPhase}'. Must be one of: ${PHASE_TARGETS.join(", ")}`,
    );
  }

  const spec = await db.query.documents.findFirst({
    where: and(eq(documents.id, briefId), eq(documents.memexId, memexId)),
  });
  if (!spec) {
    throw new NotFoundError(`Spec ${briefId} not found`);
  }
  // Spec-only — non-Spec docTypes don't have a phase pipeline (per b-105:
  // canonical docType is `spec`, legacy aliases are gone).
  if (spec.docType !== "spec") {
    throw new ValidationError(
      `assess_phase_transition is Spec-only (docType='${spec.docType}').`,
    );
  }

  // Decisions
  const allDecisions: Decision[] = await db
    .select()
    .from(decisions)
    .where(and(eq(decisions.docId, briefId), eq(decisions.memexId, memexId)));
  const openDecisions = allDecisions.filter((d) => d.status === "open");
  const resolvedDecisions = allDecisions.filter((d) => d.status === "resolved");

  // Tasks (with blocker info via getReadyTasks helpers)
  const ready = await getReadyTasks(memexId, briefId);
  const readyIds = new Set(ready.map((t) => t.id));
  const allTasks: Task[] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.docId, briefId), eq(tasks.memexId, memexId)));
  const incomplete = allTasks.filter((t) => t.status !== "complete");
  const blockedTasks = incomplete.filter(
    (t) => t.status === "not_started" && !readyIds.has(t.id),
  );

  // Comments (drift / plan_revision) — open only
  const driftComments = await db.query.docComments.findMany({
    where: and(
      eq(docComments.memexId, memexId),
      eq(docComments.commentType, "drift"),
      isNull(docComments.resolvedAt),
    ),
  });
  const planRevisionComments = await db.query.docComments.findMany({
    where: and(
      eq(docComments.memexId, memexId),
      eq(docComments.commentType, "plan_revision"),
      isNull(docComments.resolvedAt),
    ),
  });

  // Filter drift / plan_revision to comments whose target lives on this Spec.
  // Comments are XOR-targeted (sectionId | decisionId | taskId), so we resolve
  // the parent docId for each.
  const sectionRows: DocSection[] = await db
    .select()
    .from(docSections)
    .where(eq(docSections.docId, briefId));
  const sectionIdSet = new Set(sectionRows.map((s) => s.id));
  const decisionIdSet = new Set(allDecisions.map((d) => d.id));
  const taskIdSet = new Set(allTasks.map((t) => t.id));

  const isOnSpec = (c: { sectionId: string | null; decisionId: string | null; taskId: string | null }): boolean =>
    (c.sectionId !== null && sectionIdSet.has(c.sectionId)) ||
    (c.decisionId !== null && decisionIdSet.has(c.decisionId)) ||
    (c.taskId !== null && taskIdSet.has(c.taskId));

  const specDrift = driftComments.filter(isOnSpec);
  const specPlanRevisions = planRevisionComments.filter(isOnSpec);

  // Best-effort resolved-decision coverage check. For each resolved decision,
  // is there at least one section that either mentions `dec-N` or was updated
  // after the decision was resolved? Cheap signal — surfaces "did the narrative
  // get updated to capture this consequence" without an LLM.
  const resolvedDecisionCoverage: ConsequenceCoverageFact[] = resolvedDecisions.map((d) => {
    const handle = `dec-${d.seq}`;
    const referenced = sectionRows.some((s) => s.content.includes(handle));
    const updatedAfter = d.resolvedAt
      ? sectionRows.some((s) => s.updatedAt && s.updatedAt > d.resolvedAt!)
      : false;
    return {
      decisionHandle: handle,
      decisionTitle: d.title,
      hasConsequenceSection: referenced || updatedAfter,
    };
  });

  // Per-resolved-decision implementation-AC coverage — sourced from the
  // shared helper so list_acs and the rubric speak with one voice.
  const resolvedDecisionAcCoverage: DecisionAcCoverageFact[] = (
    await listResolvedDecisionImplAcCoverage(memexId, briefId)
  ).map((c) => ({
    decisionHandle: c.decisionHandle,
    decisionTitle: c.decisionTitle,
    implementationAcCount: c.implementationAcCount,
  }));

  // spec-112 t-8: in-flight Issues (open + converted) on this Spec — drives the
  // SOFT verify→done warning below and the matching fact.
  const openIssuesCount = await countOpenIssuesOnSpec(memexId, briefId);

  // spec-120 ac-3: open comments on this Spec, total + by-type. Computed once
  // here; `.total` feeds the shared readiness view below (same figure as
  // before) and `.byType` rides the fact sheet so hold-signals are
  // distinguishable from provenance notes inline.
  const openComments = await breakdownOpenCommentsOnSpec(
    memexId,
    sectionIdSet,
    decisionIdSet,
    taskIdSet,
  );

  // spec-259 t-3: on the specify→build gate, pull the full open-comment survey
  // (anchor-kind grouping + per-comment WHO/WHEN) so the rendered block can
  // surface WHO raised WHAT and HOW STALE it is, not just a count. Scoped to
  // `build` so other transitions keep their counts-only fact sheet and skip the
  // extra query. The total here matches `openComments.total` (same open-set
  // basis: resolved_at IS NULL).
  const openCommentsDetail =
    targetPhase === "build"
      ? await assessCommentsStatus(memexId, briefId)
      : undefined;

  // spec-120 ac-1: AC verification roll-up drawn from the same `test_events`
  // derivation `list_acs` uses, so the gate and `list_acs` can never silently
  // disagree. Drives the `done` hold signal below (ac-2) and the fact sheet.
  const acVerification = await summarizeAcVerification(memexId, briefId);
  const revisedElsewhereUnproven =
    targetPhase === "verify" || targetPhase === "done"
      ? await listRevisedElsewhereUnproven(memexId, briefId)
      : [];

  // b-68 t-7: the legacy per-target `.md`-sourced rubric is retired; the composed
  // `rubricProse` below carries the full rubric prose. spec-664: every Spec starts in
  // specify, so a specify target is never a forward move — the note says so.
  let rubricNote: string | null = null;
  if (targetPhase === "specify") {
    rubricNote =
      "Every Spec starts in specify, so moving into it is never a forward step — it is only ever a move back from a later phase. Just ensure the Overview captures the gist of the work.";
  }

  // b-68 t-5: composed rubric prose. `toRubric` returns the base
  // TransitionRubric text first, then any enabled Org `{transition}`-targeted
  // blocks in `order`. The Org blocks ride `org_scaffold_additions` (t-3) and
  // are filtered server-side to the principal's owning Org. Personal memexes
  // (ns.kind === 'user') have no Org context, so `orgIdForMemex` returns null
  // and we project against base data only — keeps the projection contract
  // working uniformly across surfaces.
  const orgId = await orgIdForMemex(memexId);
  // spec-193 t-5: filter the Org overlay to this memex's view (account-wide +
  // rows scoped to THIS memex) so a per-memex override never bleeds into a
  // sibling memex's transition rubric.
  const orgBlocks: readonly GuidanceBlock[] = orgId
    ? filterOrgBlocksForMemex(
        await listOrgScaffoldAdditionsCached(orgId, { enabledOnly: true }),
        memexId,
      )
    : [];
  const rubricProse = toRubric({
    dataset: BASE_SCAFFOLD,
    transition: targetPhase as Transition,
    orgBlocks,
  });

  // Rule-based nudges — sol-5 (spec-368): each rule is a per-rule predicate
  // (the `nudge*` helpers above). Composed here in the SAME order as before so
  // the emitted array is byte-identical.
  const paused = await openPauseOf(memexId, spec, options.userId);
  const nudges: string[] = [
    ...nudgePaused(paused, targetPhase),
    ...nudgeOpenDecisions(openDecisions.length, targetPhase),
    ...nudgeIncompleteTasks(incomplete.length, targetPhase),
    ...nudgeVerifyDrift(specDrift.length, targetPhase),
    ...nudgeOpenIssuesAtDone(openIssuesCount, targetPhase),
    ...nudgeAcVerificationAtDone(acVerification, targetPhase),
    ...nudgeRevisedElsewhere(revisedElsewhereUnproven, targetPhase),
    ...nudgeNakedDecisions(resolvedDecisionAcCoverage, targetPhase),
    ...nudgeMissingCoreLenses(sectionRows, targetPhase),
    ...nudgeOpenCommentsAtBuild(openCommentsDetail, targetPhase),
  ];

  // Code-grounding gate (doc-27 → spec-409). Only applies on the specify→build
  // transition; on other targets the parameter is silently ignored.
  //
  // spec-409 dec-5/ac-12: this now READS the persisted `grounded_in_code` flag
  // first. A Spec grounded via `ground_spec` needs no throwaway self-
  // classification — the flag (set with provenance, over channel='mcp') is the
  // answer. The transient `codeGrounding` param survives only as the OVERRIDE
  // path for an ungrounded Spec (dec-6/ac-13): `not_applicable` (non-code-
  // touching) or `not_verified` (proceed-anyway). Advisory throughout — the gate
  // makes its verdict visible (`groundingGate`) but never hard-blocks the move
  // (dec-6; the rubric decides), so ungrounded behaviour is byte-identical to
  // the legacy doc-27 flow and its tests.
  let effectiveCodeGrounding: CodeGrounding | undefined;
  let codeGroundingPromptPending = false;
  let groundingGate: PhaseAssessment["groundingGate"];
  if (targetPhase === "build") {
    const grounded = spec.groundedInCode === true;
    const stale =
      grounded && spec.groundedAt
        ? await isBuildGroundingStale(briefId, spec.groundedAt, allDecisions)
        : false;
    if (grounded && !stale) {
      // Persisted flag wins — read it, don't ask (ac-12).
      effectiveCodeGrounding = "verified";
      groundingGate = "grounded";
      nudges.push(CODE_GROUNDING_NUDGE.verified);
    } else if (grounded && stale) {
      // Grounded once, but drifted since (dec-4) — prompt to re-ground.
      groundingGate = "stale";
      codeGroundingPromptPending = true;
    } else if (codeGrounding === undefined) {
      // Ungrounded, no override supplied — gate not satisfied; prompt as before.
      groundingGate = "blocked";
      codeGroundingPromptPending = true;
    } else {
      // Ungrounded but the agent supplied an explicit, attributed override.
      effectiveCodeGrounding = codeGrounding;
      groundingGate =
        codeGrounding === "not_applicable"
          ? "not_applicable"
          : codeGrounding === "verified"
            ? "grounded"
            : "override";
      nudges.push(CODE_GROUNDING_NUDGE[codeGrounding]);
    }
  }

  // Stamp recency cache (t-7).
  recentAssessments.set(recencyKey(briefId, targetPhase), Date.now());

  // Cross-surface readiness — same shape consumed by the React UI's
  // PhaseDropdown, computed via @memex/shared so behaviour stays in lockstep.
  // spec-120 ac-3: the total open-comment figure reuses the by-type breakdown
  // computed above — one query path, no double count.
  const acsForReadiness = await loadAcsForReadiness(memexId, briefId);
  const readiness = computeSpecReadiness({
    currentPhase: spec.status as SpecPhase,
    decisions: allDecisions.map((d) => ({
      id: d.id,
      createdAt: d.createdAt,
      resolvedAt: d.resolvedAt,
      status: d.status as 'open' | 'resolved' | 'candidate' | 'rejected',
    })),
    openCommentCount: openComments.total,
    narrativeLastConsolidatedAt: spec.narrativeLastConsolidatedAt ?? null,
    acs: acsForReadiness,
    // spec-112 t-8: same in-flight Issue count feeds the shared readiness view
    // so the React UI's PhaseDropdown and the MCP fact sheet speak with one
    // voice (ac-5). The shared computation only surfaces it in `verify`.
    openIssueCount: openIssuesCount,
  });

  return {
    // `briefId` field name is wire-format — preserved under the b-105 allowlist.
    briefId: spec.id,
    specHandle: spec.handle,
    specTitle: spec.title,
    currentPhase: spec.status,
    targetPhase,
    transition: `${spec.status} → ${targetPhase}`,
    rubricNote,
    rubricProse,
    readiness,
    facts: {
      openDecisionsCount: openDecisions.length,
      openDecisions: openDecisions.map((d) => ({ handle: `dec-${d.seq}`, title: d.title })),
      incompleteTasksCount: incomplete.length,
      readyTasksCount: ready.length,
      blockedTasksCount: blockedTasks.length,
      incompleteTasks: incomplete.map((t) => ({
        handle: `t-${t.seq}`,
        title: t.title,
        status: t.status,
        blocked: t.status === "not_started" && !readyIds.has(t.id),
      })),
      unresolvedDriftCount: specDrift.length,
      unresolvedPlanRevisionCount: specPlanRevisions.length,
      openCommentsCount: openComments.total,
      openCommentsByType: openComments.byType,
      acVerification,
      openIssuesCount,
      sections: sectionRows.map((s) => ({
        sectionType: s.sectionType,
        title: s.title,
        updatedAt: s.updatedAt,
      })),
      resolvedDecisionCoverage,
      resolvedDecisionAcCoverage,
      revisedElsewhereUnproven,
      paused,
    },
    nudges,
    codeGrounding: effectiveCodeGrounding,
    codeGroundingPromptPending: codeGroundingPromptPending || undefined,
    groundingGate,
    openCommentsDetail,
  };
}

// spec-409 (dec-4, ac-13): read-time staleness for the specify→build gate. A
// grounded Spec is stale when a decision or AC has changed since groundedAt.
// Decisions carry no updatedAt, so a decision counts when created OR resolved
// after groundedAt; ACs carry updatedAt (defaulting to createdAt). The decision
// set is already in memory; only the AC check needs a query. Mirrors
// documents.isGroundingStale but reuses the assessment's loaded decisions.
async function isBuildGroundingStale(
  briefId: string,
  groundedAt: Date,
  allDecisions: readonly Decision[],
): Promise<boolean> {
  const decisionChanged = allDecisions.some(
    (d) =>
      d.createdAt > groundedAt ||
      (d.resolvedAt != null && d.resolvedAt > groundedAt),
  );
  if (decisionChanged) return true;
  const staleAc = await db.query.acs.findFirst({
    where: and(eq(acs.briefId, briefId), gt(acs.updatedAt, groundedAt)),
    columns: { id: true },
  });
  return staleAc != null;
}

// sol-5 (spec-368): `formatPhaseAssessment` is presentation, not assessment
// logic — it moved to the neutral `formatting/` home (formatting/
// phase-assessment-format.ts) alongside the other formatters. Re-exported here so
// existing importers (agent/handlers/lifecycle.ts, the phase-assessment test
// suites) keep importing it from this module unchanged. Output is byte-identical.
export { formatPhaseAssessment } from "../formatting/phase-assessment-format.js";
