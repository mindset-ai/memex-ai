// spec-585 t-6: recognise a create_doc tool result — the New Spec modal navigates to
// the Spec it created. Moved here from the legacy graph (agent/graph.ts), which
// spec-585 t-8 deletes; the parser itself is unchanged (spec-155 ac-5 pins it).

// The success prefix the server prepends to a create_doc result has changed
// twice — the doc-type noun went `Document` → `Brief` → `Spec` (b-36, then
// b-105) and a `ref:` token was inserted ahead of the canonical path. Each
// rename silently broke this parser until caught. Match the noun loosely and
// the `ref:` token optionally so a future rename can't re-break create
// detection. Anchoring on the literal `Document created:` is what stranded the
// modal when the server moved to `Spec created: ref: …`.
//
// spec-158 t-5: create_doc's promote paths (promoteFromIssueRef /
// promoteFromTaskRef) don't say "<noun> created:" — they say
// `Promoted issue issue-N to Spec ref: <ref> "<title>".` (and `Promoted issue
// … to child Spec ref: …` in verbose). That's still a create, and the Issues
// page's Convert-to-Spec action relies on onDocCreated firing to refetch — so
// accept the promote lead-in too. Without this the doc_created card + the
// caller's onCreated never fire when converting an Issue.
const CREATED_PREFIX = String.raw`(?:(?:Document|Brief|Spec) created:|Promoted (?:issue|Issue|task|Task) \S+ to (?:child )?Spec):?\s*(?:ref:\s*)?`;

/**
 * Extract document id, handle, and title from a create_doc tool result.
 *
 * The server has emitted three shapes over time — we accept all of them so this
 * keeps working as the formatter evolves under the canonical-ref work:
 *
 *   - Legacy uuid: `Document created: <handle> (uuid: <uuid>) "<title>". ...`
 *   - Canonical:   `Spec created: ref: <ns>/<mx>/<doc-type>/<handle> "<title>". ...`
 *   - Bare handle: `Spec created: ref: <handle> "<title>". ...`  (slug-less fallback)
 *
 * In the canonical / bare-handle shapes we don't surface a UUID to consumers —
 * the navigation widget downstream (`NewSpecModal`) doesn't render \`docId\`
 * anywhere user-visible, so we feed it the canonical ref (or the handle) as a
 * stable opaque id. Anything that actually needs the UUID can resolve it via
 * the API.
 *
 * Exported for direct branch testing (same precedent as `routeByPhase`) —
 * spec-155 ac-5 pins every shape, including the null path, in graph.test.ts.
 */
export function extractDocInfo(
  toolResult: string
): { docId: string; handle: string; title: string } | null {
  // Legacy uuid format: `<handle> (uuid: <uuid>) "<title>"`.
  const legacy = toolResult.match(
    new RegExp(CREATED_PREFIX + String.raw`(\S+)\s+\(uuid:\s*([0-9a-f-]+)\)\s+"([^"]*)"`)
  );
  if (legacy) {
    return { handle: legacy[1], docId: legacy[2], title: legacy[3] };
  }
  // Canonical-ref format: `<ns>/<mx>/<doc-type>/<handle> "<title>"`. Pull the
  // trailing handle off the canonical path so existing consumers keep working;
  // docId carries the full ref (no UUID is surfaced in this shape).
  const refOnly = toolResult.match(
    new RegExp(
      CREATED_PREFIX +
        String.raw`([a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/(?:specs|briefs|docs|standards|execution-plans|milestones)\/((?:spec|b|doc|std|ms)-\d+))\s+"([^"]*)"`
    )
  );
  if (refOnly) {
    return { handle: refOnly[2], docId: refOnly[1], title: refOnly[3] };
  }
  // Bare-handle fallback: when the server can't resolve slugs it emits the bare
  // handle in place of a full path (`ref: spec-N "<title>"`). Surface the handle
  // as both id and handle so the modal still detects the create.
  const bareHandle = toolResult.match(
    new RegExp(CREATED_PREFIX + String.raw`((?:spec|b|doc|std|ms)-\d+)\s+"([^"]*)"`)
  );
  if (bareHandle) {
    return { handle: bareHandle[1], docId: bareHandle[1], title: bareHandle[2] };
  }
  return null;
}
