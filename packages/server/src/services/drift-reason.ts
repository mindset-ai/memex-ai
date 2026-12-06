// spec-669 dec-8 point 5 — the one plain sentence that says why a drift item exists.
//
// The Inbox's Drift tab shows each item as one line: its kind, what it is against, and
// this sentence. The agent that files the item writes it (a required argument on the
// three filing verbs); the server writes its own for the drift it files itself. Items
// filed before the column existed have none, so the row falls back to the first sentence
// of the item's body.

import { ValidationError } from "../types/errors.js";

/** Long enough for one plain sentence, short enough to stay on one row. */
export const DRIFT_REASON_MAX = 200;

/**
 * The filing verbs' check on `reason`, run before anything is written [per std-53].
 * Returns the trimmed sentence; refuses an empty, multi-line or over-long one with what
 * to send instead.
 */
export function checkDriftReason(raw: unknown, call: string): string {
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length === 0) {
    throw new ValidationError(
      `${call} needs \`reason\`: one plain sentence saying why this item exists, as a person would read it ` +
        `on the Inbox ("The upload handler returns 403 where the rule says 404"). No handles, no markdown.`,
    );
  }
  if (/[\r\n]/.test(reason)) {
    throw new ValidationError(`${call}: \`reason\` is one line. Put the detail in the body and keep one sentence here.`);
  }
  if (reason.length > DRIFT_REASON_MAX) {
    throw new ValidationError(
      `${call}: \`reason\` is ${reason.length} characters; keep it to one sentence of at most ${DRIFT_REASON_MAX}.`,
    );
  }
  return reason;
}

const FENCE = /^(```|~~~)/;
const NO_RATIONALE = "(no rationale provided)";

/**
 * The sentence a row shows: the stored reason, else the first sentence of the body.
 * A proposal's body opens with a bold headline and then the filer's rationale, so the
 * rationale is the reason when there is one; with none, the kind says what it is.
 */
export function driftRowReason(
  stored: string | null,
  content: string,
  kind: "drift" | "rule_change" | "criterion_rewrite",
): string {
  if (stored && stored.trim()) return stored.trim();

  const lines: string[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (FENCE.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && line.trim()) lines.push(line.trim());
  }
  if (kind !== "drift" && lines[0]?.startsWith("**Proposed")) lines.shift();

  const first = (lines[0] ?? "").replace(/[*_`]/g, "").replace(/^#+\s*/, "").trim();
  if (!first || first === NO_RATIONALE) {
    return kind === "criterion_rewrite" ? "A change to this criterion is proposed." : kind === "rule_change"
      ? "A change to this rule is proposed."
      : "The code has drifted from this rule.";
  }
  const sentence = first.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? first;
  return sentence.length > DRIFT_REASON_MAX ? `${sentence.slice(0, DRIFT_REASON_MAX - 1).trimEnd()}…` : sentence;
}
