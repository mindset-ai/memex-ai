// spec-464 dec-2 / dec-24: the PHASE GATE.
//
// Sits at the single tool-dispatch seam (services/spec-traffic.ts
// runToolWithSpecTraffic), BEFORE the handler writes, alongside
// enforceCheckoutGate. An ahead-of-phase agent tool call — the tool's
// `homePhase` strictly later than the Spec's current phase — is REFUSED with a
// teaching message drawn from the scaffold catalog; the handler never runs, no
// write, no phase move. Behind-phase and in-phase calls run normally.
//
// Channel posture (dec-2 / dec-23):
//   - `mcp` and `in_app_agent` are gated IDENTICALLY.
//   - `rest_ui` (the human web UI) is NEVER phase-gated — the always-open
//     escape valve. (It doesn't route through this seam today; the guard is
//     belt-and-suspenders so the invariant holds if that ever changes.)
//
// Outcomes:
//   throw ValidationError  → hard refusal (ahead-of-phase) or done-reopen. The
//                            message is surfaced to the agent verbatim.
//   return string          → an advisory / nudge to append to the response
//                            (draft planning nudge dec-3/5; behind advisory dec-21).
//   return null            → allowed, no note (in-phase, ungated, rest_ui, done+cross-cutting).
//
// The teaching PROSE lives in the scaffold catalog (PHASE_GATING_CATALOG,
// scaffold-data.ts) per std-15/dec-24 — this module holds only the gate LOGIC,
// so a change to a tool's home phase (manifest) or a refusal string (scaffold)
// takes effect with no edit here (ac-24). This generalizes the spec-327
// createTask guard from one tool to the manifest-driven set.

import { ValidationError } from "../types/errors.js";
import {
  isForwardTransition,
  operationsOf,
  resolveOperation,
  toolManifest,
  PHASE_GATING_CATALOG,
  type HomePhase,
  type ToolManifestEntry,
  type PhaseGateGroup,
} from "@memex/shared";
import { isSpecStatus, type SpecStatus } from "../types/roles.js";
import {
  operationSet,
  type ToolCtx,
} from "../agent/handlers/tool-contract.js";

const manifestByName: ReadonlyMap<string, ToolManifestEntry> = new Map(
  toolManifest.map((e) => [e.name, e]),
);

// spec-511 t-8 (dec-6): every rule below is decided per OPERATION — the
// `"<tool>:<verb>"` the call performs, with that verb's own homePhase — never per
// tool name, so a fold that puts verbs of different phases in one tool keeps each
// verb's gate. (t-13 kept `ac` all-specify anyway, for the creation surface: the
// home-null supersession verbs went to ac_supersession.)

// dec-18: narrative section operations are NEVER ahead-gated (they run in every
// working phase), but the done-reopen rule (dec-22) DOES apply to them — so
// they count as spec primitives for the done check even though homePhase=null.
// spec-511 t-12: edit (spec-503's edit_section, left out of this set when it shipped)
// and restore change the narrative exactly as update and delete do.
const NARRATIVE_SECTION_OPERATIONS = operationSet([
  "section:add",
  "section:update",
  "section:edit",
  "section:retitle",
  "section:delete",
  "section:restore",
]);

// The task/bridge operations (home 'build'). convert-to-task / kick-from-task
// mint or destroy a TASK, so they follow the task rules, not the issue rules (dec-19).
const TASK_OPERATIONS = operationSet([
  "task:create",
  "task:update",
  "task_delete:delete",
  "issue:convert-to-task",
  "kick_task_to_issue:kick-from-task",
]);

interface GatedOperation {
  /** `"<tool>:<verb>"` — for a verb the tool lacks, its first declared verb. */
  key: string;
  homePhase: HomePhase;
}

/** The operation a mutating call performs, or null when the gate has nothing to
 *  say (unknown or read-only). A verb the tool does not declare is gated as the
 *  tool's first verb when all its verbs share a phase — same group, same message
 *  as before; the handler's schema then rejects it — and passes ungated when
 *  they disagree. */
function gatedOperationOf(
  entry: ToolManifestEntry,
  input: Record<string, unknown>,
): GatedOperation | null {
  const operation = resolveOperation(entry.name, input);
  if (operation) {
    return operation.spec.readOnly ? null : { key: operation.key, homePhase: operation.spec.homePhase };
  }
  if (entry.readOnlyHint) return null;
  const phases = new Set(Object.values(entry.verbs).map((verb) => verb.homePhase));
  if (phases.size !== 1) return null;
  return { key: operationsOf(entry.name)[0], homePhase: [...phases][0] };
}

/** The message group for a mutating tool, used to select the refusal string.
 *  `planning` (decisions + scope AND implementation ACs) is never hard-refused —
 *  a draft gets the nudge; `task` / `qa_report` are refused ahead of build.
 *
 *  spec-464 dec-10/11 (revised): implementation ACs are authored in `specify`
 *  like decisions and scope ACs — the platform's specify→build readiness gate
 *  REQUIRES an implementation AC per resolved decision BEFORE the build move
 *  (assess_spec rubric + spec-391 + the ac(verb: "create") coverage footer), so refusing
 *  them ahead of build would make that gate unsatisfiable. So `ac(verb: "create")` is a
 *  planning tool for both kinds; only tasks and the QA report are build-home. */
function groupOf(operation: string): PhaseGateGroup {
  if (TASK_OPERATIONS.has(operation)) return "task";
  if (operation === "write_qa_report:write-qa-report") return "qa_report";
  return "planning";
}

/** What the gate says about one operation on a Spec in `current`: a hard refusal, an
 *  advisory / nudge note to fold into the response, or nothing. The ONE place the
 *  phase rules live — enforcePhaseGate acts on it, and wouldPhaseGateRefuse lets the
 *  workable gate (spec-589 t-4) ask the same question without copying a rule. */
type PhaseVerdict = { readonly refusal: string } | { readonly note: string } | null;

function verdictFor(operation: GatedOperation, current: SpecStatus): PhaseVerdict {
  const home = operation.homePhase;
  const isSpecPrimitive = home !== null || NARRATIVE_SECTION_OPERATIONS.has(operation.key);

  // dec-22: a done Spec is a deliberate closed placement (spec-464 dec-1 removed
  // the old auto-reopen). Spec-primitive mutations are refused reopen-first;
  // issues + cross-cutting tools (home null, not a section tool) still run.
  if (current === "done") {
    return isSpecPrimitive ? { refusal: PHASE_GATING_CATALOG.doneReopen } : null;
  }

  if (home === null) return null; // never ahead-gated
  if (home === current) return null; // in-phase

  if (isForwardTransition(current, home)) {
    // AHEAD of home. Planning tools (decisions + scope AND implementation ACs,
    // home 'specify') are allowed one step early in draft with a publish nudge
    // (dec-3/5); draft and specify share the planning toolset. Only tasks and the
    // QA report (home 'build') hard-refuse ahead.
    const group = groupOf(operation.key);
    if (group === "planning") return { note: PHASE_GATING_CATALOG.draftPlanningNudge };
    const message =
      PHASE_GATING_CATALOG.refusals[`${group}:${current}`] ??
      PHASE_GATING_CATALOG.refusals[`${group}:specify`];
    return { refusal: message };
  }

  // BEHIND home (home earlier than current) → allowed, never a refusal, no phase
  // change. The QA report is in-phase from build onward (dec-16/17) and ac(verb: "create")
  // is legitimately used in build/verify (authoring impl ACs alongside tasks, or
  // late scope tweaks), so neither gets a note. Tasks and the decision tools may
  // get a soft advisory when revisited late (dec-21).
  // spec-656 (ac-3): decision(verb: "create") is exempt too — the build essence
  // tells the agent to raise a new fork as a decision, so warning it that this is
  // "earlier-phase work" contradicts the instruction it just followed.
  const group = groupOf(operation.key);
  if (group === "qa_report" || operation.key === "ac:create" || operation.key === "decision:create") return null;
  const advisory = PHASE_GATING_CATALOG.behindAdvisory[current];
  return advisory === undefined ? null : { note: advisory };
}

/** The operation this call performs and the Spec phase it lands on, or null when the
 *  gate has nothing to say (unknown / read-only tool, a phase that is not a Spec's). */
function operationOn(
  toolName: string,
  input: Record<string, unknown>,
  current: string,
): { operation: GatedOperation; current: SpecStatus } | null {
  const entry = manifestByName.get(toolName);
  if (!entry) return null;
  const operation = gatedOperationOf(entry, input);
  if (!operation || !isSpecStatus(current)) return null;
  return { operation, current };
}

/**
 * spec-589 t-4 (review M1): would this call be HARD-refused by the phase gate on a
 * Spec in `currentStatus`? The workable gate asks first, so a paused Spec never asks
 * a person to unpause or proceed for a call that could not go through anyway. Pure:
 * the caller has already resolved the Spec.
 */
export function wouldPhaseGateRefuse(
  toolName: string,
  input: Record<string, unknown>,
  currentStatus: string,
): boolean {
  const call = operationOn(toolName, input, currentStatus);
  if (!call) return false;
  const verdict = verdictFor(call.operation, call.current);
  return verdict !== null && "refusal" in verdict;
}

/**
 * Enforce the phase gate for an agent tool call, BEFORE its handler writes.
 * Returns a note to append to the response (nudge / advisory) or null; throws a
 * ValidationError (surfaced verbatim) on an ahead-of-phase refusal or a
 * done-Spec reopen-first redirect. A no-op for read-only / unknown tools, the
 * rest_ui channel, unresolvable refs, and non-spec docs.
 */
export async function enforcePhaseGate(
  toolName: string,
  input: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<string | null> {
  const entry = manifestByName.get(toolName);
  if (!entry) return null;
  if (!gatedOperationOf(entry, input)) return null;
  // dec-2/dec-23: only the agent channels (mcp / in_app_agent) route through
  // this seam, and they are gated IDENTICALLY. The human web UI (rest_ui) drives
  // its mutations through the REST handlers, not this seam, so it is
  // structurally exempt — the always-open escape valve (ctx.channel is typed
  // 'mcp' | 'in_app_agent' | undefined here, never 'rest_ui').

  // Most gated tools take `ref`; link_ac_to_decision took `ac_ref`/`decision_ref`
  // (no `ref`), so whichever ref-shaped arg is present is resolved. spec-511 t-13:
  // ac(verb: "link") takes the AC as `ref` (the alias renames ac_ref), so `ref`
  // now covers it; the fallbacks stay for a call that names only decision_ref.
  const ref = [input.ref, input.ac_ref, input.decision_ref].find(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  if (ref === undefined) return null;
  let resolved;
  try {
    resolved = await ctx.resolveRef(ref);
  } catch {
    return null; // unresolvable → let the handler raise its own clean error
  }
  if (resolved.doc.docType !== "spec") return null; // only Specs have a lifecycle
  const call = operationOn(toolName, input, resolved.doc.status);
  if (!call) return null;
  const verdict = verdictFor(call.operation, call.current);
  if (verdict === null) return null;
  if ("refusal" in verdict) throw new ValidationError(verdict.refusal);
  return verdict.note;
}
