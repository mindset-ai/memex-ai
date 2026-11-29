// spec-546: The guidance envelope: one public entry point, composeGuidanceEnvelope, which is
// the SOLE author of footer prose. Everything else here is its machinery.
//
// guidance-authoring-confined.regression.test.ts pins that invariant by scanning
// this directory as one text blob: renderFooterSignal must PRECEDE
// composeGuidanceEnvelope, and the prose builders may only be referenced between
// them. Do not reorder those two, and never move a prose builder out of
// agent/handlers/ — the guard would then pass while asserting nothing.
//
// Split out of agent/handlers/shared.ts (retired) (renamed tool-contract.ts in t-3)
// [per std-51: a module is named for its contents, never for the act that made it].

import { and, eq, } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, memexes, milestones } from "../../db/schema.js";
import { bindingsOfSpecWhenEnabled } from "../../services/milestones/tag-binding.js";
import {
  formatReplacesLead,
  formatSupersessionLead,
  listPredecessors,
} from "../../services/supersession.js";
import {
  listAcsForBriefWithVerification,
  type AcWithVerification,
} from "../../services/acs.js";
import { listActivityView } from "../../services/activity-view.js";
import { countGateOverridesForBriefs } from "../../services/done-gate.js";
import { hasPauseOverride, latestPauseByDoc } from "../../services/spec-pause.js";
import { resolveTestEventActors } from "../../services/who-resolver.js";
import { stripUuids, containsUuid } from "../../services/shared/identifiers.js";
import { listPresent } from "../../services/presence.js";
import {
  formatSpecGuidanceBody,
  // spec-510 t-3: the single constructor for a phase-footer toNudge input, so
  // the seat's cadence claims cannot drift from what the renderer emits.
  nudgeInputFor,
} from "../../formatting/formatters.js";
import { buildSketchBlock } from "../../mcp/ac-test-sketch.js";
import { guidanceRoomChars } from "../../mcp/response-budget.js";
import { buildDocRef, memexSlugsById } from "../../mcp/refs.js";
import {
  BASE_SCAFFOLD,
  HANDOFF_BUTTON_BY_PHASE,
  toButtonPrompt,
  toHandoffEssence,
  // spec-510 t-2/t-3: the addressable projection the cadence claims against.
  toNudgeBlocks,
  GET_PROMPT_PROSE,
  // spec-566 dec-2 — the superseded count's wording + the live-set rule, one
  // decision shared with all eight React coverage surfaces.
  isLiveAcStatus,
  coverageAnnotationLabels,
  countRevisedUnproven,
  // spec-589 dec-5 — the paused header line and Next step; the prose lives in the
  // Scaffold (std-15), the seat only places it.
  renderPausedHeaderLine,
  renderPausedProceedingHeaderLine,
  PAUSED_NEXT_ACTION,
  // spec-598 dec-3 / dec-5 — the milestone footer and a Spec's milestone line; the
  // prose is the Scaffold's (std-15), the seat only places it.
  ABOUT_MILESTONE_BLOCK,
  MILESTONE_NEXT_BLOCKS,
  milestoneCadencePointer,
  milestoneStageLabel,
  milestoneStatusLine,
  renderSpecInMilestoneLine,
  // spec-656: the rationed essence's stand-in, and the item-read phase line.
  cadencePointer,
  cadenceDeferPointer,
  specPhaseLine,
  type Phase,
} from "@memex/shared";
import { claimFullHandoffDelivery } from "../../services/handoff-delivery.js";
import {
  composeCadencedBlock,
  composeCadencedGuidance,
  composeRationedLines,
  type RationedLine,
} from "../../services/guidance-cadence.js";
import { operationSet, toolNameSet, type ServerOperation, type ToolCtx, type FooterSignal } from "./tool-contract.js";
import { fullDocState, type FullDocState } from "./doc-state.js";
import { relatedIssuesNudge } from "./related-issues.js";
import { afterCommit } from "../../services/after-commit.js";

export const COMPLETION_NUDGE =
  "Leave a `progress` comment for whoever picks this up next: what landed, the contract it honours, any surprises, and what is left for downstream.";

/**
 * THE single seat that composes the platform guidance ENVELOPE — header + footer
 * (spec-203 ac-15 / ac-16; spec-219 ac-6).
 *
 * A tool call — any tool call — is the client phoning home; we return the real
 * tool result, then take that one opening to STEER the client.
 * `composeGuidanceEnvelope` is invoked at the single choke point
 * (`runToolWithSpecTraffic`) on EVERY Spec-resolving call (ac-14), and is the
 * only place a header or footer is composed (`formatFullDocState` composes
 * neither). It returns `{ header?, footer? }` where BOTH are DELIMITER-LESS
 * content: the choke point owns the single `FOOTER_DELIMITER` and writes it
 * exactly once when it assembles `header + body + FOOTER_DELIMITER + footer`
 * (spec-219 ac-7); the telemetry wrap then splits + persists the footer (ac-17).
 * An empty envelope `{}` means "nothing to add this time".
 *
 * Starting policy (deterministic; the SITUATIONAL logic — onboarding a first
 * Spec, a reprimand when an agent is drifting — evolves HERE, behind this one
 * function, with no caller change):
 *   - verbose reads → the FULL phase footer (toNudge prose + Org overlays +
 *     once-per-session full handoff + dynamic state) — today's content,
 *     preserved, including spec-193's tripwire vocabulary.
 *   - terse calls (the build loop) → the COMPACT footer (handoff essence +
 *     dynamic state incl. the AC nag), steering without flooding the agent.
 * One composer for both (`formatSpecGuidanceBody`).
 *
 * Best-effort: never throws — a guidance-policy failure must not cost the tool
 * its result.
 */
interface GuidanceEnvelope {
  header?: string;
  footer?: string;
}

/**
 * spec-219 dec-5 (t-4): the per-tool STEERING registry — the ONE place the
 * transition map (tool T → the move we want next, T+1) lives. Keyed by the
 * dispatching OPERATION (spec-511 t-12: `"<tool>:<verb>"`, so a steer written for
 * one verb of a folded tool never fires on its siblings), it is the seam that makes
 * the footer TRANSITION-keyed rather than purely phase-keyed (ac-11): two tools
 * resolving the same Spec in the same phase can get different footers.
 *
 * Division of labour (dec-5): handlers own RESULT-REPORTING (the footer slot,
 * t-3 — what the tool just did); the seat owns STEERING (this registry + the
 * phase guidance — where to go next). A steer here MUST COMPLEMENT, never echo,
 * the handler's slot nugget (ac-12) — so a tool that already parks a slot steer
 * (task(verb: update)'s completion nudge, spec(verb: update) transition nudges)
 * deliberately has NO entry here. Phase 2 migrates the remaining scattered
 * per-tool steers (create_doc's scope-AC push, decision(verb: "resolve")'s impl-AC push,
 * …) into this one map; this is the seam they land on.
 */
type ToolSteer = (phase: Phase) => string | undefined;
const STEER_BY_TOOL: Partial<Record<ServerOperation, ToolSteer>> = {
  // After editing a section while shaping the plan, the surgical next move is to
  // keep the narrative honest against the decisions. No other surface says this
  // per-tool, and section(verb: "update") parks no slot nugget — so no echo.
  "section:update": (phase) =>
    phase === "specify" || phase === "draft"
      ? "Steer: if this edit captures a resolved decision, confirm the decision's consequence now reads in the prose; if a new fork surfaced while writing, capture it with decision(verb: 'create') before it gets buried."
      : undefined,
};

/**
 * Compose the per-tool steer for this (operation, phase). Undefined when the
 * operation has no registered steer — the footer then carries only the phase
 * guidance (+ any handler slot). This is the single read of the transition map
 * (ac-5: the per-tool nudge notion has exactly one author, the seat).
 */
function composeToolSteer(operation: string | undefined, phase: Phase): string | undefined {
  if (!operation) return undefined;
  // Keys are checked as ServerOperation above; lookup takes any incoming operation.
  const registry: Partial<Record<string, ToolSteer>> = STEER_BY_TOOL;
  return Object.hasOwn(registry, operation) ? registry[operation]?.(phase) : undefined;
}

/**
 * spec-219 Phase 2 (sole-author): `composeGuidanceEnvelope` is the ONLY place
 * footer prose is authored. Handlers park a structured `FooterSignal` (data);
 * this turns it into words. Keep-and-relocate: the copy below is the handlers'
 * former copy verbatim — only its AUTHOR and PLACEMENT (now the footer) change.
 */
export async function renderFooterSignal(
  signal: FooterSignal,
  memexId: string,
  docId: string,
): Promise<string | undefined> {
  switch (signal.kind) {
    case "decision_resolved": {
      const sketchBlock = buildSketchBlock(signal.linkedAcs);
      // spec-656 (ac-3): the build gate is only ahead of a Spec still in draft or
      // specify. From build on the clause would be false, so it is dropped there.
      const beforeBuild = signal.phase === "draft" || signal.phase === "specify";
      const acNudge =
        sketchBlock.length > 0
          ? sketchBlock
          : `Next: create the implementation acceptance criteria this decision will be verified by, ` +
            `usually several, one for each distinct behavioural claim the resolution makes:\n` +
            `  ac({ verb: 'create', ref: '<this-spec>', kind: 'implementation', parent_decision_ref: '${signal.decRef}', statement: '...' })\n` +
            `See get_information(topic='decisions-need-acs') for the discipline.` +
            (beforeBuild ? ` Until this decision has them, the spec can't move into build.` : "");
      // spec-424 (dec-1, dec-2, dec-9): the always-delivered push to RECORD the
      // grounding. `ground_spec` is otherwise named in exactly one piece of
      // delivered prose — the `plan-handoff` Prompt Button, which a HUMAN must
      // copy into the session — so an MCP agent that never copies it is never
      // told the tool exists. That was spec-424's founding gap and spec-542 did
      // not touch it: spec-542 made the grounding CLAIM honest, not the CALL.
      //
      // Deliberately NOT a read-the-source instruction. dec-9 dropped that half:
      // spec-542's state-keyed claim already carries it and carries it better,
      // because it carries it WITH the state and its provenance. A second copy
      // here would be one instruction with two authors (spec-33/dec-4) spending
      // budget the footer does not have (spec-193 dec-2).
      //
      // Phrased conditionally on purpose. dec-2 keeps this unconditional — it
      // fires on EVERY decision(verb: "resolve") — so it renders beside all three of
      // spec-542's claims. "Once … are grounded" asserts nothing false next to
      // "affirmed", and reads as the next move next to "stale".
      //
      // A SEPARATE entry, not appended to `acNudge`: that is a ternary, and
      // `acNudge` is the SKETCH whenever the decision has linked ACs. Appending
      // to the create-ACs literal would deliver this only for decisions with no
      // ACs yet — i.e. it would go quiet exactly as a Spec starts progressing.
      //
      // Single-line literal by necessity, not by style: the b-68 drift-guard
      // flags a >=2-newline literal matching `call <tool>(`, and this file is
      // not on its allowlist even though std-15 cl-68 names this seat the
      // sanctioned author of footer prose. That contradiction is flagged as
      // drift on std-15 s-8 rather than worked around silently.
      const groundingNudge = `Once the resolved decisions are grounded, record it: ground_spec({ ref: '<this-spec>', codebase_present: true }).`;
      const issuesNudge = relatedIssuesNudge(signal.issueHits);
      const out = [acNudge, groundingNudge, issuesNudge]
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .join("\n\n");
      return out.length > 0 ? out : undefined;
    }
    case "task_completed": {
      if (signal.allComplete) {
        return (
          `${COMPLETION_NUDGE}\n\n` +
          `That was the last task. Once the tests are green, move the spec to verify with spec({verb:'update', status:'verify'}).`
        );
      }
      const r = signal.remaining;
      return `${COMPLETION_NUDGE}\n\n${r} task${r === 1 ? "" : "s"} still open in build; keep going.`;
    }
    case "doc_transition": {
      // spec-219 comb-through: the transition footer's job is to ORIENT the agent
      // to the phase it just entered, not to nag (too late) about the one it left.
      // Deliver the target phase's essence; `done` is terminal and carries none.
      void docId;
      const target = signal.target as Phase;
      const essence = toHandoffEssence(BASE_SCAFFOLD, target);
      // spec-263 dec-4 (ac-11): landing in the new phase is exactly when the
      // new phase's full handoff becomes relevant — the one-line get_prompt
      // pointer rides the essence (prose lives in scaffold-data, std-15).
      if (essence) return `${essence}\n${GET_PROMPT_PROSE.pointer}`;
      if (target === "done") {
        return (
          `This spec is now done: closed and read-only for normal work. ` +
          `Reopen it (spec(verb: "update")) only if something genuinely needs to change.`
        );
      }
      return undefined;
    }
    case "doc_created": {
      if (signal.docType === "spec") {
        return (
          `You have just taken the first step to advance this work along the Memex path. ` +
          `Why Memex and not loose markdown files: a markdown spec rots silently; Memex binds every promise to a test, so the spec stays honest about whether the code still delivers it. ` +
          `It also makes you faster: human and AI work from one shared source of truth, so you always have the context and the next move in hand, and the rails catch drift before it turns into rework. You move quickly, and the work still lands right the first time. ` +
          `If the human asks why Memex, get_information(topic='why-memex') is the full case.\n\n` +
          `This spec moves through five stages, one at a time, advancing only when each is genuinely complete: ` +
          `draft (set out what "done" means) → specify (settle the decisions and give each its implementation acceptance criterion) → ` +
          `build (create and complete tasks until every acceptance criterion is backed by a passing test) → ` +
          `verify (confirm it against the running system, harnesses green, before the PR) → done (a human signs off).\n\n` +
          `You are in the first stage, draft. Here you create this spec's scope-type acceptance criteria: the plain-English statements of what "done" looks like for this spec. Call ac(verb: "create") for each:\n` +
          `  ac({ verb: "create", ref: "${signal.docRef}", kind: "scope", statement: "..." })\n` +
          `Best practice is as many as genuinely capture what "done" means, usually three to six. The decisions, tasks, and tests belong to the later stages; do not jump ahead. get_information(topic='phases') has the full detail.`
        );
      }
      if (signal.docType === "standard") {
        return (
          `This standard is born with no body section — standards are authored as clauses, not prose. BEFORE adding content, read get_information(topic='authoring-standards') for what makes a good standard and a good clause, plus the full section(verb: "add", clauses) / clause(verb: "add" | "edit" | "delete") flow. Then author the first section via:\n` +
          `  section({ verb: "add", ref: "${signal.docRef}", sectionType: "rule", clauses: ["<one aspect>", "<one aspect>"] })`
        );
      }
      return undefined;
    }
    case "decision_created": {
      const cta =
        `That's an open decision: a fork the work hinges on, now waiting to be settled. ` +
        `Resolve it with decision(verb: "resolve") once you have grounded the choice in the current source ` +
        `and any prior resolutions or standards (search_memex, kind 'decision' or 'standard'). ` +
        `If it is a load-bearing call only the user should make, leave it open and put the choice ` +
        `to them rather than deciding for them.`;
      const issues = relatedIssuesNudge(signal.issueHits).trim();
      return [cta, issues].filter((s) => s.length > 0).join("\n\n");
    }
    case "ac_created": {
      if (signal.acKind === "implementation") {
        const cov = signal.coverage;
        if (!cov || cov.phase === "build") {
          return `Implementation acceptance criterion created; it earns a tagged, passing test here in build.`;
        }
        const covered = cov.resolvedCount - cov.uncovered.length;
        const gaps = [
          ...cov.open.map((h) => `${h} (still open)`),
          ...cov.uncovered.map((h) => `${h} (no implementation ACs yet)`),
        ];
        if (gaps.length > 0) {
          return (
            `Implementation acceptance criterion created. Decision coverage: ${covered} of ${cov.resolvedCount} ` +
            `resolved decisions now have implementation ACs. Still to close before build: ${gaps.join(", ")}. ` +
            `Stay in specify and fill those; don't start writing code yet.`
          );
        }
        return (
          `That closes the last gap: all ${cov.resolvedCount} resolved decisions now have implementation ACs and ` +
          `nothing is open. This is the moment to move to build, before you write any code, so the spec's phase ` +
          `matches what you are about to do. Run assess_spec({mode:'phase', target:'build'}); unless it flags ` +
          `something, advance now with spec({verb:'update', status:'build'}).`
        );
      }
      const n = signal.sameKindCount;
      const noun = n === 1 ? "scope acceptance criterion" : "scope acceptance criteria";
      if (n < 6) {
        return (
          `That makes ${n} ${noun} so far. Write one for each distinct part of what "done" means ` +
          `for this spec, to fit the spec rather than to reach a number; there is usually more to ` +
          `"done" than a first pass catches. Keep going while it has more to capture.`
        );
      }
      return (
        `That makes ${n} ${noun}, a full set that likely captures what "done" means. If it does, ` +
        `check with the user that the success criteria are complete, then move on to the decisions ` +
        `the work hinges on (decision(verb: "create")). If "done" still has more to it, keep going.`
      );
    }
  }
}

/**
 * spec-521 dec-5 (ac-7) + spec-589 dec-5 (ac-15) — the lead: the state a reader must
 * see BEFORE the tool output, if the doc has any.
 *
 * Up to four lines, in the order the Spec pages stack their banners (spec-589 c-15),
 * so an agent and a person read the same story the same way round:
 *   1–2. this Spec is superseded → "⚠ SUPERSEDED BY spec-N (date): note" plus "Read
 *      spec-N for current intent…" — don't work from it at all, so it outranks
 *      everything;
 *   3. this Spec is paused → "⏸ PAUSED by {name} on {date}: {reason}. Ask before
 *      working: unpause or proceed." — parked, ask first. A caller who has proceeded
 *      past THIS pause (dec-1) gets the same line closing "You chose to carry on with
 *      the pause in place." instead of the ask;
 *   4. this Spec superseded others → "Replaces spec-A, spec-B." (one line, however
 *      many predecessors — a Spec that absorbed five others must not open with five
 *      lines of bookkeeping). Informational, so it never pushes the pause down.
 *
 * The three parts are composed INDEPENDENTLY: a failing successor or predecessor
 * lookup costs its own line, logged, never the paused line beside it — and the
 * reverse. Returns no text when none applies, which is the overwhelmingly common
 * case, so an ordinary read pays one indexed lookup and gains nothing. The pause adds
 * no query to that read: `paused_at` rides the same row fetch, and the journal is
 * consulted only when it is set [per std-39].
 */
interface Lead {
  /** The safety lines (superseded, paused) — on every response, never rationed. */
  text: string | undefined;
  /** spec-656 (ac-2): "Replaces spec-N." — orientation reads only, and rationed by the seat. */
  replaces?: string;
  /** dec-1: the caller has proceeded past the Spec's current pause. */
  pauseOverridden: boolean;
  /** spec-598: the doc's type, read on the same row, so a milestone needs no second read to be told apart. */
  docType?: string;
}

const NO_LEAD: Lead = { text: undefined, pauseOverridden: false };

async function composeLead(
  memexId: string,
  docId: string,
  userId: string | undefined,
  // spec-656 (ac-2): the "Replaces" line is orientation, not safety, so it is looked
  // up only on an orientation read — no predecessor query on any other call [per std-39].
  withReplaces: boolean,
): Promise<Lead> {
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, docId),
    columns: {
      docType: true,
      supersededByDocId: true,
      supersededAt: true,
      supersessionNote: true,
      pausedAt: true,
    },
  });
  if (!doc) return NO_LEAD;
  if (doc.docType !== "spec") return { ...NO_LEAD, docType: doc.docType };

  const [superseded, paused, replaces] = await Promise.allSettled([
    doc.supersededByDocId
      ? composeSupersededLine(doc.supersededByDocId, doc.supersededAt, doc.supersessionNote)
      : Promise.resolve(undefined),
    doc.pausedAt ? composePausedLine(memexId, docId, doc.pausedAt, userId) : Promise.resolve(undefined),
    withReplaces ? composeReplacesLine(memexId, docId) : Promise.resolve(undefined),
  ]);
  const pause = settledOrLogged(paused, "paused");
  const lines = [settledOrLogged(superseded, "superseded"), pause?.line].filter((l): l is string => Boolean(l));
  return {
    text: lines.length > 0 ? lines.join("\n") : undefined,
    replaces: settledOrLogged(replaces, "replaces"),
    pauseOverridden: pause?.overridden ?? false,
    docType: doc.docType,
  };
}

/**
 * The response's cadence key, resolved ONCE for every claim on it (spec-656). A
 * resolver that throws folds into "no key" — the contract's emit-in-full case —
 * with the error object logged [per std-53, std-14]; the reasoning is at the
 * verbose branch's composeCadencedGuidance call.
 */
async function resolveCadenceKey(ctx: ToolCtx): Promise<string | undefined> {
  try {
    return await ctx.cadenceKey?.();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[guidance-envelope] cadence key unavailable — emitting guidance in full:", err);
    return undefined;
  }
}

/** One lead part's value, or — when its lookup failed — nothing, with the error
 *  OBJECT logged so a degraded lead is visible in Cloud Logging [per std-53, std-14]. */
function settledOrLogged<T>(result: PromiseSettledResult<T>, part: string): T | undefined {
  if (result.status === "fulfilled") return result.value;
  // eslint-disable-next-line no-console
  console.error(`[guidance-envelope] ${part} lead line failed — composing the lead without it:`, result.reason);
  return undefined;
}

/** spec-521 (ac-7): the pointer a superseded Spec leads with, naming its successor. */
async function composeSupersededLine(
  successorId: string,
  supersededAt: Date | null,
  note: string | null,
): Promise<string | undefined> {
  const successor = await db.query.documents.findFirst({
    where: eq(documents.id, successorId),
    columns: { handle: true },
  });
  return successor ? formatSupersessionLead(successor.handle, supersededAt, note) : undefined;
}

/** spec-521 (ac-7): the mirror. Uses the partial index on superseded_by_doc_id
 *  (std-39) rather than scanning the Memex's documents. */
async function composeReplacesLine(memexId: string, docId: string): Promise<string | undefined> {
  const predecessors = await listPredecessors(memexId, docId);
  return predecessors.length > 0
    ? formatReplacesLead(predecessors.map((p) => p.handle).sort())
    : undefined;
}

/**
 * spec-589 dec-5 (ac-15): the paused header line. Who, when and why all come from the
 * LATEST `paused` journal row (dec-4's helper), so the three describe one act — a
 * re-pause with a new reason moves the date too, while `paused_at` keeps the start of
 * the pause for the time-paused sum. The text is the Scaffold's (std-15).
 *
 * dec-1: a caller who has proceeded past THIS pause (`hasPauseOverride`, one indexed
 * query, made only here, on a paused Spec) is not asked again — the line says they
 * chose to carry on. A later pause asks again, because the override covers only the
 * pause it was made against. Other callers still get the ask.
 *
 * The flag is already known to be set, so a line is always returned: a pause must
 * never become invisible. If the journal read fails or finds no row — which t-1's
 * single transaction rules out — the line falls back to the flag's own time with no
 * name and no reason. If the override read fails, the caller is asked, which is the
 * side a pause errs on. Either failure is logged with its error object.
 */
async function composePausedLine(
  memexId: string,
  docId: string,
  pausedAt: Date,
  userId: string | undefined,
): Promise<{ line: string; overridden: boolean }> {
  const [latest, overridden] = await Promise.all([
    latestPauseByDoc(memexId, [docId]).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error("[guidance-envelope] paused header lookup failed — rendering from paused_at", err);
      return undefined;
    }),
    hasPauseOverride(memexId, docId, userId).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error("[guidance-envelope] pause override lookup failed — asking the caller", err);
      return false;
    }),
  ]);
  const info = latest?.get(docId);
  const facts = info
    ? { by: info.byName, at: info.at, reason: info.reason }
    : { by: null, at: pausedAt, reason: "" };
  return {
    line: overridden ? renderPausedProceedingHeaderLine(facts) : renderPausedHeaderLine(facts),
    overridden,
  };
}

/**
 * spec-598 dec-5 (ac-10, ac-3): a live milestone's footer — `about-milestone` in full
 * on the session's first milestone response and the Scaffold's pointer after (the
 * spec-510 cadence, `block:about-milestone`), then the status line and the stage's
 * block, which are never cadenced. Nothing for an archived milestone, or in a Memex
 * with Milestones off (ac-6). One primary-key read; well inside the seat allowance the
 * response budget reserves (ENVELOPE_SEAT_ALLOWANCE_CHARS, spec-538). Throws on a
 * failed read: the seat runs it through afterCommit.
 */
async function composeMilestoneFooter(memexId: string, docId: string, ctx: ToolCtx): Promise<string | undefined> {
  const [m] = await runWithMemexId(memexId, () =>
    db
      .select({
        handle: documents.handle,
        archivedAt: documents.archivedAt,
        stage: milestones.stage,
        enabled: memexes.milestonesEnabled,
      })
      .from(milestones)
      .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
      .innerJoin(memexes, eq(memexes.id, milestones.memexId))
      .where(and(eq(milestones.documentId, docId), eq(milestones.memexId, memexId)))
      .limit(1),
  );
  if (!m || m.archivedAt !== null || !m.enabled) return undefined;
  const about = await composeCadencedBlock(await ctx.cadenceKey?.(), ABOUT_MILESTONE_BLOCK, milestoneCadencePointer());
  return [about, milestoneStatusLine(m.handle, milestoneStageLabel(m.stage)), MILESTONE_NEXT_BLOCKS[m.stage].text].join(
    "\n\n",
  );
}

/**
 * spec-598 dec-3 (ac-13): the line naming the live milestone a Spec is in. One indexed
 * statement, the Milestones switch joined into it; the ref's slugs come from the ref the
 * call resolved. A failed lookup logs its error object [per std-14] and drops only the
 * line, as composePausedLine does.
 */
async function composeSpecInMilestoneLine(memexId: string, specId: string, ctx: ToolCtx): Promise<string | undefined> {
  try {
    const bound = await runWithMemexId(memexId, () => bindingsOfSpecWhenEnabled(db, memexId, specId));
    const live = bound.find((b) => !b.archived);
    if (!live) return undefined;
    const slugs = ctx.targetSlugs ?? (await memexSlugsById(memexId));
    if (!slugs) return undefined;
    const msRef = buildDocRef(slugs, { docType: "milestone", handle: live.handle });
    return renderSpecInMilestoneLine(live.handle, milestoneStageLabel(live.stage), msRef);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[guidance-envelope] milestone line lookup failed — composing the footer without it:", err);
    return undefined;
  }
}

export async function composeGuidanceEnvelope(
  memexId: string,
  docId: string,
  ctx: ToolCtx,
): Promise<GuidanceEnvelope> {
  // spec-219 dec-3 (t-3): a handler may have parked a dynamic footer nugget in
  // the slot (the result-reporting / steering it used to inject as a footer
  // block). `compose` folds it into the footer — BEFORE the seat's phase
  // guidance, matching the order it had on the body side — so the choke point
  // lands it past the delimiter and the telemetry split persists it (ac-9). The
  // handler kept its own DB read; the seat only composes (ac-8).
  // spec-219 Phase 2 (sole-author): a handler hands us a structured signal (the
  // DATA of what just happened); composeGuidanceEnvelope owns the words, via
  // renderFooterSignal. No handler authors footer text.
  // spec-560 dec-2 — both halves of this run AFTER the handler's row committed, so
  // neither may throw. They are guarded through `afterCommit` rather than a bare catch
  // for one reason beyond non-fatality: the bare catch that used to sit here dropped
  // the error entirely, so a real database outage degrading every footer in the fleet
  // was invisible in Cloud Logging (std-14, std-50; ac-3).
  const computed = ctx.footerSlot?.compute
    ? await afterCommit("footer signal derivation", ctx.footerSlot.compute)
    : undefined;
  // An explicitly parked signal wins; `compute` is the deferred path for signals that
  // must read to build themselves.
  const signal = ctx.footerSlot?.signal ?? (computed?.ok ? computed.value : undefined);

  const rendered = signal
    ? await afterCommit("footer signal render", () => renderFooterSignal(signal, memexId, docId))
    : undefined;
  const slot: string | undefined = rendered?.ok ? rendered.value : undefined;
  const compose = (
    header: string | undefined,
    footer: string | undefined,
  ): GuidanceEnvelope => {
    const footerBody =
      [slot, footer].filter((s): s is string => Boolean(s)).join("\n\n") || undefined;
    const env: GuidanceEnvelope = {};
    if (header) env.header = header;
    if (footerBody) env.footer = footerBody;
    return env;
  };
  // spec-521 dec-5 (ac-7) — THE SUPERSESSION LEAD LINE, and since spec-589 dec-5
  // (ac-15) the PAUSED line beside it (composeLead orders them).
  //
  // "The pointer is worthless if a read can miss it." This seat is the one place
  // that runs on EVERY Spec-resolving tool response — terse and verbose, read and
  // write, get_doc / list_acs / get_ac / list_tasks / list_comments alike — so
  // composing the line here means a decision on a superseded Spec cannot be read
  // without it. Per-handler injection was the alternative and is exactly how this
  // Spec's own defect was born: a rule applied in most paths but not all.
  //
  // Deliberately composed BEFORE the docType guard below, and prepended to whatever
  // header the phase logic goes on to produce, so it always leads.
  //
  // spec-249 — the orientation reads (get_doc / list(of: acs) / assess_spec) carry
  // the live status overview, and since spec-656 the "Replaces" line.
  // spec-511 t-15: the tool whose READ this response is — get_doc for a `get`
  // that delegated to get_doc's handler (ctx.readAs), so the orient overview,
  // the verbose coverage header and the activity block match get_doc's exactly
  // (ac-26). Nudges and Org additions still key on the called tool.
  const readTool = ctx.readAs ?? ctx.toolName;
  // list(of: "acs") is an orientation read; list's other `of` values are not, so
  // the overview keys on the operation there (spec-511 t-15, dec-12).
  const orientRead = Boolean(
    (readTool && ORIENT_READ_TOOLS.has(readTool)) ||
      (ctx.toolOperation && ORIENT_READ_OPERATIONS.has(ctx.toolOperation)),
  );
  let lead: Lead;
  try {
    lead = await composeLead(memexId, docId, ctx.userId, orientRead);
  } catch (err) {
    // The doc row itself could not be read. Logged with its error object [per
    // std-53, std-14]: a silent miss here hides every lead line in the fleet.
    // eslint-disable-next-line no-console
    console.error("[guidance-envelope] lead unavailable — composing the response without it:", err);
    lead = NO_LEAD;
  }
  // spec-656 (ac-2): the "Replaces" line, once the seat has rationed it.
  let replacesLine: string | undefined;
  const withLead = (header: string | undefined): string | undefined => {
    const leadText = [lead.text, replacesLine].filter((l): l is string => Boolean(l)).join("\n");
    if (!leadText) return header;
    return header ? `${leadText}\n\n${header}` : `${leadText}\n\n`;
  };

  // spec-598 dec-5 — a MILESTONE's footer: the stage's next step. Branched here, off the
  // lead's own row, so a milestone pays none of fullDocState's Spec reads. On a write it
  // runs after the commit: a failure drops only this footer, logged [per std-53].
  // Only on a `get` of its content and on the `milestone` writes: a page of history or
  // burn-up, the prompt view and any other tool on a milestone ref carry none.
  // spec-603 t-1 (std-55 cl-12): never on the in-app agent — it has no `milestone` tool
  // (spec-590 dec-7), and these blocks name milestone(...) verbs.
  // spec-625 dec-1: get_doc on a milestone-AC ref delegates to get's content view and
  // says so with readAs, so it carries the same footer as the `get` it stands in for.
  if (lead.docType === "milestone") {
    const footed =
      ctx.channel !== "in_app_agent" &&
      (ctx.toolName === "milestone" || ctx.toolOperation === "get:content" || ctx.readAs === "get");
    const footer = footed
      ? await afterCommit("milestone footer", () => composeMilestoneFooter(memexId, docId, ctx))
      : undefined;
    return compose(withLead(undefined), footer?.ok ? footer.value : undefined);
  }

  try {
    const state = await fullDocState(memexId, docId);
    if (state.doc.docType !== "spec") return compose(withLead(undefined), undefined);
    const phase = state.doc.status as Phase;
    // spec-219 dec-5 (t-4): the seat's per-tool steer for this (tool, phase) — the
    // transition-keyed element of the footer. Folded BEFORE the general phase
    // guidance (surgical steer first); complements, never echoes, the handler's
    // slot result-reporting (ac-12).
    const toolSteer = composeToolSteer(ctx.toolOperation, phase);
    const withSteer = (footer: string | undefined): string | undefined =>
      [toolSteer, footer].filter((s): s is string => Boolean(s)).join("\n\n") || undefined;

    // spec-249 — the live spec-status overview. Emitted for EVERY orientation read
    // (get_doc / list(of: acs) / assess_spec), independent of the verbose flag, and led
    // into the footer below on BOTH branches (ac-2: the cold agent can be depended
    // on neither to set verbose nor to read through one tool). Read-path only — a
    // tool not in ORIENT_READ_TOOLS (every mutation) gets null and an untouched
    // footer (ac-7).
    // spec-656: the Spec's AC rows are read at most once per response, shared by the
    // overview and the untested-AC nag [per std-39].
    let acRowsRead: Promise<AcWithVerification[]> | undefined;
    const acRows = (): Promise<AcWithVerification[]> =>
      (acRowsRead ??= listAcsForBriefWithVerification(memexId, docId));
    const orientOverview = orientRead
      ? await craftStatusOverview(state, phase, lead.pauseOverridden, acRows)
      : null;
    // spec-656: one cadence key for every rationed line on this response.
    const cadenceKey = await resolveCadenceKey(ctx);
    const replacesId = `replaces:${docId}`;
    const rationed: RationedLine[] = lead.replaces ? [{ id: replacesId, text: lead.replaces }] : [];
    // spec-598 dec-3 — the milestone this Spec is in, beside the overview, on the same
    // orientation reads only. No lookup for an untagged Spec [per std-39].
    const milestoneLine =
      orientRead && state.tags.length > 0 ? await composeSpecInMilestoneLine(memexId, docId, ctx) : undefined;

    // VERBOSE reads — the agent asked for the whole document, so author the FULL
    // phase footer via the shared composer (a pure helper; the seat still owns
    // the decision to return it).
    if (ctx.verbose) {
      const baseUrl = await ctx.workspaceUrl(memexId);
      const orgBlocks = ctx.getOrgBlocksForNudge
        ? await ctx.getOrgBlocksForNudge()
        : undefined;
      let fullHandoff: string | undefined;
      // spec-656 dec-3 (ac-3): never on a read of a Spec's item — the handoff is the
      // Spec's working prompt ("You are working in …"), and the reader may be working
      // on a different Spec. It also leaves the handoff claim unspent for that Spec.
      if (ctx.sessionId && !ctx.readsItem) {
        const handoffButtonId = HANDOFF_BUTTON_BY_PHASE[phase];
        const handoffContext = handoffButtonId
          ? handoffInterpolationContext(baseUrl, state.doc)
          : undefined;
        // spec-510 t-4: the claim is now async (it may hit the shared store).
        // It MUST stay LAST in this chain — `&&` short-circuits, so the claim is
        // made only when a handoff would actually be delivered. Awaiting it
        // above the other two conditions would consume a claim on every verbose
        // read of a Spec that has no handoff at all: HANDOFF_BUTTON_BY_PHASE is
        // a Partial, and draft and done are not in it.
        if (
          handoffButtonId &&
          handoffContext &&
          (await claimFullHandoffDelivery(
            ctx.userId,
            ctx.sessionId,
            state.doc.id,
            state.doc.status,
          ))
        ) {
          // spec-263 dec-2 (ac-9): compose WITH the Org appends already fetched
          // above — the same composition the UI button and get_prompt use, so
          // there is exactly one server-side behaviour for the handoff prompt.
          fullHandoff =
            toButtonPrompt({
              dataset: BASE_SCAFFOLD,
              buttonId: handoffButtonId,
              context: handoffContext,
              orgBlocks,
            }) ?? undefined;
        }
      }
      // spec-510 t-3 (dec-1, dec-3): apply the guidance cadence HERE, at the
      // seat, because the decision needs a session and the renderer has none.
      // The projector stays pure; we hand the renderer a composed string exactly
      // as spec-203 does for `fullHandoff` one field along.
      //
      // The input is built by the SAME constructor the renderer uses, so the
      // blocks we claim against cannot drift from the blocks it would emit.
      //
      // `cadenceKey` is undefined on a stateless MCP path, an unbound chat, or
      // the first call of a conversation (t-10). `composeCadencedGuidance` then
      // returns undefined and the renderer projects as it always has — the
      // fallback is today's behaviour, not an error.
      // DEFENCE IN DEPTH — and the distinction is worth stating, because an
      // earlier version of this comment claimed more (PR #740 round-2 → round-5,
      // M-16). NEITHER shipped resolver can actually reject today:
      // `mcpCadenceKey` is `async () => sessionId`, and `conversationCadenceKey`
      // goes through `conversationIdFor`, which catches its own DB error and
      // returns null. So the log in resolveCadenceKey is unreachable in shipped code.
      //
      // Kept anyway, for two reasons. `ctx.cadenceKey` is typed as an arbitrary
      // thunk, so a third surface — or a future rewrite of either resolver that
      // stops swallowing — reintroduces the hazard silently. And what it guards
      // against is severe out of proportion to its cost: an unguarded throw here
      // reaches this function's catch, which returns a footer with no guidance,
      // no handoff, no AC nag, no activity and no state line.
      //
      // The contract already says an unresolvable key yields undefined and the
      // caller emits in full, so a lookup that FAILED folds into that same case
      // rather than becoming a second kind of outcome.
      //
      // The claim loop below is the opposite case: `claimOnce` really can throw,
      // and that guard fixes a live path.
      // (spec-656: the key is resolved once per response, above, by resolveCadenceKey.)
      const cadenced = await composeCadencedGuidance(
        cadenceKey,
        toNudgeBlocks(
          nudgeInputFor(state.doc, phase, {
            tool: ctx.toolName,
            operation: ctx.toolOperation,
            orgBlocks,
            // spec-510 t-5: the seat reads ctx.channel for the first time here.
            channel: ctx.channel,
          }),
        ),
        // spec-510 t-13: the pointer is phase-scoped, so the phase reaches the
        // composer rather than being guessed inside it.
        phase,
        // spec-538 dec-12 A: the room left under the declared ceiling. The body
        // was budgeted against a PREDICTED footer (t-16); if the prediction was
        // wrong and the full blocks no longer fit, the composer emits the
        // pointer and claims nothing. Undefined off the choke point.
        ctx.responseBodyChars === undefined
          ? undefined
          : guidanceRoomChars({
              bodyChars: ctx.responseBodyChars,
              handoffChars: (fullHandoff ?? toHandoffEssence(BASE_SCAFFOLD, phase) ?? "").length,
            }),
      );
      // spec-538 dec-13 (PR #848 M1): the draft/specify footer names each open
      // decision by a canonical ref, which needs the Memex's slugs. Fetched only
      // when that list will actually render [per std-39]; a failed lookup names
      // no ref rather than a bare handle.
      const namesOpenDecisions =
        (phase === "draft" || phase === "specify") && state.decs.some((d) => d.status === "open");
      const slugs = namesOpenDecisions
        ? ((await memexSlugsById(memexId).catch((err) => {
            // eslint-disable-next-line no-console
            console.error("[guidance-envelope] memex slugs unavailable — open decisions named without refs:", err);
            return null;
          })) ?? undefined)
        : undefined;
      let acVerifications: AcWithVerification[] | undefined;
      const nagId = `ac-nag:${docId}`;
      if (phase === "build") {
        try {
          const rows = await acRows();
          acVerifications = rows.filter((r) => r.ac.status === "active");
        } catch {
          acVerifications = undefined;
        }
        // spec-656 (ac-2): the UNTESTED part of the warning is rationed once per Spec
        // per session, under the same claim as the terse branch's. A FAILING AC is a
        // safety signal, like the paused and superseded lines: never rationed.
        if (acVerifications?.some((r) => r.verificationState === "untested")) {
          rationed.push({ id: nagId, text: nagId });
        }
      }
      // spec-656 (ac-1, ac-3): the handoff slot the renderer would otherwise fill
      // with the essence on EVERY verbose response. The seat decides it instead:
      // a full handoff stands as before (and counts as the essence seen); an item
      // read names the Spec's phase; otherwise the essence is rationed with the
      // terse branch's claim, and after first sight nothing stands in for it but
      // the cadence pointer (once — the guidance blocks may already carry it).
      const essenceId = `essence:${docId}:${phase}`;
      const essence = toHandoffEssence(BASE_SCAFFOLD, phase);
      let handoff: string | undefined;
      if (fullHandoff) {
        rationed.push({ id: essenceId, text: "" });
      } else if (ctx.readsItem) {
        handoff = specPhaseLine(state.doc.handle, phase);
      } else if (essence && cadenced?.text === cadenceDeferPointer(phase)) {
        // spec-538 dec-12 A: the seat held the guidance back for room and claims
        // NOTHING on such a response, so the essence is not claimed here either: it
        // is emitted as before (its length is already reserved) and stays due.
        handoff = undefined;
      } else if (essence) {
        const pointer = cadencePointer(phase);
        rationed.push({
          id: essenceId,
          text: ctx.toolOperation !== "get:prompt" ? `${essence}\n${GET_PROMPT_PROSE.pointer}` : essence,
          pointer: cadenced?.text.includes(pointer) ? "" : pointer,
        });
      }
      const shownVerbose = await composeRationedLines(cadenceKey, rationed);
      replacesLine = shownVerbose.get(replacesId);
      if (rationed.some((r) => r.id === nagId) && shownVerbose.get(nagId) === undefined) {
        // Already shown this session: keep only the failing rows, which always render.
        const failing = acVerifications?.filter((r) => r.verificationState === "failing");
        acVerifications = failing && failing.length > 0 ? failing : undefined;
      }
      if (rationed.some((r) => r.id === essenceId) && !fullHandoff) handoff = shownVerbose.get(essenceId) ?? "";
      const nudge =
        ctx.toolName || orgBlocks || fullHandoff || cadenced || slugs || handoff !== undefined
          ? { tool: ctx.toolName, operation: ctx.toolOperation, orgBlocks, fullHandoff, handoff, guidance: cadenced?.text, channel: ctx.channel, slugs }
          : undefined;
      const footer = formatSpecGuidanceBody(
        state.doc,
        state.decs,
        state.tasks,
        nudge,
        acVerifications,
      );
      // ⚠ THE BYTE RECORD IS NOT HERE ANY MORE (spec-510 t-13, ac-27). It used
      // to be `recordCadenceBytes(cadenceKey, footer?.length ?? 0)` on this
      // line, and the footer is the wrong quantity: after suppression it drops
      // from ~10,700 chars to 84, so the counter slowed by an order of magnitude
      // exactly when suppression began — while what actually fills an agent's
      // context is the PAYLOAD this seat never sees (one measured `get_doc`
      // returned 92,070 chars).
      //
      // It now runs at the choke point, where body + envelope are assembled and
      // the whole response exists. The claim-first/record-after ordering that
      // this comment used to protect still holds: the claims happen here, the
      // record happens strictly after, one frame up.
      // spec-219 ac-10 / dec-4: the AC-coverage HEADER is composed HERE (the one
      // seat), not in the get_doc handler. It is the get_doc-verbose-only surface
      // — emitted only when this is a `get_doc` call (the coverage summary above
      // the doc body), with NO header delimiter (the `**AC coverage:**` line is
      // self-labelling and re-derivable, so it is not persisted). The choke point
      // prepends it above the body, byte-identical to the former header block.
      const header =
        readTool === "get_doc"
          ? (await formatCoverageHeader(memexId, docId, state.doc.docType)) || undefined
          : undefined;
      // spec-122 dec-7 — the ACTIVITY/collision block rides this same footer seat
      // (ac-23: no new MCP tool). Scoped to the get_doc ORIENT call agents make
      // before picking up a task (dec-7), so a mutation's output contract is
      // untouched. Appended to the guidance body so it flows through the one seat.
      const activity =
        readTool === "get_doc" ? await craftActivityBlock(memexId, docId, ctx.userId) : null;
      const body = activity ? `${footer ?? ""}${footer ? "\n\n" : ""}${activity}` : footer;
      // spec-249 — the status overview LEADS the verbose footer too (flag-agnostic).
      const bodyWithOverview =
        [orientOverview, milestoneLine, body].filter((s): s is string => Boolean(s)).join("\n\n") ||
        undefined;
      return compose(withLead(header), withSteer(bodyWithOverview));
    }

    // TERSE build-loop calls — author a LEAN, situational footer here. This is
    // the seat where the steering logic lives and grows (per tool, per user, per
    // signal). Starting policy: the phase essence ("what's my job this phase")
    // plus, in build, the AC nag — the highest-value methodology steer. The body
    // is DELIMITER-LESS (spec-219 ac-7): the choke point frames it.
    const lines: string[] = [];
    // spec-249 — the status overview LEADS the terse footer (most prominent point
    // of the guidance channel), on every orientation read. Flag-agnostic: the same
    // overview the verbose branch leads with.
    if (orientOverview) lines.push(orientOverview);
    if (milestoneLine) lines.push(milestoneLine);
    // spec-219 Phase 2b (comb-through): a surgical per-(tool, transition) steer —
    // a slot signal or a STEER_BY_TOOL entry — REPLACES the generic phase essence.
    // The agent gets told its NEXT MOVE, not re-lectured on the whole phase on
    // every call. The essence remains as the FALLBACK only when this (tool, phase)
    // has no surgical steer of its own.
    const hasSurgicalSteer = Boolean(slot) || Boolean(toolSteer);
    // spec-656 (ac-1): the essence is said ONCE per Spec and phase per session
    // (`essence:${docId}:${phase}`); after that a pointer and a one-line next step.
    const essenceId = `essence:${docId}:${phase}`;
    const nagId = `ac-nag:${docId}`;
    let essencePointer: string | undefined;
    if (ctx.readsItem) {
      // spec-656 dec-3 (ac-3): a read of a Spec's item — perhaps another Spec's —
      // names the Spec's phase; it never hands the caller that Spec's working prompt.
      lines.push(specPhaseLine(state.doc.handle, phase));
    } else if (!hasSurgicalSteer) {
      const essence = toHandoffEssence(BASE_SCAFFOLD, phase);
      if (essence) {
        // spec-263 dec-4 (ac-11): the get_prompt pointer rides the essence
        // line — this terse seat covers the get_doc orient call AND the
        // assess_spec phase-mode response (neither has a surgical steer).
        // Suppressed on the prompt read's own responses (get(view: prompt), formerly
        // get_prompt): the body IS the prompt.
        const text = ctx.toolOperation !== "get:prompt" ? `${essence}\n${GET_PROMPT_PROSE.pointer}` : essence;
        essencePointer = cadencePointer(phase);
        rationed.push({ id: essenceId, text, pointer: essencePointer });
      }
    } else if (signal?.kind === "doc_transition") {
      // The transition footer has just delivered this phase's essence in full, so
      // the session has seen it: claim it, so the next read does not repeat it.
      rationed.push({ id: essenceId, text: "" });
    }
    let failingLine: string | null = null;
    if (phase === "build") {
      const nag = await craftUntestedAcNag(acRows);
      // spec-656: only the untested part is rationed; a failing AC is a safety
      // signal and rides every response, like the paused and superseded lines.
      if (nag.untested) rationed.push({ id: nagId, text: nag.untested });
      failingLine = nag.failing;
    }
    // ONE claim for every rationed line on this response (dec-1) [per std-39].
    const shown = await composeRationedLines(cadenceKey, rationed);
    replacesLine = shown.get(replacesId);
    const essenceShown = shown.get(essenceId);
    if (essenceShown) {
      lines.push(essenceShown);
      // Shown earlier this session: the pointer, plus the next step. An orientation
      // read already leads with the overview, which carries it.
      if (essenceShown === essencePointer && !orientOverview) {
        const next = await craftStatusOverview(state, phase, lead.pauseOverridden, acRows);
        if (next) lines.push(next);
      }
    }
    if (failingLine) lines.push(failingLine);
    const nagShown = shown.get(nagId);
    if (nagShown) lines.push(nagShown);
    // spec-122 dec-7 — the ACTIVITY/collision block (ac-23/ac-24), scoped to the
    // get_doc orient call so mutation tools' terse footers are unchanged.
    const activity =
      readTool === "get_doc" ? await craftActivityBlock(memexId, docId, ctx.userId) : null;
    if (activity) lines.push(activity);
    return compose(withLead(undefined), withSteer(lines.length > 0 ? lines.join("\n") : undefined));
  } catch {
    // The phase/guidance composition failed — but the lead (supersession, pause) is
    // independent of it and must survive, or a reader of a superseded or paused Spec
    // loses the one line that tells them not to act on it, or to ask first.
    return compose(withLead(undefined), undefined);
  }
}

// spec-122 dec-7 (ac-23 / ac-24) — compose the get_doc ACTIVITY/presence block:
// the most recent MATERIAL change + who, who is live in the spec right now, and
// an ADVISORY collision line when another session is materially advancing the
// spec (an AC delta, a phase move, or task churn by a DIFFERENT actor recently).
// Advisory only — never blocks, never aborts; best-effort, never throws.
const ACTIVITY_RECENT_LIMIT = 8;

const MATERIAL_WINDOW_MS = 10 * 60 * 1000; // "recently" for the collision predicate

// Kinds whose appearance is MATERIAL advancement (vs. a comment / read). A phase
// move shows up as an activity_log status_changed row (kind 'activity_log').
const MATERIAL_KINDS: ReadonlySet<string> = new Set([
  "ac",
  "task",
  "decision",
  "activity_log",
  "test_event",
]);

// The b-36 hard cut — canonical refs in, NO raw UUIDs out — is a live smoke
// invariant (authed.smoke.test.ts). The ACTIVITY footer is composed from
// activity_view, whose activity_log arm replays IMMUTABLE historical narratives:
// a row written before the spec-122 narrative fix can still read "created
// doc_member <uuid>", which a forward-only narrative fix can't rewrite. So the
// footer guards itself via the shared stripUuids (below) and never lets a
// UUID-bearing actor name through. Belt-and-suspenders for the invariant.
//
// A resolved actor name that contains a raw UUID (an unattributed actor_raw,
// say) is not a name — drop it so the caller falls back to "someone".
function sanitizeActorName(name: string | null): string | null {
  if (!name) return null;
  return containsUuid(name) ? null : name;
}

function agoLabel(at: Date, now: number): string {
  const ms = Math.max(0, now - at.getTime());
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export async function craftActivityBlock(
  memexId: string,
  docId: string,
  currentUserId: string,
): Promise<string | null> {
  try {
    const [rows, present] = await Promise.all([
      listActivityView(memexId, { specRef: docId, limit: ACTIVITY_RECENT_LIMIT }),
      listPresent(memexId, docId),
    ]);
    const now = Date.now();
    const lines: string[] = [];

    // spec-122 ac-25/26 — resolve each row's free-form test_events actor
    // (actor_raw) to a display WHO + unifying user_id. Batched (one query) over
    // the page; non-test arms already carry a write-time actor_name and skip the
    // resolver. A match renders the user's display name and carries their user_id
    // (ac-25); a miss renders the raw string verbatim, never collapsed (ac-26).
    const whoByRaw = await resolveTestEventActors(rows.map((r) => r.actorRaw));
    const whoOf = (
      r: (typeof rows)[number],
    ): { name: string | null; userId: string | null } => {
      if (r.actorName) return { name: r.actorName, userId: r.actorUserId };
      const w = r.actorRaw ? whoByRaw.get(r.actorRaw.trim()) : undefined;
      return { name: w?.display ?? r.actorRaw ?? null, userId: w?.userId ?? r.actorUserId };
    };

    // Most recent material change + who.
    const recent = rows.find((r) => MATERIAL_KINDS.has(r.kind));
    if (recent) {
      const who = sanitizeActorName(whoOf(recent).name) ?? "someone";
      const what = recent.narrative ?? `${recent.action ?? "changed"} ${recent.kind}`;
      lines.push(`recent: ${what} — ${who} ${agoLabel(recent.at, now)}`);
    }

    // Live presence, excluding the caller.
    const others = present.filter((p) => p.actorUserId !== currentUserId);
    if (others.length > 0) {
      const names = [
        ...new Set(others.map((p) => sanitizeActorName(p.actorName) ?? "someone")),
      ].join(", ");
      lines.push(`present now: ${names}`);
    }

    // The advisory collision line: a DIFFERENT actor materially advancing recently.
    // A test_events flip carries no actor_user_id on the row, so resolve WHO first
    // (ac-25): that both names the actor and lets a CI identity resolving to the
    // CALLER be correctly excluded rather than mislabelled as "another session".
    const advancing = rows.find((r) => {
      if (!MATERIAL_KINDS.has(r.kind)) return false;
      if (now - r.at.getTime() > MATERIAL_WINDOW_MS) return false;
      const { userId } = whoOf(r);
      return userId !== null && userId !== currentUserId;
    });
    if (advancing) {
      const who = sanitizeActorName(whoOf(advancing).name) ?? "another session";
      lines.push(
        `⚠ ${who} is actively advancing this spec right now — coordinate before you pick it up. ` +
          `(Advisory only; proceed if you mean to.)`,
      );
    }

    if (lines.length === 0) return null;
    // Final guarantee for the b-36 invariant: a historical activity_log narrative
    // replayed here can still carry a raw UUID ("created doc_member <uuid>") that
    // the per-field guards above don't own — strip any surviving UUID token from
    // the composed block so get_doc never emits one (the authed smoke's hard cut).
    return stripUuids(["── ACTIVITY ──", ...lines].join("\n"));
  } catch {
    return null;
  }
}

/**
 * Lean steering lines for the terse footer: the active ACs whose latest tagged test
 * FAILS (never rationed — spec-656), and those with no passing test yet (rationed by
 * the seat), each named, with the methodology push. Null where there are none.
 * Best-effort; never throws.
 */
async function craftUntestedAcNag(
  acRows: () => Promise<AcWithVerification[]>,
): Promise<{ untested: string | null; failing: string | null }> {
  try {
    const rows = (await acRows()).filter((r) => r.ac.status === "active");
    const failing = rows.filter((r) => r.verificationState === "failing");
    const untested = rows.filter((r) => r.verificationState !== "verified" && r.verificationState !== "failing");
    const handles = (set: AcWithVerification[]) => set.map((r) => `ac-${r.ac.seq}`).join(", ");
    const noun = (n: number) => `acceptance criteri${n === 1 ? "on" : "a"}`;
    return {
      failing:
        failing.length === 0
          ? null
          : `\n⚠ ${failing.length} failing ${noun(failing.length)} (${handles(failing)}). Fix the code or the test, then re-run.`,
      untested:
        untested.length === 0
          ? null
          : `\n⚠ ${untested.length} untested ${noun(untested.length)} (${handles(untested)}). Write the tagged test before you move on — don't go dark.`,
    };
  } catch {
    return { untested: null, failing: null };
  }
}

/** The orientation READ surfaces the overview rides (ac-2). Every one of these
 *  resolves a single Spec, so each already flows through this seat at the choke
 *  point — the overview just needs to be emitted for them, on terse AND verbose.
 *  A named set so the surface is one edit to widen. Mutations are deliberately
 *  excluded: the overview is read-path only and never touches a mutation footer. */
const ORIENT_READ_TOOLS = toolNameSet([
  "get_doc",
  "assess_spec",
]);
/** The orientation reads that are one verb of a multi-verb tool. */
const ORIENT_READ_OPERATIONS = operationSet(["list:acs"]);

export interface StatusFacts {
  handle: string; // "spec-249"
  phase: Phase;
  decisionsTotal: number; // non-deleted decisions
  decisionsUnresolved: number; // open + candidate
  openDecisions: string[]; // dec-N handles, status open
  /** resolved decisions with no active implementation AC hanging off them. */
  resolvedDecisionsWithoutImplAc: string[]; // dec-N handles
  scopeAcsActive: number;
  tasksTotal: number;
  incompleteTasks: string[]; // t-N handles, status !== complete
  acsTotal: number; // active ACs
  untestedAcs: string[]; // ac-N handles, verificationState 'untested' (no test)
  failingAcs: string[]; // ac-N handles, verificationState 'failing' (red test)
  // spec-521 dec-5 (ac-7): the successor's handle when this Spec has been
  // superseded, else null. Present so the readiness roll-up can stop presenting a
  // superseded Spec's open decisions and incomplete tasks as commitments — they are
  // history, and nagging an agent to resolve them sends it to work nobody wants.
  supersededBy: string | null;
  // spec-589 dec-5 (ac-16): whether the Spec is paused. A paused Spec's next step is
  // to ask the person, not the phase's next piece of work.
  paused: boolean;
  // spec-589 dec-1: whether THIS caller has proceeded past the current pause. Their
  // agent was told to carry on, so its next step is the ordinary one.
  pauseOverridden: boolean;
}

/**
 * spec-249 ac-5 — the single next ACTION, phase-aware and concrete. Derived from
 * the most pressing GAP in state: a FAILING ac (a red test) is the loudest signal
 * in any phase and outranks everything; then phase-shaped progression. When the
 * spec is done it offers no forward action.
 */
function statusNextAction(f: StatusFacts): string {
  // spec-521 dec-5 (ac-7) — a superseded Spec's open decisions and incomplete tasks
  // STOP COUNTING AS COMMITMENTS. This short-circuits above the failing-AC rule
  // deliberately: even a red test on a superseded Spec is not work to pick up, and
  // pointing an agent at it is precisely the wasted reconciliation this Spec exists
  // to stop. The census above still reports the true numbers; what changes is that
  // none of them is presented as the next thing to do.
  if (f.supersededBy) {
    return `nothing here — superseded by ${f.supersededBy}; work from that Spec instead`;
  }
  // spec-589 dec-5 (ac-16) — a paused Spec's next step is to ask, so it outranks the
  // failing-AC rule and every phase step below: fixing a red test IS working on the
  // Spec. It sits after the superseded branch, which wins because a superseded Spec
  // has nothing to do at all. A caller who proceeded past this pause (dec-1) falls
  // through to the ordinary step: the person already answered the ask.
  if (f.paused && !f.pauseOverridden) return PAUSED_NEXT_ACTION;
  // ac-4 — a regression reads louder than an absence: failing wins everywhere.
  if (f.failingAcs.length > 0) {
    return `fix the failing test for ${f.failingAcs[0]}`;
  }
  switch (f.phase) {
    case "draft":
    case "specify": {
      if (f.openDecisions.length > 0) {
        return `resolve ${f.openDecisions[0]}, then give it an implementation AC`;
      }
      if (f.resolvedDecisionsWithoutImplAc.length > 0) {
        return `give ${f.resolvedDecisionsWithoutImplAc[0]} an implementation AC (ac(verb: "create") kind:implementation)`;
      }
      if (f.scopeAcsActive === 0) {
        return `pin down what "done" means as scope ACs (ac(verb: "create") kind:scope)`;
      }
      return "move to build (spec({verb:'update', status:'build'}))";
    }
    case "build": {
      if (f.tasksTotal === 0) {
        return 'break the narrative into tasks (task(verb: "create"))';
      }
      if (f.incompleteTasks.length > 0) {
        return `complete ${f.incompleteTasks[0]}`;
      }
      if (f.untestedAcs.length > 0) {
        return `write the tagged test for ${f.untestedAcs[0]}`;
      }
      return "move to verify (spec({verb:'update', status:'verify'}))";
    }
    case "verify": {
      if (f.untestedAcs.length > 0) {
        return `write or run the tagged test for ${f.untestedAcs[0]}`;
      }
      return "run assess_spec target:done, then hand to a human to sign off";
    }
    case "done":
      return "none — spec is done (reopen with spec(verb: update) only if something must change)";
  }
}

/**
 * spec-249 ac-1/ac-3/ac-4/ac-5 — synthesize the status overview line from the
 * fact sheet. Pure (no DB, no clock): a deterministic projection of state, so it
 * is unit-tested directly and is LIVE by construction. The census is FULL — every
 * dimension every call (decisions total/unresolved, tasks total/incomplete, ACs
 * total/untested/failing) — never a phase-narrowed subset (ac-1), with failing
 * surfaced distinctly from untested (ac-4).
 */
export function composeStatusOverview(f: StatusFacts): string {
  const census =
    `decisions: ${f.decisionsTotal} (${f.decisionsUnresolved} unresolved)` +
    ` · tasks: ${f.tasksTotal} (${f.incompleteTasks.length} incomplete)` +
    ` · ACs: ${f.acsTotal} (${f.untestedAcs.length} untested, ${f.failingAcs.length} failing)`;
  return `${f.handle} · ${f.phase} · ${census} · Next: ${statusNextAction(f)}.`;
}

/**
 * spec-249 — gather the full census from current state and render the overview.
 * Best-effort: any lookup miss returns null (the read simply omits the overview)
 * rather than costing the tool its result. Called ONLY from
 * composeGuidanceEnvelope (ac-6: the single seat).
 */
async function craftStatusOverview(
  state: FullDocState,
  phase: Phase,
  pauseOverridden: boolean,
  readAcRows: () => Promise<AcWithVerification[]>,
): Promise<string | null> {
  try {
    const acRows = await readAcRows();
    const activeAcs = acRows.filter((r) => r.ac.status === "active");
    const implAcs = activeAcs.filter((r) => r.ac.kind === "implementation");
    const scopeAcs = activeAcs.filter((r) => r.ac.kind === "scope");
    // ac-4 — 'untested' (no test yet) and 'failing' (a red test) are distinct
    // census buckets; 'stale'/'verified' count as neither gap.
    const untestedAcs = activeAcs
      .filter((r) => r.verificationState === "untested")
      .map((r) => `ac-${r.ac.seq}`);
    const failingAcs = activeAcs
      .filter((r) => r.verificationState === "failing")
      .map((r) => `ac-${r.ac.seq}`);

    // Which resolved decisions still have no implementation AC hanging off them.
    const coveredDecisionIds = new Set(
      implAcs.flatMap((r) =>
        r.parents.filter((p) => p.kind === "decision").map((p) => p.id),
      ),
    );
    const liveDecs = state.decs.filter((d) => d.status !== "deleted");
    // spec-521 (ac-7): resolve the successor's HANDLE (not its uuid — std-10) so the
    // roll-up can name where the work actually lives now.
    let supersededByHandle: string | null = null;
    if (state.doc.supersededByDocId) {
      const successor = await db.query.documents.findFirst({
        where: eq(documents.id, state.doc.supersededByDocId),
        columns: { handle: true },
      });
      supersededByHandle = successor?.handle ?? null;
    }
    const facts: StatusFacts = {
      handle: state.doc.handle,
      phase,
      supersededBy: supersededByHandle,
      paused: state.doc.pausedAt != null,
      pauseOverridden,
      decisionsTotal: liveDecs.length,
      decisionsUnresolved: liveDecs.filter(
        (d) => d.status === "open" || d.status === "candidate",
      ).length,
      openDecisions: state.decs
        .filter((d) => d.status === "open")
        .map((d) => `dec-${d.seq}`),
      resolvedDecisionsWithoutImplAc: state.decs
        .filter((d) => d.status === "resolved" && !coveredDecisionIds.has(d.id))
        .map((d) => `dec-${d.seq}`),
      scopeAcsActive: scopeAcs.length,
      tasksTotal: state.tasks.length,
      incompleteTasks: state.tasks
        .filter((t) => t.status !== "complete")
        .map((t) => `t-${t.seq}`),
      acsTotal: activeAcs.length,
      untestedAcs,
      failingAcs,
    };
    return composeStatusOverview(facts);
  } catch {
    return null;
  }
}

// spec-203 Layer 2 (dec-2): build the {namespace}/{memex}/{handle}/{title}/{url}
// interpolation context the full handoff prompt needs, from the workspace URL
// (origin/<namespace>/<memex>, the same `baseUrl` formatState already holds) and
// the doc. Returns undefined when the URL can't be parsed (e.g. the in-app
// agent's no-op empty workspace URL), in which case the footer keeps the
// token-free essence rather than emitting an un-interpolated full prompt.
export function handoffInterpolationContext(
  workspaceUrl: string,
  doc: { handle: string; title: string },
): { namespace: string; memex: string; handle: string; title: string; url: string } | undefined {
  if (!workspaceUrl) return undefined;
  let pathname: string;
  try {
    pathname = new URL(workspaceUrl).pathname;
  } catch {
    return undefined;
  }
  const segs = pathname.split("/").filter(Boolean);
  if (segs.length < 2) return undefined;
  const memex = segs[segs.length - 1];
  const namespace = segs[segs.length - 2];
  return {
    namespace,
    memex,
    handle: doc.handle,
    title: doc.title,
    // Spec docs render under /specs/ (refs.ts DB_DOC_TYPE_TO_URL); the handoff
    // only fires for specs, so the path segment is fixed.
    url: `${workspaceUrl}/specs/${doc.handle}`,
  };
}

/**
 * spec-207 dec-1 — the single source of truth for the one-line AC coverage
 * summary an agent reads to judge "is this Spec done?". Consumed by BOTH
 * renderers — `formatCoverageHeader` (the get_doc doc-state header) and the
 * `list_acs` handler — so the contract can't silently drift between them again.
 * The two had already drifted in wording, and a `kind`-filtered `list_acs` once
 * read fully green while scope ACs sat untested (the spec-201 false-done).
 *
 * Contract:
 *  - LEADS WITH THE GAP: the count of not-verified ACs (untested + failing) and
 *    their handles (`ac-1 ac-2 …`). The honest signal is never demoted to a
 *    tail clause. (ac-1)
 *  - No "verified (of covered)" headline — that trophy reads *better* the more
 *    ACs you leave untested. Any percentage is denominated over the TOTAL rows
 *    in the set, never the self-selecting covered subset. (ac-2)
 *  - `hiddenByFilter` (list_acs only): when a kind/status filter shrank the set,
 *    state how many active ACs fall outside it, so a filtered view can't
 *    silently understate the gap. (ac-3)
 *
 * Pure over the `rows` it's handed (no DB, no clock). `stale` and `accepted`
 * count as covered / not-a-gap, mirroring the spec-121 nag footer.
 *
 * spec-566 dec-2 — THE HELPER OWNS THE POPULATION. It is handed every row and
 * filters to `active` itself; superseded criteria leave the maths and are
 * counted beside it (ac-13). Callers must NOT pre-filter: the two call sites had
 * silently diverged — `formatCoverageHeader` passed an active-only set while the
 * `list_acs` handler passed the unfiltered one, so the same Spec read two
 * different coverage sentences depending on which tool you called. Moving the
 * rule in here is what makes dec-1's "one shared helper" true about the NUMBER,
 * not just the wording.
 */
export function formatAcCoverageSummary(
  rows: AcWithVerification[],
  opts: { hiddenByFilter?: number; supersededTotal?: number; overrides?: number } = {},
): string {
  const live = rows.filter((r) => isLiveAcStatus(r.ac.status));
  // dec-2 — `supersededTotal` exists for ONE case, and it is the case that
  // matters most: `list_acs({ status: 'active' })`. That filter hands this helper
  // no superseded rows at all, so a count derived from `rows` would be zero and
  // the retirement would be invisible to the exact query an agent runs to ask
  // "is this Spec done?". `hiddenByFilter` does not cover it either — it counts
  // only ACTIVE ACs outside the filter, which is zero by construction here. The
  // handler therefore counts over the UNFILTERED set and passes it in.
  const superseded =
    opts.supersededTotal ?? rows.filter((r) => r.ac.status === "superseded").length;
  const total = live.length;
  const s = total === 1 ? "" : "s";
  const notVerified = live.filter(
    (r) =>
      r.verificationState === "untested" || r.verificationState === "failing",
  );
  const covered = live.filter((r) => r.tests.length > 0).length;
  const pctCovered = total === 0 ? 0 : Math.round((covered / total) * 100);

  const gapLead =
    notVerified.length === 0
      ? `0 of ${total} AC${s} not verified`
      : `${notVerified.length} of ${total} AC${s} NOT VERIFIED: ${notVerified
          .map((r) => `ac-${r.ac.seq}`)
          .join(" ")}`;

  const parts = [gapLead, `${pctCovered}% covered (of ${total})`];

  // dec-2 / dec-7 — beside the maths, never inside it. Silent at zero, so every
  // Spec that has never superseded a criterion nor overridden its gate reads
  // exactly as it did before any of this existed.
  parts.push(
    ...coverageAnnotationLabels({
      superseded,
      // spec-583 dec-5 point 7 — read from the live rows' derived verdict.
      revised: countRevisedUnproven(live),
      overrides: opts.overrides ?? 0,
    }),
  );

  if (opts.hiddenByFilter && opts.hiddenByFilter > 0) {
    const h = opts.hiddenByFilter;
    parts.push(
      `⚠ ${h} active AC${h === 1 ? "" : "s"} outside this filter (not counted above)`,
    );
  }

  return parts.join(" · ");
}

/**
 * Render a one-line coverage header for a Spec, suitable for prepending to a
 * verbose doc-state dump. Returns "" when the Spec has no ACs (no signal),
 * or when the doc isn't a Spec.
 */
async function formatCoverageHeader(
  memexId: string,
  briefId: string,
  docType: string,
): Promise<string> {
  if (docType !== "spec") return "";
  try {
    const rows = await listAcsForBriefWithVerification(memexId, briefId);
    // spec-566 dec-2: the helper owns the population now — hand it everything.
    // The header still stays silent when the Spec has no live criteria AND has
    // superseded none, because there is genuinely no coverage signal; a Spec
    // that retired all of its criteria DOES get a header, saying so.
    const live = rows.filter((r) => isLiveAcStatus(r.ac.status));
    const superseded = rows.filter((r) => r.ac.status === "superseded");
    // spec-566 dec-7 (ac-22): the override count rides on the same line. Read
    // per header rather than threaded through, because the header is composed
    // from the Spec id alone and this is one indexed COUNT over a tiny slice.
    const overrides = (await countGateOverridesForBriefs(memexId, [briefId])).get(briefId) ?? 0;
    if (live.length === 0 && superseded.length === 0 && overrides === 0) return "";
    return `**AC coverage:** ${formatAcCoverageSummary(rows, { overrides })}\n\n`;
  } catch {
    return "";
  }
}
