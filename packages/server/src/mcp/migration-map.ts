// Doc-14 / dec-5 (+ b-36 T-6), spec-511 t-9: retired tool names.
//
// The doc-14 refactor consolidated 62 MCP tools down to ~32 and hard-cut the
// removed names with a structured error. spec-511 dec-4 reversed that: a retired
// name is now an ALIAS — `app.ts` rewrites it to its replacement and dispatches
// it, with a one-line deprecation notice (`resolveRetiredCall` in @memex/shared).
// Only a TOMBSTONE, a name whose capability no longer exists, still answers with
// an error.
//
// The retired names are DECLARED in @memex/shared (`retiredToolNames`, beside the
// tool manifest) — this map is a view over that declaration, never a second
// registry [per std-16]. Add, re-point or retire a name THERE. The view serves:
//
//   1. Tests: `migration-errors.integration.test.ts` dispatches every alias through
//      the HTTP endpoint's translation and checks it against the replacement's schema.
//   2. Parity gate: `tools-coverage.regression.test.ts` asserts every old name is
//      absent from both the MCP and the React UI agent surfaces.

import { retiredToolNames } from "@memex/shared";
import { z } from "zod";
import { toolSpecs } from "../agent/tool-specs.js";

export interface MigrationEntry {
  /** The replacement tool; null for a tombstone, whose capability is gone. */
  replacement: string | null;
  /** Human/LLM-readable migration note describing how to remediate. */
  note: string;
}

/** Old tool name → migration entry, projected from the shared declaration. */
export const MIGRATION_MAP: Readonly<Record<string, MigrationEntry>> = Object.freeze(
  Object.fromEntries(
    Object.entries(retiredToolNames).map(([oldName, { tool, note }]) => [
      oldName,
      { replacement: tool, note },
    ]),
  ),
);

/** All removed tool names. Useful for parity-test assertions. */
export const REMOVED_TOOL_NAMES: readonly string[] = Object.freeze(
  Object.keys(MIGRATION_MAP).slice(),
);

/**
 * spec-511 t-9: an aliased call's translated arguments, checked against the
 * replacement's schema exactly as the MCP server registers it (`z.looseObject`
 * in mcp/tools.ts). Null when they pass. The intercept answers a failure itself,
 * led by the deprecation notice, instead of letting the transport answer it bare.
 */
export function aliasArgumentError(tool: string, args: Record<string, unknown>): string | null {
  const spec = toolSpecs.find((s) => s.name === tool);
  if (!spec) return null;
  const result = z.looseObject(spec.schema as z.ZodRawShape).safeParse(args);
  return result.success
    ? null
    : `Input validation error: Invalid arguments for tool ${tool}: ${z.prettifyError(result.error)}`;
}

// b-42 t-4 — argument-name migration map. b-36 collapsed every entity-identity
// arg (docId, taskId, sectionId, missionId, decisionId, commentId) into a single
// canonical `ref` field. Stale clients (cached Claude Desktop configs, third-party
// MCP integrations built against pre-b-36 tool specs) keep sending the old names
// and hit a raw Zod error like "expected string, received undefined" on `ref`,
// with no migration path. This map powers a structured error that names the old
// field and the new canonical-ref form.
//
// Each value is the migration note appended to the structured error.
export const ARG_MIGRATIONS: Record<string, string> = {
  docId:
    "Use `ref` with a canonical doc ref (e.g. `<ns>/<mx>/briefs/b-N`, `<ns>/<mx>/docs/doc-N`, or `<ns>/<mx>/standards/std-N`).",
  taskId:
    "Use `ref` with a canonical task ref (e.g. `<ns>/<mx>/briefs/b-N/tasks/t-N`).",
  sectionId:
    "Use `ref` with a canonical section ref (e.g. `<ns>/<mx>/briefs/b-N/sections/s-N`).",
  missionId:
    "Use `ref` with a canonical Spec ref (e.g. `<ns>/<mx>/specs/spec-N`). Lineage: this entity was originally Strategy, renamed Mission, then Brief (b-26), then Spec (b-105). The legacy `missionId` arg name is preserved here so very old clients still get a structured migration error.",
  decisionId:
    "Use `ref` with a canonical decision ref (e.g. `<ns>/<mx>/briefs/b-N/decisions/dec-N`).",
  commentId:
    "Use `ref` with a canonical comment ref (e.g. `<ns>/<mx>/briefs/b-N/comments/c-N`).",
};

/**
 * Build the structured argument-migration error message for a tool call whose
 * arguments contain known-old field names. Returns null when no old names are
 * present (and the call should proceed to normal Zod validation).
 *
 * Fires even when both old and new args are passed — that's a confused client
 * mixing shapes, and silently ignoring `docId` while accepting `ref` would
 * obscure the bug.
 */
export function argMigrationErrorMessage(
  args: Record<string, unknown>,
): string | null {
  const oldKeys = Object.keys(args).filter((k) => k in ARG_MIGRATIONS);
  if (oldKeys.length === 0) return null;

  const header =
    oldKeys.length === 1
      ? `Argument \`${oldKeys[0]}\` is no longer accepted.`
      : `Arguments ${oldKeys.map((k) => `\`${k}\``).join(", ")} are no longer accepted.`;

  const detail = oldKeys.map((k) => `- \`${k}\`: ${ARG_MIGRATIONS[k]}`).join("\n");

  return (
    `${header} The b-36 canonical-ref refactor (May 2026) collapsed every entity-identity ` +
    `arg into a single \`ref\` field. Pass \`ref\` in canonical form ` +
    `(e.g. \`mindset/website-rewrite/briefs/b-1\` or \`mindset/website-rewrite/briefs/b-1/tasks/t-1\`).\n\n` +
    detail
  );
}

// spec-181 / dec-1 — VALUE migration map for the `plan` → `specify` phase rename.
//
// The second Spec pipeline phase was renamed `plan` → `specify` (the pipeline is
// then draft → specify → build → verify → done; spec-664 later made draft a flag).
// The display name "Specify" is
// unchanged. The zod enums on the relevant tool inputs (update_doc.status,
// publish_spec.status, assess_spec.target) were renamed in lock-step, so an
// inbound `status: "plan"` / `target: "plan"` now fails a generic Zod enum
// error with no migration path.
//
// dec-1 resolved: NO coercion / aliasing. Inbound `"plan"` for a phase-sense
// field must return a STRUCTURED error that names the rename and the corrective
// action (re-read tools/list). This mirrors the arg-name migration pattern
// above — a hard cut with a sign-posted error, never a silent alias. (Retired
// tool NAMES no longer follow it: spec-511 dec-4 made them dispatching aliases.)
//
// Scope of fields: only PHASE-SENSE fields are checked. The `plan` COMMENT TYPE
// (comment(verb: add) / list_comments `type`/`types`) and `plan_revision` are a
// DIFFERENT vocabulary and are deliberately NOT in this set — they keep `plan`.
//
//   - status  → update_doc, publish_spec  (lifecycle status)
//   - target  → assess_spec               (phase transition target)
//   - statusIn → list_docs                (status filter; array-valued)
const PHASE_VALUE_FIELDS: readonly string[] = ["status", "target", "statusIn"];

/** The legacy phase value being retired, and its replacement. */
const RENAMED_PHASE_VALUE = "plan";
const RENAMED_PHASE_REPLACEMENT = "specify";

/**
 * Build the structured value-migration error for a tool call whose phase-sense
 * argument carries the retired `"plan"` value. Returns null when no phase-sense
 * field is exactly `"plan"` (and the call should proceed to normal Zod
 * validation / the handler).
 *
 * Checks `status` / `target` (scalar) and `statusIn` (array). The `plan`
 * comment-type vocabulary is intentionally untouched — those arrive on `type` /
 * `types`, which are not in `PHASE_VALUE_FIELDS`.
 */
export function phaseValueMigrationErrorMessage(
  args: Record<string, unknown>,
): string | null {
  const offending = PHASE_VALUE_FIELDS.filter((field) => {
    const v = args[field];
    if (v === RENAMED_PHASE_VALUE) return true;
    if (Array.isArray(v) && v.includes(RENAMED_PHASE_VALUE)) return true;
    return false;
  });
  if (offending.length === 0) return null;

  const fieldList = offending.map((f) => `\`${f}\``).join(", ");
  return (
    `\`'${RENAMED_PHASE_VALUE}'\` is no longer a valid status — the phase is now ` +
    `\`'${RENAMED_PHASE_REPLACEMENT}'\` (the pipeline is specify → build → verify → done; ` +
    `spec-181 renamed the second phase, display name "Specify" unchanged). ` +
    `Offending field(s): ${fieldList}. ` +
    `There is no alias — pass \`'${RENAMED_PHASE_REPLACEMENT}'\` instead, and re-read \`tools/list\` ` +
    `to refresh the cached input schema.`
  );
}
