// spec-578 t-3 (dec-13) — the supersession proposal's body format, on its own.
//
// Two readers and one writer share it: ac-supersession.ts writes and applies
// proposals, drift-inbox.ts lists them, and acs.ts derives the superseded→successor
// pairing for the Spec's AC read. acs.ts cannot import ac-supersession.ts (that
// module imports the comment writer, which closes an import cycle back onto acs.ts),
// so the format lives here: pure, no database, no imports.

/** Payload version, so a future shape change is detectable rather than ambiguous. */
export const AC_SUPERSESSION_SCHEMA_VERSION = 1;

const FENCE_OPEN = "~~~proposed-statement";
const FENCE_CLOSE = "~~~";

/** The decoded body of a supersession proposal. */
export interface AcSupersessionProposal {
  /** The statement as the SERVER read it when the proposal was filed. */
  before: string;
  /** The replacement, or null for a supersession that retires without replacing. */
  after: string | null;
  /** The superseding decision this supersession is made under [dec-6]. */
  decisionId: string;
}

/** Render the proposal body: prose for a human, a fenced payload for the accept. */
export function buildProposalBody(
  proposal: AcSupersessionProposal,
  rationale: string | undefined,
): string {
  const rat = rationale?.trim() ? rationale.trim() : "(no rationale provided)";
  const headline = proposal.after
    ? "**Proposed supersession** — replace this criterion's statement"
    : "**Proposed supersession** — retire this criterion with no replacement";
  return [
    headline,
    "",
    rat,
    "",
    FENCE_OPEN,
    JSON.stringify({ v: AC_SUPERSESSION_SCHEMA_VERSION, ...proposal }),
    FENCE_CLOSE,
  ].join("\n");
}

/**
 * Companion parser. Returns null when the comment is not a readable supersession
 * proposal — one corrupt row must not break the Drift Inbox for every other item
 * on the page (the shape `parseProposedChangeBody` already uses for clauses).
 */
export function parseAcSupersessionBody(body: string): AcSupersessionProposal | null {
  const start = body.indexOf(FENCE_OPEN);
  if (start === -1) return null;
  const from = start + FENCE_OPEN.length;
  const end = body.indexOf(FENCE_CLOSE, from);
  if (end === -1) return null;
  try {
    const decoded: unknown = JSON.parse(body.slice(from, end).trim());
    if (typeof decoded !== "object" || decoded === null) return null;
    const o = decoded as Record<string, unknown>;
    if (typeof o.before !== "string") return null;
    if (typeof o.decisionId !== "string") return null;
    if (o.after !== null && typeof o.after !== "string") return null;
    return { before: o.before, after: o.after, decisionId: o.decisionId };
  } catch {
    return null;
  }
}
