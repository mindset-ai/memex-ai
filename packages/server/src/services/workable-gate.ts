// spec-589 t-4 (dec-1) — the WORKABLE gate: can this Spec be worked on right now?
//
// It sits at the single tool-dispatch seam (services/spec-traffic.ts
// runToolWithSpecTraffic), AHEAD of the checkout gate, so every MCP and in-app agent
// call passes through it [per std-38] and a stopped call writes nothing and stamps no
// checkout. REST never calls it: people in the web app are never stopped, they see the
// banner (dec-2; spec-464 dec-2's "the web UI's REST calls are never gated").
//
// ── What it stops ──
//
// Only calls that DO work (dec-1): task writes (create / update / delete), the QA
// report, and a `spec:update` whose status moves FORWARD into build, verify or done.
// Everything else runs: reads, sections, decisions, ACs, comments, ground_spec,
// assess_spec, title and tag edits, backward moves — and the pause verbs themselves
// (pause / unpause / proceed), which are how a stopped agent gets going again.
//
// ── The reasons list (spec-463's seam) ──
//
// The gate answers with a list of reasons this Spec cannot be worked on, each with its
// own stop text [per std-15] and whether THIS caller has overridden it. Today the only
// reason is `paused`; spec-463 adds `blocked_by` as a second entry, with its own text
// and override scope, without touching the call site or adding a verb. Any reason not
// overridden stops the call with a ValidationError carrying its text — advisory, never
// a hard block: the text tells the agent to ask the user, then unpause or proceed.
//
// ── Cost [per std-39, c-7] ──
//
// The candidate check is pure and runs first, so reads never resolve anything here.
// A candidate resolves its ref through the caller's ctx — the SAME resolve the
// checkout gate uses (runToolWithSpecTraffic hands both one memoised resolve), so on
// an unpaused Spec the gate costs no query at all: `paused_at` is on the resolved row.
// Only when it is set does the gate read the journal: whether this user proceeded past
// the current pause, and who paused it, when and why. Once a second reason needs a
// lookup, the reasons that need one share a batched query rather than one each.

import {
  isForwardTransition,
  resolveOperation,
  WORKABLE_STOP_PROSE,
} from "@memex/shared";
import { ValidationError } from "../types/errors.js";
import { isSpecStatus } from "../types/roles.js";
import { buildDocRef } from "../mcp/refs.js";
import {
  operationAllowed,
  operationSet,
  type ResolvedRef,
  type ToolCtx,
} from "../agent/handlers/tool-contract.js";
import { hasPauseOverride, latestPauseByDoc } from "./spec-pause.js";

/** One reason a Spec cannot be worked on right now, as it applies to THIS caller. */
interface WorkabilityReason {
  readonly kind: "paused";
  /** What the agent is told when the reason stops it (scaffold-data, std-15). */
  readonly stopText: string;
  /** This caller has overridden the reason (for `paused`: proceeded past this pause). */
  readonly overridden: boolean;
}

// The work calls that stop on any phase (dec-1). `spec:update` is decided by its
// target status below, so a retitle or a backward move is never stopped.
const WORK_OPERATIONS = operationSet([
  "task:create",
  "task:update",
  "task_delete:delete",
  "write_qa_report:write-qa-report",
]);

const WORK_PHASES: ReadonlySet<string> = new Set(["build", "verify", "done"]);

/** The status a `spec:update` asks for when it names a work phase, else null. */
function workPhaseTarget(toolName: string, input: Readonly<Record<string, unknown>>): string | null {
  if (resolveOperation(toolName, input)?.key !== "spec:update") return null;
  const target = input.status;
  return typeof target === "string" && WORK_PHASES.has(target) ? target : null;
}

/** Could this call do work? Pure, so a read costs the gate nothing. */
function isWorkCandidate(toolName: string, input: Readonly<Record<string, unknown>>): boolean {
  return operationAllowed(WORK_OPERATIONS, toolName, input) || workPhaseTarget(toolName, input) !== null;
}

/** Given the Spec's current phase: does this call do work? A move counts only when it
 *  goes forward; a "move" to the phase the Spec is already in is a no-op, not work. */
function doesWork(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  current: string,
): boolean {
  const target = workPhaseTarget(toolName, input);
  if (target === null) return operationAllowed(WORK_OPERATIONS, toolName, input);
  return isSpecStatus(current) && isSpecStatus(target) && isForwardTransition(current, target);
}

/** The `paused` reason, or null when the Spec is not paused (no query). */
async function pausedReason(resolved: ResolvedRef, userId: string): Promise<WorkabilityReason | null> {
  const { doc, memexId } = resolved;
  if (!doc.pausedAt) return null;
  const [overridden, latest] = await Promise.all([
    hasPauseOverride(memexId, doc.id, userId),
    latestPauseByDoc(memexId, [doc.id]),
  ]);
  // A set flag with no `paused` row behind it (or one the journal cannot place) still
  // stops: the text falls back to when the pause began, with no name and no reason.
  const pause = latest.get(doc.id) ?? { byName: null, at: doc.pausedAt, reason: "" };
  return {
    kind: "paused",
    overridden,
    stopText: WORKABLE_STOP_PROSE.paused({
      by: pause.byName,
      at: pause.at,
      reason: pause.reason,
      ref: buildDocRef(resolved.slugs, doc),
    }),
  };
}

/**
 * Stop an agent call that would do work on a Spec that cannot be worked on right now,
 * BEFORE the checkout gate and the handler. Throws a ValidationError (surfaced to the
 * agent verbatim) carrying the stop text of every reason the caller has not overridden;
 * otherwise returns the reasons that apply — empty when the Spec is workable, or the
 * ones this caller has overridden.
 *
 * A no-op (`[]`) for calls that do no work, refs that do not resolve (the handler
 * raises its own clean error), and documents that are not Specs. `ctx.resolveRef` is
 * expected to be the resolve the checkout gate shares, so this costs no query on a
 * Spec that is not paused.
 */
export async function enforceWorkableGate(
  toolName: string,
  input: Record<string, unknown>,
  ctx: ToolCtx,
): Promise<readonly WorkabilityReason[]> {
  if (!isWorkCandidate(toolName, input)) return [];
  const ref = input.ref;
  if (typeof ref !== "string" || ref.length === 0) return [];

  let resolved: ResolvedRef;
  try {
    resolved = await ctx.resolveRef(ref);
  } catch {
    return []; // unresolvable or refused → let the handler raise its own clean error
  }
  if (resolved.doc.docType !== "spec") return [];
  if (!doesWork(toolName, input, resolved.doc.status)) return [];

  const paused = await pausedReason(resolved, ctx.userId);
  const reasons = paused ? [paused] : [];
  const stopping = reasons.filter((r) => !r.overridden);
  if (stopping.length > 0) {
    throw new ValidationError(stopping.map((r) => r.stopText).join("\n\n"));
  }
  return reasons;
}
