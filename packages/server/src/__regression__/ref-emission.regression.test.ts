// b-36 T-7: regression gate for D-8 — every entity-acting MCP tool's terse
// output leads with `ref:` and carries no raw UUID.
//
// Pre-b-36 outputs threaded `(uuid: <uuid>)` parentheticals through the terse
// path. D-2 / D-7 / D-8 reversed that: refs are the canonical identifier on
// the wire; UUIDs at the boundary are a hard error and never appear in
// formatted output.
//
// This file enumerates the catalogue and dispatches each entity-acting tool
// against a seeded fixture, asserting:
//   1. Response carries `ref:` somewhere (a canonical path the agent can
//      paste into the next tool call).
//   2. Response does NOT contain a UUID matching the canonical Postgres v4
//      pattern.
//
// Skips:
//   - `search_memex` (b-34 → b-36 T-8 audit): T-8 owns the audit; if the
//     tool isn't yet on the catalogue this regression silently no-ops on it.
//   - Codebase-intelligence tools (`list_repos`, `get_repo`, `update_repo`,
//     `list_symbols`, `get_symbol`, `get_file`, `code_search`): out of scope
//     per Architecture, currently commented out in tool-specs.ts.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  memexes,
  namespaces,
  documents,
  decisions,
  tasks,
  docSections,
  docComments,
  users,
  acs,
  issues,
  orgMemberships,
} from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { pauseSpec } from "../services/spec-pause.js";
import { createStandard, proposeStandardChange } from "../services/standards.js";
import { createClause } from "../services/clauses.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { createIssue } from "../services/issues.js";
import { addSection } from "../services/sections.js";
import { addComment } from "../services/comments.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { toolSpecs, type ToolCtx } from "../agent/tool-specs.js";
import { operationsOf, verbArgOf } from "@memex/shared";
import { parseRef } from "../services/refs.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { ValidationError, NotFoundError } from "../types/errors.js";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const cleanup = {
  memexes: [] as string[],
  docs: [] as string[],
  users: [] as string[],
};

afterAll(async () => {
  if (cleanup.memexes.length) {
    await db.delete(docComments).where(inArray(docComments.memexId, cleanup.memexes)).catch(() => {});
  }
  if (cleanup.docs.length) {
    await db.delete(tasks).where(inArray(tasks.docId, cleanup.docs)).catch(() => {});
    await db.delete(decisions).where(inArray(decisions.docId, cleanup.docs)).catch(() => {});
    await db.delete(docSections).where(inArray(docSections.docId, cleanup.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const id of cleanup.memexes) {
    await db.delete(memexes).where(eq(memexes.id, id)).catch(() => {});
  }
  for (const id of cleanup.users) {
    await db.delete(users).where(eq(users.id, id)).catch(() => {});
  }
});

async function slugsFor(memexId: string): Promise<{ namespace: string; memex: string }> {
  const m = await db.query.memexes.findFirst({ where: eq(memexes.id, memexId) });
  if (!m) throw new Error(`memex ${memexId} not found`);
  const ns = await db.query.namespaces.findFirst({
    where: eq(namespaces.id, m.namespaceId),
  });
  if (!ns) throw new Error(`namespace for memex ${memexId} not found`);
  return { namespace: ns.slug, memex: m.slug };
}

function refForDoc(slugs: { namespace: string; memex: string }, h: string): string {
  return `${slugs.namespace}/${slugs.memex}/specs/${h}`;
}
function refForChild(
  slugs: { namespace: string; memex: string },
  h: string,
  type: "sections" | "decisions" | "tasks" | "comments" | "acs" | "issues",
  seq: number,
): string {
  const p =
    type === "sections" ? "s" :
    type === "decisions" ? "dec" :
    type === "tasks" ? "t" :
    type === "comments" ? "c" :
    type === "issues" ? "issue" :
    "ac";
  return `${slugs.namespace}/${slugs.memex}/specs/${h}/${type}/${p}-${seq}`;
}

function ctxForMemex(memexId: string, userId: string): ToolCtx {
  return {
    userId,
    resolveMemexFromEntity: async () => memexId,
    resolveMemex: async () => memexId,
    resolveRef: async (ref: string) => {
      const parsed = parseRef(ref);
      if (!parsed.ok) throw new ValidationError(`Invalid ref "${ref}": ${parsed.reason}`);
      const result = await resolveCanonicalRef(parsed.ref);
      if ("redirected" in result) {
        throw new ValidationError(`Ref redirected: "${ref}" → "${result.newRef}".`);
      }
      if ("notFound" in result) {
        throw new NotFoundError(`Ref "${ref}" not found (${result.reason})`);
      }
      // spec-521 dec-2: this harness mirrors the production resolver wrapper, so it
      // mirrors its archived-doc branch too. Unreachable here (no test in this file
      // archives a doc) — present so the ResolveResult union stays exhaustively narrowed.
      if ("archivedDoc" in result) {
        throw new NotFoundError(`Ref "${ref}" not found.`);
      }
      const entity = result.entity;
      const doc = "doc" in entity ? entity.doc : entity.row;
      if (doc.memexId !== memexId) {
        throw new NotFoundError(`Ref "${ref}" not found.`);
      }
      return {
        entity,
        memexId: doc.memexId,
        doc,
        slugs: { namespace: parsed.ref.namespace, memex: parsed.ref.memex },
      };
    },
    workspaceUrl: async () => "",
    verbose: false,
  };
}

// Tools that don't fit the ref-emission contract — terse output is analysis
// text or memex-list, not a per-entity confirmation. Each entry names the
// reason so a future restorer has the context.
/** A probe table that refuses a repeated key. `new Map([...])` keeps only the last
 *  entry for a key, so two probes under one tool name silently ran one (#807 review M1). */
function probeMap<T>(entries: Array<[string, T]>): Map<string, T> {
  const map = new Map<string, T>();
  for (const [key, value] of entries) {
    if (map.has(key)) throw new Error(`duplicate probe key "${key}": key one verb of a folded tool as "tool:verb"`);
    map.set(key, value);
  }
  return map;
}

const SKIPS = new Map<string, string>([
  // spec-360: propose_scaffold_change is an agent-only (non-MCP) tool that
  // returns a structured PROPOSAL (operation + target/text or block-id +
  // before/after), not an entity confirmation — it writes nothing and emits no
  // `ref:` line. The actual write happens on approval through the scaffold route.
  ["propose_scaffold_change", "agent-only scaffold proposal — returns a proposal, not entity-acting"],
  // spec-340: the facets list verb returns the vocabulary listing (key/name/description),
  // a discovery output like list_docs — not an entity confirmation, so no `ref:` line.
  ["facets", "facet vocabulary listing — read tool, not entity-acting"],
  // search_memex is the T-8 sister deliverable. It's a discovery tool whose
  // output mirrors list_memexes / list_docs; not an entity-acting tool, so
  // ref emission isn't required. Skip until T-8 confirms the shape.
  ["search_memex", "T-8 audit — search tool, not entity-acting"],
  // search_issues (spec-112) is a scoped search_memex wrapper — same ranked
  // hit-list output (paths as headings), not entity-acting, so no `ref:` line.
  ["search_issues", "scoped search_memex wrapper — search tool, not entity-acting"],
  // assess_spec emits the rubric + fact sheet keyed on the spec handle, not
  // a per-entity confirmation. Tested separately in spec-tools.integration.
  ["assess_spec", "analysis text keyed on the spec handle"],
  // list_memexes returns memex listings (no entity refs to emit per-row).
  ["list_memexes", "memex-list output, not entity-acting"],
  // send_slack_message returns { ts, channel } — a Slack delivery receipt, not an entity ref.
  ["notify", "Slack / Discord delivery tool — returns ts/channel, not a memex entity ref"],
  // send_discord_message (spec-138) is the same shape via the org's webhook.
  // spec-127 test-event tools — all lead their response with the AC `ref:` and
  // emit no UUID; that ref-emission is asserted directly in
  // mcp/test-event-tools.integration. A dedicated probe here would need a
  // throwaway AC + seeded test_events fixture.
  ["ac_discontinue_events", "emits the AC ref:; ref-emission asserted in mcp/test-event-tools.integration"],
  // get_information returns prose (topic index or topic body), never an entity ref.
  ["get_information", "Read-only guidance tool — returns markdown prose, not a memex entity ref"],
  // get_prompt (spec-263) returns the composed handoff prompt (or a no-handoff
  // explanation) — prompt prose interpolated from slugs/handles, never a UUID.
  // Output asserted byte-for-byte in agent/get-prompt.spec-263.integration.
  // spec-511 t-15: get_prompt is get(view: prompt); skipped per operation.
  ["get:prompt", "Read-only prompt view — returns handoff prompt prose, not a memex entity ref; covered by get-prompt.spec-263.integration"],
  // provision_ac_emission (spec-234) returns a raw emission key + the integration
  // guidance markdown — deliberately NOT a terse `ref:` confirmation. Exercised in
  // agent/spec-234-provision-ac-emission.integration.
  ["provision_ac_emission", "returns an emission key + guidance markdown, not an entity ref; covered by spec-234-provision-ac-emission.integration"],
  // spec-418 t-4 tag-curation tools act on the Memex's tag CATALOGUE, not a
  // doc-tree entity — a catalogue tag carries no canonical `ref:` handle. Output
  // names the tag by its scope::value label (formatTag), never a UUID. Behaviour
  // covered by agent/tags-curation-tools.spec-418.integration.
  ["tag", "catalogue tag has no doc-tree ref; names the scope::value label, not entity-acting in the ref: sense"],
  ["tag_delete", "catalogue tag has no doc-tree ref; names the scope::value label, not entity-acting in the ref: sense"],
  // export_doc (spec-100) returns a lossless full-document markdown export (every
  // comment thread expanded inline), not a terse per-entity confirmation — the
  // b-36 D-8 ref:/no-UUID terseness invariant doesn't apply. Exercised in
  // doc-export.integration.
  // spec-511 t-15: export_doc is get(view: export); skipped per operation.
  ["get:export", "lossless full-document markdown export, not a terse entity confirmation; covered by doc-export.integration"],
  // flag_drift / propose_standard_change are PROBED below (b-36 D-8): since the
  // ref-emission fix they return the canonical `ref:` of the drift/plan_revision
  // comment instead of raw section/comment UUIDs.
  // spec-300 t-4 skill tools — each leads its response with the canonical Skill
  // `ref:` (`<ns>/<mx>/skills/skill-N`) and emits no raw UUID; list_skills is a
  // listing like list_docs. That ref-emission is asserted directly in
  // mcp/skills-tools.integration (create/get/delete lead with `ref:`, ac-32/ac-34),
  // so a dedicated probe here would only duplicate a fixture-heavy setup.
  // spec-511 t-15 (dec-12): list_skills is list(of: skills); skipped per operation.
  ["list:skills", "skill listing output (like list_docs); per-row canonical skill refs asserted in mcp/skills-tools.integration"],
  // spec-605 t-2: the drift listing needs a Memex holding every kind of inbox item.
  ["list:drift", "drift listing, a comment ref: per row; ref: and no-UUID asserted in mcp/drift-list.spec-605.integration"],
  ["get_skill", "leads with the canonical skill ref:; asserted in mcp/skills-tools.integration (ac-32/ac-34)"],
  ["skill", "leads with the canonical skill ref:; asserted in mcp/skills-tools.integration (ac-31/ac-36/ac-20)"],
  ["skill_file", "leads with the canonical skill ref:; asserted in mcp/skills-tools.integration (spec-511 dec-3)"],
  // spec-590 t-12: every milestone verb and read needs a Memex with Milestones switched
  // on, org members as owner and assignees, a bound tag and Specs carrying it (two
  // milestones for rank). mcp/milestones-tools.spec-590.integration builds exactly that
  // and runs each of these operations through createMcpServer, asserting on every
  // success that the response carries `ref:` and no UUID (its expectOk). Probing them
  // here would only duplicate that fixture, as for the skill tools above.
  ...(
    [
      ["milestone:create", "leads with the new ms-N ref:"],
      ["milestone:update", "leads with the milestone ref:"],
      ["milestone:ac", "leads with the milestone AC ref:"],
      ["milestone:order", "leads with the milestone ref:, then the Spec refs in order"],
      ["milestone:rank", "leads with the milestone ref:"],
      ["milestone:archive", "leads with the milestone ref:"],
      ["list:milestones", "milestone listing, a ref: per row"],
      ["get:history", "a milestone's history page, under its ref:"],
    ] as const
  ).map(([op, what]): [string, string] => [op, `${what}; ref:/no-UUID asserted per call in mcp/milestones-tools.spec-590.integration`]),
  // spec-592 t-6: the burn-up needs a started milestone with a past; its own MCP suite builds
  // one and asserts the leading ref: and no UUID on the rendered view.
  ["get:burnup", "a started milestone's burn-up page, under its ref:; ref:/no-UUID asserted in mcp/milestones-burnup.spec-592.integration"],
  // spec-592 t-5: pause / unpause need a started milestone with member Specs; their own MCP suite
  // builds one and asserts the leading ref: and no UUID on every reply.
  ["milestone:pause", "leads with the milestone ref:; ref:/no-UUID asserted in mcp/milestones-pause.spec-592.integration"],
  ["milestone:unpause", "leads with the milestone ref:; ref:/no-UUID asserted in mcp/milestones-pause.spec-592.integration"],
  // spec-593 t-4: reason needs a started milestone with a change needing a reason; its own
  // MCP suite builds one and asserts the leading ref: and no UUID on every reply.
  ["milestone:reason", "leads with the milestone ref:; ref:/no-UUID asserted in mcp/milestones-reason.spec-593.integration"],
  // spec-608 t-5: remove-ac needs a milestone AC in Plan; its own MCP suite builds one and
  // asserts the leading AC ref: and no UUID on every reply.
  ["milestone:remove-ac", "leads with the milestone AC ref:; ref:/no-UUID asserted in mcp/milestones-remove-ac.spec-608.integration"],
  // spec-599 t-3: restore needs an archived milestone with its tag; its own MCP suite builds
  // one and asserts the leading ref: and no UUID on every reply.
  ["milestone:restore", "leads with the milestone ref:; ref:/no-UUID asserted in mcp/milestones-archive.spec-599.integration"],
  // spec-692 t-4: measure needs a milestone AC, and the measures view a measured Outcome with
  // counted events; their own suites build both and assert the ref: and no UUID.
  ["milestone:measure", "leads with the milestone AC ref:; ref:/no-UUID asserted in services/.ee/outcomes/measure.spec-692.integration"],
  ["get:measures", "emits each measured AC's ref:; ref:/no-UUID asserted in services/.ee/outcomes/outcome-view.spec-692.integration"],
]);

interface ProbeCase {
  input: () => Record<string, unknown>;
}

describe("regression: every entity-acting MCP tool emits `ref:` and no raw UUID (b-36 D-8)", () => {
  let memexId: string;
  let userId: string;
  let slugs: { namespace: string; memex: string };
  let docHandle: string;
  let docId: string;
  let sectionSeq: number;
  let openDecSeq: number;
  let openDecId: string;
  let acSeqForSupersede: number;
  let acSeqForApply: number;
  let acceptSupersessionRef: string;
  /** spec-566 t-7: the override probe needs a Spec that is actually BLOCKED, on
   *  its own doc so it cannot depend on which sibling probes have run. */
  let overrideGateDocHandle: string;
  /** spec-589 t-3: one Spec per pause verb, so no probe depends on another's order. */
  let pauseDocHandles: { pause: string; unpause: string; proceed: string };
  let supersedePredHandle: string;
  let supersedeSuccHandle: string;
  let rejectSupersessionRef: string;
  let resolvedDecSeq: number;
  let candDecSeq1: number;
  let candDecSeq2: number;
  let deleteDecSeq: number;
  let taskSeq1: number;
  let taskSeq2: number;
  let commentSeq: number;
  // spec-605 t-6: the assign / unassign probes work on a comment of their own.
  let assignCommentSeq: number;
  let userEmail: string;
  let memexIdForUpd: string;
  let slugsForUpd: { namespace: string; memex: string };
  let docHandleForUpd: string;
  let acSeqForGet: number;
  let acSeqForUpdate: number;
  let acSeqForDelete: number;
  let acSeqForLink: number;
  // Issues (spec-112): get/update/resolve probes.
  let issueSeqForGet: number;
  let issueSeqForUpdate: number;
  let issueSeqForResolve: number;
  // Issues (spec-112 t-6): an open issue for convert_issue_to_task, and a task
  // for kick_task_to_issue — both produce a `ref:` line on a fresh entity.
  let issueSeqForConvert: number;
  let taskSeqForKick: number;
  // Standard fixtures (spec-143 dec-1): flag_drift + propose_standard_change
  // act on a standard SECTION (raw UUID input — no handle scheme) and emit a
  // `ref:` to the comment that lands under the standard's std-N handle.
  let driftSectionRef: string;
  let proposeSectionRef: string;
  let proposeClauseRef: string;
  // spec-530 t-4: accept_standard_change needs an OPEN proposal to apply. Authored in
  // beforeAll (not by the propose probe) so its comment seq is stable regardless of
  // which probes run or in what order.
  let acceptCommentRef: string;
  // spec-511 t-12: the clause verbs are probed on a section and a clause of their own.
  let clauseSectionRef: string;
  let clauseRef: string;

  beforeAll(async () => {
    memexId = await makeTestMemex("ref-emit");
    cleanup.memexes.push(memexId);
    slugs = await slugsFor(memexId);
    const [u] = await db
      .insert(users)
      .values({ email: `ref-emit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as never)
      .returning();
    cleanup.users.push(u.id);
    userId = u.id;
    userEmail = (u as { email: string }).email;
    // An assignee must be a member of the Memex (spec-605 dec-5), so the caller is one.
    const orgId = await getOrgIdForMemex(memexId);
    if (!orgId) throw new Error("fixture memex has no org");
    await db.insert(orgMemberships).values({ userId, orgId, role: "member" });

    // Spec in build (for task / list_tasks / etc.).
    const doc = await createDocDraft(memexId, "RefEmit Doc", "x", "spec");
    docHandle = doc.handle;
    docId = doc.id;
    cleanup.docs.push(doc.id);
    await db
      .update(documents)
      .set({ status: "build", statusChangedAt: new Date() })
      .where(eq(documents.id, doc.id));
    const sec = await addSection(memexId, doc.id, "design", "body");
    sectionSeq = sec.seq;

    // Decisions: open, resolved, two candidates.
    const [openDec] = await db
      .insert(decisions)
      .values({ memexId, docId, seq: 100, title: "Open Q" } as never)
      .returning();
    openDecSeq = openDec.seq;
    openDecId = openDec.id;
    const [resolvedDec] = await db
      .insert(decisions)
      .values({
        memexId,
        docId,
        seq: 101,
        title: "Resolved Q",
        status: "resolved",
        resolution: "answered",
      } as never)
      .returning();
    resolvedDecSeq = resolvedDec.seq;
    const [c1] = await db
      .insert(decisions)
      .values({ memexId, docId, seq: 102, title: "Cand 1", status: "candidate" } as never)
      .returning();
    candDecSeq1 = c1.seq;
    const [c2] = await db
      .insert(decisions)
      .values({ memexId, docId, seq: 103, title: "Cand 2", status: "candidate" } as never)
      .returning();
    candDecSeq2 = c2.seq;
    // spec-511 t-13: a throwaway for decision(verb: "delete"), which needs a probe of its
    // own now that it is one verb of `decision` (deleting a shared fixture would not do).
    const [d4] = await db
      .insert(decisions)
      .values({ memexId, docId, seq: 104, title: "Delete me" } as never)
      .returning();
    deleteDecSeq = d4.seq;

    // Two tasks.
    const [t1] = await db
      .insert(tasks)
      .values({ memexId, docId, seq: 100, title: "T1", description: "x" } as never)
      .returning();
    taskSeq1 = t1.seq;
    const [t2] = await db
      .insert(tasks)
      .values({ memexId, docId, seq: 101, title: "T2", description: "x" } as never)
      .returning();
    taskSeq2 = t2.seq;

    // Comment for comment(verb: "resolve") + list_comments.
    const c = await addComment(memexId, sec.id, "tester", "Probe comment", {
      type: "discussion",
    });
    commentSeq = c.seq;
    const toAssign = await addComment(memexId, sec.id, "tester", "Probe comment to assign", {
      type: "discussion",
    });
    assignCommentSeq = toAssign.seq;

    // Four ACs for get/update/delete/link probes.
    const [ac1] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 1, kind: "scope", statement: "probe get_ac" } as never)
      .returning();
    acSeqForGet = ac1.seq;
    const [ac2] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 2, kind: "scope", statement: "probe update_ac" } as never)
      .returning();
    acSeqForUpdate = ac2.seq;
    const [ac3] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 3, kind: "scope", statement: "probe delete_ac" } as never)
      .returning();
    acSeqForDelete = ac3.seq;
    const [ac4] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 4, kind: "implementation", statement: "probe link_ac" } as never)
      .returning();
    acSeqForLink = ac4.seq;

    // spec-566 t-2 (ac-18): the three supersession verbs. Each needs its OWN
    // criterion — propose refuses a second proposal while one is open, and accept
    // and reject each consume the one they are given.
    const [ac5] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 5, kind: "implementation", statement: "probe propose supersession" } as never)
      .returning();
    acSeqForSupersede = ac5.seq;
    for (const [seq, statement] of [
      [6, "probe accept supersession"],
      [7, "probe reject supersession"],
    ] as const) {
      const [row] = await db
        .insert(acs)
        .values({ memexId, briefId: docId, seq, kind: "implementation", statement } as never)
        .returning();
      // Authored here rather than by the propose probe, so the comment seq is
      // stable whichever probes run and in whatever order — the same reason
      // acceptCommentRef above is seeded in beforeAll.
      const proposal = await proposeAcSupersession({
        memexId,
        acId: row.id,
        decisionId: openDecId,
        proposedStatement: "RefEmit: superseding statement.",
        rationale: "refemit supersession rationale",
      });
      const ref = `${refForDoc(slugs, docHandle)}/comments/c-${proposal.comment.seq}`;
      if (seq === 6) acceptSupersessionRef = ref;
      else rejectSupersessionRef = ref;
    }
    // spec-657 dec-1: apply consumes its criterion too, so it gets its own.
    const [ac8] = await db
      .insert(acs)
      .values({ memexId, briefId: docId, seq: 8, kind: "implementation", statement: "probe apply supersession" } as never)
      .returning();
    acSeqForApply = ac8.seq;

    // spec-566 t-7: `spec(verb: "override")` REFUSES when nothing is blocked, so its
    // probe needs a Spec holding an unaccepted proposal. Its own doc, because
    // the proposals above are consumed by the accept/reject probes and the
    // remaining ones depend on execution order.
    const gateDoc = await createDocDraft(memexId, "RefEmit Gate Doc", "x", "spec");
    overrideGateDocHandle = gateDoc.handle;
    cleanup.docs.push(gateDoc.id);

    // spec-589 t-3: `spec(verb: "pause" | "unpause" | "proceed")`, each on its own Spec.
    // unpause and proceed act on a pause, so theirs start paused; proceed REFUSES on a
    // Spec that is not.
    const [pDoc, uDoc, prDoc] = await Promise.all(
      ["RefEmit Pause", "RefEmit Unpause", "RefEmit Proceed"].map((t) => createDocDraft(memexId, t, "x", "spec")),
    );
    cleanup.docs.push(pDoc.id, uDoc.id, prDoc.id);
    pauseDocHandles = { pause: pDoc.handle, unpause: uDoc.handle, proceed: prDoc.handle };
    for (const d of [uDoc, prDoc]) {
      await pauseSpec(memexId, d.id, "refemit fixture pause", { actorUserId: userId, channel: "mcp" });
    }
    const [gateAc] = await db
      .insert(acs)
      .values({
        memexId,
        briefId: gateDoc.id,
        seq: 1,
        kind: "implementation",
        statement: "probe override done gate",
      } as never)
      .returning();
    const [gateDec] = await db
      .insert(decisions)
      .values({ memexId, docId: gateDoc.id, seq: 1, title: "RefEmit gate decision" } as never)
      .returning();
    await proposeAcSupersession({
      memexId,
      acId: gateAc.id,
      decisionId: gateDec.id,
      rationale: "refemit gate rationale",
    });

    // spec-511 t-12: spec(verb: "supersede") needs a SECOND Spec ref, and it changes
    // what every later read of its subject returns (a supersession lead line). Its own
    // pair of docs, so no sibling probe on the shared fixture is perturbed (std-37).
    // Until the fold it was a documented skip for that reason; a folded tool has to be
    // probed verb by verb (#807 review M1), so the hazard is avoided, not inherited.
    const supersedePred = await createDocDraft(memexId, "RefEmit Superseded Doc", "x", "spec");
    const supersedeSucc = await createDocDraft(memexId, "RefEmit Successor Doc", "x", "spec");
    supersedePredHandle = supersedePred.handle;
    supersedeSuccHandle = supersedeSucc.handle;
    cleanup.docs.push(supersedePred.id, supersedeSucc.id);

    // Three Issues on the build Spec for get/update/resolve probes (spec-112).
    const iGet = await createIssue({ memexId, docId, title: "RefEmit issue get", body: "x", type: "bug" });
    issueSeqForGet = iGet.seq;
    const iUpd = await createIssue({ memexId, docId, title: "RefEmit issue update", body: "x", type: "bug" });
    issueSeqForUpdate = iUpd.seq;
    const iRes = await createIssue({ memexId, docId, title: "RefEmit issue resolve", body: "x", type: "todo" });
    issueSeqForResolve = iRes.seq;
    // An open issue for the convert probe (down-bridge → fresh Task ref).
    const iConv = await createIssue({ memexId, docId, title: "RefEmit issue convert", body: "x", type: "bug" });
    issueSeqForConvert = iConv.seq;
    // A standalone task for the kick probe (up-bridge → fresh Issue ref). seq 102
    // continues the manual task-seq sequence used by taskSeq1/taskSeq2 above.
    const [tKick] = await db
      .insert(tasks)
      .values({ memexId, docId, seq: 102, title: "RefEmit kick task", description: "x" } as never)
      .returning();
    taskSeqForKick = tKick.seq;

    // Separate memex for the spec:update probe.
    memexIdForUpd = await makeTestMemex("ref-emit-upd");
    cleanup.memexes.push(memexIdForUpd);
    slugsForUpd = await slugsFor(memexIdForUpd);
    const dUpd = await createDocDraft(memexIdForUpd, "Update Doc", "x", "spec");
    docHandleForUpd = dUpd.handle;
    cleanup.docs.push(dUpd.id);

    // Standard with two sections — one each for the flag_drift and
    // propose_standard_change probes. Same memex as the default probe ctx, so
    // resolveMemexFromEntity resolves.
    const std = await createStandard(memexId, {
      title: "RefEmit Standard",
      sections: [
        { sectionType: "rule-drift", content: "Original rule body for drift probe." },
        { sectionType: "rule-propose", content: "Original rule body for propose probe." },
        { sectionType: "rule-accept", content: "Original rule body for accept probe." },
        { sectionType: "rule-clause", content: "Original rule body for clause probes." },
      ],
    });
    cleanup.docs.push(std.id);
    // spec-143 ac-14: the drift verbs take the canonical section ref, not a UUID.
    const stdBase = `${slugs.namespace}/${slugs.memex}/standards/${std.handle}`;
    driftSectionRef = `${stdBase}/sections/s-${std.sections.find((s) => s.sectionType === "rule-drift")!.seq}`;
    proposeSectionRef = `${stdBase}/sections/s-${std.sections.find((s) => s.sectionType === "rule-propose")!.seq}`;
    // spec-530 t-2: propose_standard_change targets a CLAUSE now. flag_drift keeps
    // the section grain — an observation is about a rule, a proposal changes clause text.
    const probeClause = await createClause(
      memexId,
      std.sections.find((s) => s.sectionType === "rule-propose")!.id,
      "RefEmit: original rule body.",
    );
    proposeClauseRef = `${stdBase}/clauses/cl-${probeClause.seq}`;
    // spec-530 t-4: an open proposal on its own section, for the accept probe.
    const acceptClause = await createClause(
      memexId,
      std.sections.find((s) => s.sectionType === "rule-accept")!.id,
      "RefEmit: rule body to be accepted.",
    );
    const acceptProposal = await proposeStandardChange(
      memexId,
      [{ op: "edit", clauseId: acceptClause.id, after: "RefEmit: accepted rule body." }],
      "refemit accept rationale",
    );
    acceptCommentRef = `${stdBase}/comments/c-${acceptProposal.comment.seq}`;
    const clauseSection = std.sections.find((s) => s.sectionType === "rule-clause")!;
    clauseSectionRef = `${stdBase}/sections/s-${clauseSection.seq}`;
    const sharedClause = await createClause(memexId, clauseSection.id, "RefEmit: clause probe body.");
    clauseRef = `${stdBase}/clauses/cl-${sharedClause.seq}`;
  });

  // Build the per-tool case registry. One per shared spec that emits a
  // per-entity confirmation.
  function casesByName(): Map<string, ProbeCase & { memexId?: string }> {
    return probeMap<ProbeCase & { memexId?: string }>([
      ["list_docs", { input: () => ({ memex: `${slugs.namespace}/${slugs.memex}` }) }],
      ["get_doc", { input: () => ({ ref: refForDoc(slugs, docHandle) }) }],
      [
        "create_doc",
        {
          input: () => ({
            memex: `${slugs.namespace}/${slugs.memex}`,
            title: "RefEmit Inner",
            purpose: "probe",
            docType: "spec",
          }),
        },
      ],
      [
        // spec-416: the dedicated standard-creation verb (no docType). Like
        // create_doc it mints a doc and emits its canonical `ref:` (a std-N
        // standard ref), never a raw UUID.
        "create_standard",
        {
          input: () => ({
            memex: `${slugs.namespace}/${slugs.memex}`,
            title: "RefEmit Standard (create_standard probe)",
            purpose: "Rule: probe body for the create_standard ref-emission case.",
          }),
        },
      ],
      [
        "spec:update",
        {
          input: () => ({
            verb: "update",
            ref: refForDoc(slugsForUpd, docHandleForUpd),
            title: "Renamed-for-ref-emit",
          }),
          memexId: memexIdForUpd,
        },
      ],
      [
        // spec-409: ground_spec returns "Spec ref: <canonical> marked code-grounded…"
        // — entity-acting (document/updated), emits ref + no raw UUID. codebase_present
        // is the dec-3 presence assertion the tool requires.
        "ground_spec",
        {
          input: () => ({ ref: refForDoc(slugs, docHandle), codebase_present: true }),
        },
      ],
      [
        // spec-535: set_sensitive returns "Spec ref: <canonical> …" on both
        // branches — entity-acting (document/updated), ref + no raw UUID.
        //
        // Probed with `sensitive: false` deliberately. The fixture doc starts
        // unflagged, so clearing is a genuine no-op on state while still taking
        // the full write path and emitting the ref line. Flagging it instead
        // would put a warning block at the top of every later read of the shared
        // fixture and perturb sibling probes (std-37) — the same hazard that made
        // supersede_spec a documented skip until spec-511 t-12 gave it its own docs,
        // avoided here rather than inherited.
        "set_sensitive",
        {
          input: () => ({ ref: refForDoc(slugs, docHandle), sensitive: false }),
        },
      ],
      [
        "section:add",
        {
          input: () => ({
            verb: "add",
            ref: refForDoc(slugs, docHandle),
            sectionType: `ref-emit-${Math.random().toString(36).slice(2, 8)}`,
            content: "body",
          }),
        },
      ],
      [
        // spec-260: appends a versioned qa_report section; the terse response
        // carries the new section's child ref.
        "write_qa_report",
        {
          input: () => ({
            ref: refForDoc(slugs, docHandle),
            content: "Probe QA report body.",
          }),
        },
      ],
      [
        "section:update",
        {
          input: () => ({
            verb: "update",
            ref: refForChild(slugs, docHandle, "sections", sectionSeq),
            content: "new body",
          }),
        },
      ],
      [
        // spec-503: literal find/replace on the shared section. Runs after
        // section:update in catalogue order, so the body is "new body" here;
        // the edit keeps that text stable ("new body" → "new body probed")
        // without perturbing seq/sectionType for later cases.
        "section:edit",
        {
          input: () => ({
            verb: "edit",
            ref: refForChild(slugs, docHandle, "sections", sectionSeq),
            oldText: "new body",
            newText: "new body probed",
          }),
        },
      ],
      [
        "section:retitle",
        {
          // Title-only retitle keeps seq/sectionType stable, so it doesn't
          // perturb other cases that key off the shared section's seq.
          input: () => ({
            verb: "retitle",
            ref: refForChild(slugs, docHandle, "sections", sectionSeq),
            title: "RefEmit Retitled",
          }),
        },
      ],
      // spec-511 t-12: delete then restore the shared section, in that order. The s-N is
      // frozen across both and restore makes it live again, so later cases keyed off the
      // section's seq still find it.
      [
        "section:delete",
        { input: () => ({ verb: "delete", ref: refForChild(slugs, docHandle, "sections", sectionSeq) }) },
      ],
      [
        "section:restore",
        { input: () => ({ verb: "restore", ref: refForChild(slugs, docHandle, "sections", sectionSeq) }) },
      ],
      [
        "decision:create",
        { input: () => ({ verb: "create", ref: refForDoc(slugs, docHandle), title: "RefEmit Q" }) },
      ],
      [
        "decision:update",
        {
          input: () => ({
            verb: "update",
            ref: refForChild(slugs, docHandle, "decisions", resolvedDecSeq),
            status: "open",
          }),
        },
      ],
      [
        "decision:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: refForChild(slugs, docHandle, "decisions", openDecSeq),
            resolution: "probe answer",
          }),
        },
      ],
      [
        "decision:approve",
        { input: () => ({ verb: "approve", ref: refForChild(slugs, docHandle, "decisions", candDecSeq1) }) },
      ],
      [
        "decision:reject",
        {
          input: () => ({
            verb: "reject",
            ref: refForChild(slugs, docHandle, "decisions", candDecSeq2),
            reason: "probe reject",
          }),
        },
      ],
      [
        "decision:delete",
        { input: () => ({ verb: "delete", ref: refForChild(slugs, docHandle, "decisions", deleteDecSeq) }) },
      ],
      // spec-511 t-15 (dec-12): the list family is list(of).
      ["list:tasks", { input: () => ({ of: "tasks", ref: refForDoc(slugs, docHandle) }) }],
      [
        "task:create",
        {
          input: () => ({
            verb: "create",
            ref: refForDoc(slugs, docHandle),
            title: "RefEmit new task",
            description: "x",
          }),
        },
      ],
      [
        "task:update",
        {
          input: () => ({
            verb: "update",
            ref: refForChild(slugs, docHandle, "tasks", taskSeq1),
            status: "in_progress",
          }),
        },
      ],
      ["task_delete", { input: () => ({ ref: refForChild(slugs, docHandle, "tasks", taskSeq2) }) }],
      [
        "comment:add",
        {
          input: () => ({
            verb: "add",
            ref: refForChild(slugs, docHandle, "sections", sectionSeq),
            authorName: "probe",
            content: "ref-emit comment",
          }),
        },
      ],
      ["list:comments", { input: () => ({ of: "comments", ref: refForChild(slugs, docHandle, "sections", sectionSeq) }) }],
      [
        "comment:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: refForChild(slugs, docHandle, "comments", commentSeq),
          }),
        },
      ],
      [
        "comment:assign",
        {
          input: () => ({
            verb: "assign",
            ref: refForChild(slugs, docHandle, "comments", assignCommentSeq),
            user: userEmail,
          }),
        },
      ],
      [
        "comment:unassign",
        {
          input: () => ({
            verb: "unassign",
            ref: refForChild(slugs, docHandle, "comments", assignCommentSeq),
          }),
        },
      ],
      [
        "ac:create",
        {
          input: () => ({
            verb: "create",
            ref: refForDoc(slugs, docHandle),
            kind: "scope",
            statement: "probe create_ac",
          }),
        },
      ],
      ["list:acs", { input: () => ({ of: "acs", ref: refForDoc(slugs, docHandle) }) }],
      // spec-511 t-15: get_ac / get_test_matrix are get(view: content | tests).
      ["get:content", { input: () => ({ view: "content", ref: refForChild(slugs, docHandle, "acs", acSeqForGet) }) }],
      ["get:tests", { input: () => ({ view: "tests", ref: refForChild(slugs, docHandle, "acs", acSeqForGet) }) }],
      [
        "ac:update",
        {
          input: () => ({
            verb: "update",
            ref: refForChild(slugs, docHandle, "acs", acSeqForUpdate),
            statement: "probe update_ac (updated)",
          }),
        },
      ],
      ["ac_delete", { input: () => ({ ref: refForChild(slugs, docHandle, "acs", acSeqForDelete) }) }],
      [
        "ac:link",
        {
          input: () => ({
            verb: "link",
            ref: refForChild(slugs, docHandle, "acs", acSeqForLink),
            decision_ref: refForChild(slugs, docHandle, "decisions", openDecSeq),
          }),
        },
      ],
      // ── Issues (spec-112) ──
      [
        "issue:register",
        {
          input: () => ({
            verb: "register",
            spec_ref: refForDoc(slugs, docHandle),
            title: "RefEmit registered issue",
            body: "x",
            type: "bug",
          }),
        },
      ],
      ["list:issues", { input: () => ({ of: "issues", ref: refForDoc(slugs, docHandle) }) }],
      // spec-511 t-15: get_issue is get(view: content) on an Issue ref — the content probe
      // above reads an AC; the Issue read is asserted in get-tool.spec-511.integration.
      [
        "issue:update",
        {
          input: () => ({
            verb: "update",
            ref: refForChild(slugs, docHandle, "issues", issueSeqForUpdate),
            severity: "high",
          }),
        },
      ],
      [
        "issue:resolve",
        {
          input: () => ({
            verb: "resolve",
            ref: refForChild(slugs, docHandle, "issues", issueSeqForResolve),
            resolution: "wont_fix",
          }),
        },
      ],
      [
        "issue:convert-to-task",
        {
          input: () => ({
            verb: "convert-to-task",
            ref: refForChild(slugs, docHandle, "issues", issueSeqForConvert),
          }),
        },
      ],
      [
        "kick_task_to_issue",
        {
          input: () => ({
            ref: refForChild(slugs, docHandle, "tasks", taskSeqForKick),
            reason: "needs offline DNS change",
          }),
        },
      ],
      // ── Assignment + checkout (spec-118 / spec-371) — verbs of `spec` since spec-651
      // removed per-Spec roles and the `role` tool. Each echoes the Spec ref, no UUID.
      ["spec:assign", { input: () => ({ verb: "assign", ref: refForDoc(slugs, docHandle), user: userId }) }],
      ["spec:unassign", { input: () => ({ verb: "unassign", ref: refForDoc(slugs, docHandle), user: userId }) }],
      ["spec:claim", { input: () => ({ verb: "claim", ref: refForDoc(slugs, docHandle) }) }],
      ["spec:unclaim", { input: () => ({ verb: "unclaim", ref: refForDoc(slugs, docHandle) }) }],
      // ── Assets (spec-660) — attach echoes the new asset ref, detach the asset it removed.
      ["spec:attach", { input: () => ({ verb: "attach", ref: refForDoc(slugs, docHandle), title: "Probe link", url: "https://example.com/probe" }) }],
      ["spec:detach", { input: () => ({ verb: "detach", ref: `${refForDoc(slugs, docHandle)}/assets/asset-1` }) }],
      // ── Standards drift tools (spec-143 dec-1, ac-14) ──
      // Canonical standard-section `ref` in, `ref:` to the comment under the
      // standard's std-N handle out.
      [
        "standard:flag-drift",
        {
          input: () => ({
            verb: "flag-drift",
            reason: "A one-line reason for the Inbox.",
            ref: driftSectionRef,
            observation: "RefEmit: the code no longer matches this rule.",
          }),
        },
      ],
      [
        "standard:propose-change",
        {
          input: () => ({
            verb: "propose-change",
            reason: "A one-line reason for the Inbox.",
            operations: [
              { op: "edit", ref: proposeClauseRef, body: "RefEmit: corrected rule body." },
            ],
            rationale: "refemit rationale",
          }),
        },
      ],
      [
        "standard:accept-change",
        {
          input: () => ({ verb: "accept-change", ref: acceptCommentRef }),
        },
      ],
      // spec-669 dec-1: takes the Standard's own ref and echoes it back.
      [
        "standard:describe",
        {
          input: () => ({
            verb: "describe",
            ref: driftSectionRef.split("/sections/")[0],
            shortName: "RefEmit rule",
            plainSummary: "RefEmit: what this rule asks for, in one sentence.",
          }),
        },
      ],
      // ── Clause verbs (spec-511 t-12) ──
      // The shared clause is edited, then deleted and restored in that order, so it
      // ends live with its cl-N unchanged.
      ["clause:add", { input: () => ({ verb: "add", ref: clauseSectionRef, body: "RefEmit: added clause." }) }],
      ["clause:edit", { input: () => ({ verb: "edit", ref: clauseRef, body: "RefEmit: edited clause." }) }],
      ["clause:delete", { input: () => ({ verb: "delete", ref: clauseRef }) }],
      ["clause:restore", { input: () => ({ verb: "restore", ref: clauseRef }) }],
      // ── AC supersession (spec-566 t-2, ac-18) ──
      // Probed HERE rather than in a parallel check of their own, which is what
      // ac-18 asks for: the criterion goes in as a canonical ac-N ref, the
      // superseding decision as a canonical dec-N ref, and every response leads
      // with a `ref:` and carries no raw UUID. The sibling
      // uuid-input-rejection gate covers the `ref` argument for all three.
      [
        "ac_supersession:propose",
        {
          input: () => ({
            verb: "propose",
            reason: "A one-line reason for the Inbox.",
            ref: refForChild(slugs, docHandle, "acs", acSeqForSupersede),
            decision_ref: refForChild(slugs, docHandle, "decisions", openDecSeq),
            proposed_statement: "RefEmit: proposed superseding statement.",
            rationale: "refemit rationale",
          }),
        },
      ],
      ["ac_supersession:accept", { input: () => ({ verb: "accept", ref: acceptSupersessionRef }) }],
      ["ac_supersession:reject", { input: () => ({ verb: "reject", ref: rejectSupersessionRef }) }],
      [
        "ac_supersession:apply",
        {
          input: () => ({
            verb: "apply",
            ref: refForChild(slugs, docHandle, "acs", acSeqForApply),
            decision_ref: refForChild(slugs, docHandle, "decisions", openDecSeq),
            proposed_statement: "RefEmit: applied statement.",
          }),
        },
      ],
      // spec-511 t-12 (dec-8): spec(verb: supersede | override). The Spec goes in as
      // a canonical spec-N ref and the response leads with `ref:` and carries no raw
      // UUID, like every sibling.
      [
        "spec:supersede",
        {
          input: () => ({
            verb: "supersede",
            ref: refForDoc(slugs, supersedePredHandle),
            supersededBy: refForDoc(slugs, supersedeSuccHandle),
          }),
        },
      ],
      [
        "spec:override",
        {
          input: () => ({
            verb: "override",
            ref: refForDoc(slugs, overrideGateDocHandle),
            reason: "refemit override reason",
          }),
        },
      ],
      // spec-455 t-5: spec(verb: place). The Spec goes in as a canonical spec-N ref and
      // the confirmation leads with `ref:` and names no key or UUID.
      ["spec:place", { input: () => ({ verb: "place", ref: refForDoc(slugs, docHandle), top: true }) }],
      // spec-589 t-3: spec(verb: pause | unpause | proceed), each on its own Spec.
      ...(["pause", "unpause", "proceed"] as const).map((
        verb,
      ): [string, ProbeCase] => [
        `spec:${verb}`,
        { input: () => ({ verb, ref: refForDoc(slugs, pauseDocHandles[verb]), reason: `refemit ${verb}` }) },
      ]),
      // spec-664: spec(verb: draft | ready) — a label beside the phase; ready on a Spec
      // that is not a draft is the no-op, which still answers with its ref.
      ["spec:draft", { input: () => ({ verb: "draft", ref: refForDoc(slugs, pauseDocHandles.pause) }) }],
      ["spec:ready", { input: () => ({ verb: "ready", ref: refForDoc(slugs, pauseDocHandles.pause) }) }],
    ]);
  }

  it("every catalogued shared spec is either probed here or skipped with justification", () => {
    const cases = casesByName();
    const missing: string[] = [];
    for (const spec of toolSpecs) {
      if (SKIPS.has(spec.name)) continue;
      // A probe key is a tool name, or `tool:verb` for one verb of a folded tool (spec-511).
      // A tool with several verbs needs a `tool:verb` probe for EACH of them: one probe
      // for the tool would leave its other verbs unexercised (#807 review M1).
      const verbKeys = operationsOf(spec.name);
      const keys = [...cases.keys()];
      if (verbKeys.length > 1) {
        // spec-511 t-15: one verb may be skipped on its own (`get:prompt`), with its reason.
        for (const key of verbKeys) if (!keys.includes(key) && !SKIPS.has(key)) missing.push(key);
      } else if (!keys.some((key) => key.split(":")[0] === spec.name)) {
        missing.push(spec.name);
      }
    }
    expect(
      missing,
      missing.length === 0
        ? ""
        : `Add either a case in casesByName() or a SKIPS entry with reason for: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("every probed terse response contains `ref:` and no raw UUID", async () => {
    const cases = casesByName();
    const failures: string[] = [];
    for (const [name, c] of cases) {
      // A `tool:verb` key must exercise that verb: its input sends the verb the key
      // names, so a mislabelled probe cannot satisfy the per-verb completeness check.
      const [toolName, keyVerb] = name.split(":");
      if (keyVerb !== undefined && c.input()[verbArgOf(toolName)] !== keyVerb) {
        failures.push(`${name}: probe input sends ${verbArgOf(toolName)}=${JSON.stringify(c.input()[verbArgOf(toolName)])}, not "${keyVerb}"`);
        continue;
      }
      const spec = toolSpecs.find((s) => s.name === name.split(":")[0]);
      if (!spec) {
        failures.push(`${name}: spec not registered`);
        continue;
      }
      try {
        const out = await spec.handler(c.input(), ctxForMemex(c.memexId ?? memexId, userId));
        if (UUID_RE.test(out)) {
          failures.push(`${name}: terse output still contains a raw UUID — ${JSON.stringify(out.slice(0, 200))}`);
        }
        if (!out.includes("ref:")) {
          failures.push(`${name}: terse output missing 'ref:' substring — ${JSON.stringify(out.slice(0, 200))}`);
        }
      } catch (err) {
        failures.push(`${name}: handler threw — ${(err as Error).message}`);
      }
    }
    expect(failures, failures.length === 0 ? "" : failures.join("\n")).toEqual([]);
  });
});
