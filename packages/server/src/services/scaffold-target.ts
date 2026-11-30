// spec-580: the one parser for a scaffold-addition `target`.
//
// Every writer of an Org or Personal guidance block parses its target here —
// the Org route, the Personal route, and the scaffold assistant's
// `propose_scaffold_change` (spec-580 dec-3). Before this, each route carried
// its own allow-list CONSTRUCTOR that copied the four stored keys and dropped
// the rest, so `{ phase, channel }` came back 201 with the channel silently
// gone [per std-50]. A key this parser does not honour is now REFUSED, and the
// refusal says which kind of key it was (dec-2):
//
//   - BASE-only: declared by `GuidanceTarget` but not storable on an addition
//     (today `channel`, `grounding`, `paused` — spec-510 dec-10, spec-542,
//     spec-589). The author is
//     asking for a capability reserved to base guidance, not making a typo.
//   - unknown:   anything else.
//
// The storage is still four columns; that stays the DATA's guard. This parser
// is the AUTHOR's guard — it makes the dropped intent visible at write time.

import type { GuidanceTarget, Phase, Transition } from "@memex/shared";
import { ValidationError } from "../types/errors.js";

// Every key `GuidanceTarget` declares, classified. `satisfies` makes this
// exhaustive: a property added to `GuidanceTarget` without an entry here fails
// `tsc`, so a new dimension is classified on purpose — and a new BASE-only one
// is refused correctly with no edit to the parsing logic below.
const TARGET_KEYS = {
  phase: "stored",
  tool: "stored",
  transition: "stored",
  button: "stored",
  grounding: "base-only",
  channel: "base-only",
  // spec-589 dec-5: pause state is the platform's to know, like grounding.
  paused: "base-only",
} as const satisfies Record<keyof GuidanceTarget, "stored" | "base-only">;

// spec-664: no "draft" — draft is a flag beside the phase, not a phase.
const VALID_PHASES: ReadonlySet<string> = new Set(["specify", "build", "verify", "done"]);
const VALID_TRANSITIONS: ReadonlySet<string> = new Set(["specify", "build", "verify", "done"]);

const STORED_KEYS = Object.keys(TARGET_KEYS).filter(
  (k) => TARGET_KEYS[k as keyof GuidanceTarget] === "stored",
);

function isTargetKey(key: string): key is keyof GuidanceTarget {
  return Object.prototype.hasOwnProperty.call(TARGET_KEYS, key);
}

function quoted(keys: readonly string[]): string {
  return keys.map((k) => `\`${k}\``).join(", ");
}

function refuseUnhonouredKeys(raw: Record<string, unknown>): void {
  const baseOnly: string[] = [];
  const unknown: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!isTargetKey(key)) unknown.push(key);
    else if (TARGET_KEYS[key] === "base-only") baseOnly.push(key);
  }
  if (baseOnly.length === 0 && unknown.length === 0) return;

  const parts: string[] = [];
  if (baseOnly.length > 0) {
    parts.push(
      `${quoted(baseOnly)} ${baseOnly.length === 1 ? "is" : "are"} reserved to base guidance and cannot be set on a scaffold addition`,
    );
  }
  if (unknown.length > 0) {
    parts.push(
      `${quoted(unknown)} ${unknown.length === 1 ? "is" : "are"} not a target dimension (accepted: ${STORED_KEYS.join(", ")})`,
    );
  }
  throw new ValidationError(`target refused: ${parts.join("; ")}`, "target_key_refused");
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(`target.${field} must be a non-empty string`);
  }
  return value;
}

/**
 * Parse a raw `target` from a write body. Absent/null → `{}` (matches every
 * value of every dimension). Throws `ValidationError` (→ 400) on a non-object,
 * an invalid value for a stored key, or any key that is not one of the four
 * stored dimensions.
 */
export function parseScaffoldTarget(raw: unknown): GuidanceTarget {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("target must be an object");
  }
  const t = raw as Record<string, unknown>;
  refuseUnhonouredKeys(t);

  const out: GuidanceTarget = {};
  if (t.phase !== undefined) {
    if (typeof t.phase !== "string" || !VALID_PHASES.has(t.phase)) {
      throw new ValidationError(`target.phase '${String(t.phase)}' is not a valid Phase`);
    }
    out.phase = t.phase as Phase;
  }
  if (t.tool !== undefined) out.tool = nonEmptyString(t.tool, "tool");
  if (t.transition !== undefined) {
    if (typeof t.transition !== "string" || !VALID_TRANSITIONS.has(t.transition)) {
      throw new ValidationError(
        `target.transition '${String(t.transition)}' is not a valid Transition`,
      );
    }
    out.transition = t.transition as Transition;
  }
  if (t.button !== undefined) out.button = nonEmptyString(t.button, "button");

  // `satisfies` forces every GuidanceTarget key into TARGET_KEYS, but not a
  // branch above. A key classified "stored" with no branch would pass the
  // refusal and vanish here — spec-510 issue-8 again, with tsc green. That is
  // a programming error, so it fails loudly (500) instead of saving a narrower
  // target than the author sent.
  for (const key of STORED_KEYS) {
    if (t[key] !== undefined && out[key as keyof GuidanceTarget] === undefined) {
      throw new Error(`parseScaffoldTarget: stored key \`${key}\` has no parsing branch`);
    }
  }
  return out;
}
