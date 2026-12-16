// Anthropic Connectors Directory (b-31 W2) requires every MCP tool to carry
// the `annotations: { title, readOnlyHint, destructiveHint }` triple. ~30% of
// directory rejections cite missing or misclassified annotations, so this
// regression test guards against two failure modes:
//
//   1. A new tool ships without annotations (caught by the type — but a future
//      refactor could weaken the type, so we also assert at runtime).
//   2. A read tool is marked `readOnlyHint: false`, or a mutating tool is marked
//      `readOnlyHint: true`. Misclassifying a destructive tool as read-only
//      means Claude calls it without user confirmation — explicitly called out
//      in b-31 R2.
//
// The "expected classification" table below is the source of truth. Update it
// in lockstep with the spec — diverging from it fails the test.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { toolSpecs } from "../agent/tool-specs.js";

// spec-31 ac-2 — the Anthropic Connectors Directory requires every tool to
// surface a correct annotation triple in tools/list. The classification matrix
// below IS the source of truth those annotations are checked against, so the
// matrix tests double as ac-2 verification (the live tools/list catalogue,
// incl. list_memexes, is asserted in mcp/tools-list-annotations.spec-31.test.ts).
const SPEC_31_AC_2 = "mindset-prod/memex-building-itself/specs/spec-31/acs/ac-2";

// Classification matrix — keep in sync with the spec annotations.
// Read-only: list_*, get_*, search_*, code_search, list_memexes, export_doc.
// Destructive (irreversible): delete_task, delete_ac, kick_task_to_issue
// (deletes the agent Task — irreversible row removal, spec-112 ac-31).
// Everything else: writing, but reversible.
const READ_ONLY = new Set<string>([
  "list_docs",
  "get_doc",
  "list_tasks",
  "list_comments",
  "search_memex",
  "list_repos",
  "get_repo",
  "list_symbols",
  "get_symbol",
  "get_file",
  "code_search",
  "list_acs",
  "get_ac",
  // spec-127: per-AC test-event digest read — no mutation.
  "get_test_matrix",
  "get_information",
  // export_doc (spec-100): reads a doc and renders lossless export markdown —
  // no mutation, so readOnlyHint: true.
  "export_doc",
  // get_prompt (spec-263): reads a Spec and composes the phase handoff prompt
  // from the shared Scaffold — no mutation, so readOnlyHint: true.
  "get_prompt",
  // Issues (spec-112): the read side of the issue tool surface.
  "list_issues",
  "get_issue",
  "search_issues",
  // Roles (spec-118): the read side of the roles tool surface.
  "get_spec_roles",
  // spec-511 t-15: get(ref, view) folds get_ac, get_issue, get_test_matrix,
  // export_doc, get_prompt and get_spec_roles — every view reads.
  "get",
  // spec-360: propose_scaffold_change returns a structured PROPOSAL and writes
  // nothing — the write happens only on the admin's approval through the
  // existing scaffold route — so readOnlyHint: true.
  "propose_scaffold_change",
  // spec-340: the facets tool's v0 `list` verb only READS the vocabulary — no
  // mutation, so readOnlyHint: true.
  "facets",
  // spec-300: the two Skill read tools. list_skills enumerates a Memex's Skills
  // (metadata only); get_skill reads one Skill's body + file TOC (or mints a
  // signed read URL for one file) — neither mutates, so readOnlyHint: true. The
  // Skill writes are skill (additive) and skill_file (destructive): readOnlyHint false.
  "list_skills",
  "get_skill",
  // spec-511 t-15 (dec-12): list(of) folds list_tasks, list_acs, list_issues,
  // list_comments and list_skills — every `of` reads.
  "list",
]);

// spec-511 t-7: `destructiveHint` is no longer a hand-kept list here. Each
// manifest verb declares `destructive` (@memex/shared tool-manifest.ts) and the
// tool's annotation rolls up from its verbs; the handler annotation must equal
// it. Destructive means irreversible: the row is gone and no tool brings it back
// (spec-358 discontinue_test_events, spec-418 tag_delete, spec-112 kick_task_to_issue).
const SPEC_511_AC_9 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-9";
// Tagged from t-11 on, once skill(verb: edit) stopped destroying files (#777 review M2).
const SPEC_511_AC_8 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8";
const manifestByName = new Map(toolManifest.map((entry) => [entry.name, entry]));

// spec-511 t-7 (dec-3, ac-9): the hard-vs-soft audit of every operation that
// removes or retires data, read from the SERVICE each handler calls — never
// inferred from a delete-statement grep (c-5) and never from the old annotation.
// Paths are under packages/server/src. Re-read the service and update the row
// whenever a delete's implementation changes; the tests below hold the manifest
// to it. Recorded 2026-10-04 (spec-511 c-15 on dec-3).
type DeleteEffect = "hard" | "soft" | "soft-unrestorable";
interface AuditRow {
  tool: string;
  verb: string;
  effect: DeleteEffect;
  evidence: string;
  /** How a user gets it back; required for "soft". */
  recovery?: string;
  /** A truthfulness gap still open, and the task that closes it. */
  openFinding?: string;
}
const DELETE_AUDIT: readonly AuditRow[] = [
  { tool: "task_delete", verb: "delete", effect: "hard",
    evidence: "services/tasks.ts deleteTask → db.delete(tasks); FK cascade drops deps, AC links, facet ballots and task-anchored comments" },
  { tool: "kick_task_to_issue", verb: "kick-from-task", effect: "hard",
    evidence: "services/issues.ts kickTaskToIssue → tx.delete(tasks), same cascade; only title + reason survive in the Issue" },
  { tool: "ac_delete", verb: "delete", effect: "hard",
    evidence: "services/acs.ts deleteAc → db.delete(acs); cascade drops parent links, task links and AC-anchored comments" },
  { tool: "ac_discontinue_events", verb: "discontinue-events", effect: "hard",
    evidence: "services/acs.ts discontinueTestEventsForAc → delete(testEvents) + its summary row" },
  { tool: "tag_delete", verb: "delete", effect: "hard",
    evidence: "services/tags.ts deleteTag → delete(tags), only for a tag no document carries (spec-599 dec-3)" },
  // spec-660: detach is a soft remove; attaching the same asset ref restores it.
  { tool: "spec", verb: "detach", effect: "soft",
    evidence: "services/assets.ts detachAsset → update(docAssets) status 'removed'; the row and any stored bytes stay",
    recovery: "spec(verb: attach) with the asset ref → restoreAsset" },
  { tool: "decision", verb: "delete", effect: "soft",
    evidence: "services/decisions.ts deleteDecision → status 'deleted', previousStatus captured",
    recovery: "decision({ verb: 'update', status }) → restoreDecision" },
  { tool: "skill", verb: "delete", effect: "soft",
    evidence: "services/skills/skills-service.ts archiveSkill → sets archivedAt",
    recovery: "skill({ verb: 'restore' }) → restoreSkill" },
  // t-11 closed the edit finding (dec-3 c-15, option 2): skill(verb: edit) runs
  // editSkill with filePaths 'new-only' — removeFiles refused, an existing path
  // refused, the insert never deletes first — so it is ADDITIVE below. The two
  // operations that destroy bytes moved here.
  { tool: "skill_file", verb: "delete", effect: "hard",
    evidence: "services/skills/skills-service.ts editSkill(filePaths 'existing-only') → applySkillFileOps → delete(skillFiles) + deleteSkillBlob; no version kept" },
  { tool: "skill_file", verb: "replace", effect: "hard",
    evidence: "services/skills/skills-service.ts applySkillFileOps → delete-then-insert of the row; a binary replace overwrites the same blob key, a bucket→inline one deletes the old blob; no version kept" },
  { tool: "comment", verb: "resolve", effect: "soft",
    evidence: "services/comments.ts resolveComment → status update; the hard deleteComment is REST-only",
    recovery: "REST unresolveComment (routes/comments.ts) — no MCP verb" },
  { tool: "issue", verb: "resolve", effect: "soft",
    evidence: "services/issues.ts updateIssueStatus → status flip; the hard deleteIssue is REST-only",
    recovery: "REST POST /issues/:id/status (routes/issues.ts) — no MCP reopen verb" },
  // t-12 closed the section finding: section(verb: restore) is wired to restoreSection.
  { tool: "section", verb: "delete", effect: "soft",
    evidence: "services/sections.ts deleteSection → status 'deleted', previousStatus captured, s-N frozen",
    recovery: "section({ verb: 'restore' }) → restoreSection" },
  // t-12 closed the clause finding: clause(verb: restore) is wired to restoreClause.
  { tool: "clause", verb: "delete", effect: "soft",
    evidence: "services/clauses.ts softDeleteClauseTx → status 'deleted', previousStatus captured, clause_refs dropped, cl-N frozen",
    recovery: "clause({ verb: 'restore' }) → restoreClause (status, position and clause_refs back)" },
  // spec-590 t-12: archive keeps the milestone (row, sections, ACs, history, the bound
  // tag), so it is not destructive. spec-599 t-3 added its way back, milestone(verb: restore).
  { tool: "milestone", verb: "archive", effect: "soft",
    evidence: "services/milestones/lifecycle.ts archiveMilestone → stamps documents.archived_at/reason/by, archives the bound tag in the same transaction and records an `archived` milestone_events row; nothing is deleted (spec-599 dec-1)",
    recovery: "milestone({ verb: 'restore' }) → restoreMilestone (the milestone and its tag, at the bottom of the ranking)" },
  // spec-599 t-3: archiving a tag stamps tags.archived_at/by; every Spec keeps it.
  { tool: "tag", verb: "archive", effect: "soft",
    evidence: "services/tags.ts archiveTag → archiveOrRestoreTagWithin stamps tags.archived_at/archived_by_*; document_tags untouched, so every carrying Spec keeps it (spec-599 dec-1)",
    recovery: "tag({ verb: 'restore' }) → restoreTag" },
  // spec-608 t-5 (dec-1, dec-2): removing a milestone AC keeps the row, its words and its
  // number, so it is not destructive. By design nothing brings it back (dec-2: its ac-N is
  // never reused; a new AC is added instead), as archive above.
  { tool: "milestone", verb: "remove-ac", effect: "soft-unrestorable",
    evidence: "services/milestones/remove-ac.ts removeMilestoneAc → milestone_acs.status 'removed' + removed_at/by/reason (an accepted AC's acceptance cleared in the same UPDATE) and an `ac_removed` milestone_events row keeping the AC as it stood; nothing is deleted" },
];

// Every OTHER mutating verb, declared additive: it creates, edits in place or
// flips a status, and removes no row a tool cannot bring back. Listing it here
// is a claim that someone read its service — the audit traced spec:supersede,
// spec:update (update_doc's, and publish_spec's, updateDocStatus), update_issue, convert_issue_to_task, decision:reject (reject_candidate's) and the
// role verbs (now spec's assign / unassign / claim / unclaim, spec-651); the rest were
// classified from the service each handler names.
// `spec:unassign` deletes a doc_assignees link that `spec:assign` re-creates.
// A new mutating verb must land in DELETE_AUDIT or here (M1, #777 review).
const ADDITIVE: ReadonlySet<string> = new Set([
  "create_doc:create",
  // spec-660: attach inserts an asset row, or restores a removed one (status only).
  "spec:attach",
  "tag:create",
  "tag:rename",
  // spec-599 t-3: restore clears a tag's archive stamps; it removes nothing.
  "tag:restore",
  "section:add",
  "section:update",
  "section:edit",
  "section:retitle",
  "section:restore",
  "clause:add",
  "clause:edit",
  "clause:restore",
  "decision:create",
  "decision:update",
  "decision:resolve",
  "decision:approve",
  "decision:reject",
  "assess_spec:assess",
  "ground_spec:ground",
  "set_sensitive:set-sensitive",
  "spec:update",
  "spec:supersede",
  // spec-455 t-5: placeSpecs UPDATEs board_key + placed_* on Spec rows; it never deletes.
  "spec:place",
  // spec-589 t-3: pause / unpause set or clear documents.paused_at and append a
  // spec_lifecycle_events row; proceed only appends one. The journal is append-only
  // and never swept, so none of the three removes a row.
  "spec:pause",
  "spec:unpause",
  "spec:proceed",
  // spec-664: draft / ready set or clear documents.draft_at and its attribution columns
  // (an UPDATE); neither removes a row.
  "spec:draft",
  "spec:ready",
  "task:create",
  "task:update",
  "write_qa_report:write-qa-report",
  "standard:flag-drift",
  "standard:propose-change",
  "standard:accept-change",
  // spec-669 dec-1: setStandardPlainTerms UPDATEs two columns on the Standard's own
  // row (an empty value sets a column to NULL); it never removes a row.
  "standard:describe",
  "issue:register",
  "issue:update",
  "issue:convert-to-task",
  "spec:assign",
  "spec:unassign",
  "spec:claim",
  "spec:unclaim",
  "ac:create",
  "provision_ac_emission:provision-emission",
  "ac:update",
  "ac_supersession:propose",
  "ac_supersession:accept",
  "ac_supersession:reject",
  "ac_supersession:apply",
  "spec:override",
  "ac:link",
  "skill:create",
  "skill:edit",
  "skill:restore",
  "comment:add",
  // spec-605 t-6: services/comment-mentions.ts assignComment inserts a comment_mentions
  // row (on conflict, nothing) and sets doc_comments' assignee columns; unassignComment
  // clears those columns and keeps the mention. Neither deletes a row, and each is
  // undone by the other verb.
  "comment:assign",
  "comment:unassign",
  "notify:slack",
  "notify:discord",
  // spec-590 t-12: the milestone service (services/milestones/) inserts or updates
  // milestone rows, their ACs, assignees and events; order re-assigns board keys the
  // milestone's Specs already hold, rank writes one rank_key. The only delete is
  // update's assignee replace (services/milestones/update.ts), which drops
  // milestone_assignees links the same verb re-creates, as spec:unassign does.
  "milestone:create",
  "milestone:update",
  "milestone:ac",
  "milestone:order",
  "milestone:rank",
  // spec-592 t-5: services/milestones/pause.ts sets or clears documents.paused_at (the
  // milestone's and the named Specs') and inserts milestone_events / spec_lifecycle_events
  // rows; nothing is deleted, and each act is undone by the other verb.
  "milestone:pause",
  "milestone:unpause",
  // spec-593 t-4: services/milestones/scope-reason.ts fills a NULL reason on existing
  // milestone_events rows (a conditional UPDATE); nothing is deleted or inserted.
  "milestone:reason",
  // spec-599 t-3: restore clears the archive stamps, restores the tag, re-keys the rank and
  // appends restored / rank_changed rows; it removes nothing.
  "milestone:restore",
  // spec-692 t-4: measure UPDATEs the measure_* columns of one milestone_acs row (setBehaviourMeasure);
  // it never deletes, and the event key it sets cannot be changed afterwards.
  "milestone:measure",
]);

describe("regression: MCP tool annotations (b-31 W2)", () => {
  it("every shared spec carries annotations", () => {
    tagAc(SPEC_31_AC_2);
    for (const spec of toolSpecs) {
      expect(spec.annotations, `${spec.name} is missing annotations`).toBeDefined();
      expect(spec.annotations.title.length, `${spec.name} annotation.title is empty`).toBeGreaterThan(0);
      expect(typeof spec.annotations.readOnlyHint).toBe("boolean");
      expect(typeof spec.annotations.destructiveHint).toBe("boolean");
    }
  });

  it("read-only classification matches the expected matrix", () => {
    tagAc(SPEC_31_AC_2);
    for (const spec of toolSpecs) {
      const expected = READ_ONLY.has(spec.name);
      expect(
        spec.annotations.readOnlyHint,
        `${spec.name}: readOnlyHint should be ${expected} (verify by checking what services the handler calls)`,
      ).toBe(expected);
    }
  });

  it("every handler's destructiveHint equals the one its manifest verbs roll up to (spec-511 t-7)", () => {
    tagAc(SPEC_31_AC_2);
    tagAc(SPEC_511_AC_8);
    for (const spec of toolSpecs) {
      const entry = manifestByName.get(spec.name);
      if (!entry) {
        // Agent-only tools are not on the manifest; none of them is destructive.
        expect(spec.annotations.destructiveHint, `${spec.name} (agent-only)`).toBe(false);
        continue;
      }
      expect(
        spec.annotations.destructiveHint,
        `${spec.name}: the handler says destructiveHint ${spec.annotations.destructiveHint}, its manifest verbs say ${entry.destructiveHint} — destructive means irreversible (the row is gone and no tool restores it); fix whichever side is wrong`,
      ).toBe(entry.destructiveHint);
    }
  });

  it("a tool cannot be both read-only and destructive", () => {
    for (const spec of toolSpecs) {
      const both = spec.annotations.readOnlyHint && spec.annotations.destructiveHint;
      expect(both, `${spec.name}: read-only and destructive are mutually exclusive`).toBe(false);
    }
  });

  it("titles are unique (Claude shows them in the tool picker)", () => {
    const titles = toolSpecs.map((s) => s.annotations.title);
    const unique = new Set(titles);
    expect(unique.size).toBe(titles.length);
  });
});

describe("every delete is audited hard-vs-soft against its service (spec-511 ac-9)", () => {
  it("each audited operation is a live manifest verb", () => {
    tagAc(SPEC_511_AC_9);
    for (const row of DELETE_AUDIT) {
      const entry = manifestByName.get(row.tool);
      expect(entry, `${row.tool} is no longer on the manifest — re-audit its replacement`).toBeDefined();
      expect(Object.keys(entry!.verbs), `${row.tool}`).toContain(row.verb);
    }
  });

  it("every mutating verb is either audited or declared additive — never neither, never both", () => {
    tagAc(SPEC_511_AC_9);
    const audited = new Set(DELETE_AUDIT.map((row) => `${row.tool}:${row.verb}`));
    const mutating = toolManifest.flatMap((entry) =>
      Object.entries(entry.verbs)
        .filter(([, spec]) => !spec.readOnly)
        .map(([verb]) => `${entry.name}:${verb}`),
    );
    const unclassified = mutating.filter((op) => !audited.has(op) && !ADDITIVE.has(op));
    expect(unclassified, "read the service each one calls, then add a DELETE_AUDIT row or an ADDITIVE entry").toEqual([]);
    expect([...audited].filter((op) => ADDITIVE.has(op)), "an operation is audited OR additive").toEqual([]);
    const live = new Set(mutating);
    expect([...ADDITIVE].filter((op) => !live.has(op)), "stale ADDITIVE entries").toEqual([]);
  });

  it("a hard delete is declared destructive, and a soft one names its way back", () => {
    tagAc(SPEC_511_AC_9);
    for (const row of DELETE_AUDIT) {
      const declared = manifestByName.get(row.tool)!.verbs[row.verb].destructive;
      if (row.openFinding) {
        // A known gap: the audit says one thing, the annotation another, and a
        // later task closes it. Pinned so closing it means updating this row.
        expect(declared, `${row.tool}:${row.verb} — ${row.openFinding}`).toBe(false);
        continue;
      }
      expect(declared, `${row.tool}:${row.verb} is ${row.effect}`).toBe(row.effect === "hard");
      if (row.effect === "soft") expect(row.recovery, `${row.tool}:${row.verb}`).toBeTruthy();
    }
  });

  it("the open findings are exactly the two handed to t-12", () => {
    tagAc(SPEC_511_AC_9);
    // Both are closed: the section fold wired section(verb: restore), the clause fold
    // clause(verb: restore). The one soft-unrestorable row, milestone:remove-ac (spec-608
    // dec-2), is by design, not an open finding; milestone:archive is restorable since spec-599.
    expect(DELETE_AUDIT.filter((row) => row.openFinding).map((row) => `${row.tool}:${row.verb}`)).toEqual([]);
  });
});
